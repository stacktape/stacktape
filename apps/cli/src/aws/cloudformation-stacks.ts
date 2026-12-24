import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { StackDetails } from '@domain-services/cloudformation-stack-manager/types';
import type {
  CreateChangeSetInput,
  CreateStackInput,
  ListStackResourcesCommandOutput,
  OperationEvent,
  Stack,
  StackEvent,
  StackResourceSummary,
  StackSummary,
  UpdateStackInput
} from '@aws-sdk/client-cloudformation';
import {
  CancelUpdateStackCommand,
  type CloudFormationClient,
  ContinueUpdateRollbackCommand,
  CreateChangeSetCommand,
  CreateStackCommand,
  DeleteChangeSetCommand,
  DeleteStackCommand,
  DescribeChangeSetCommand,
  DescribeEventsCommand,
  DescribeStackEventsCommand,
  DescribeStacksCommand,
  GetTemplateCommand,
  ListStackResourcesCommand,
  ListStacksCommand,
  RollbackStackCommand,
  StackStatus,
  UpdateStackCommand,
  UpdateTerminationProtectionCommand,
  ValidateTemplateCommand
} from '@aws-sdk/client-cloudformation';
import { CliError } from '@utils/errors';
import { applyPermissionsBoundary } from './permissions-boundary';
import { wait } from '@utils/misc';
import { parseYaml } from '@utils/yaml';
import { requireAwsField } from './response';

type CloudFormationClientFactory = (region?: string) => CloudFormationClient;
type ErrorHandlerFactory = (message: string) => (error: Error) => never;

/** A stack event carrying every field used by deployment monitoring. */
export type MonitoredStackEvent = StackEvent & {
  Timestamp: NonNullable<StackEvent['Timestamp']>;
  EventId: NonNullable<StackEvent['EventId']>;
  LogicalResourceId: NonNullable<StackEvent['LogicalResourceId']>;
  ResourceStatus: NonNullable<StackEvent['ResourceStatus']>;
};

const hasUsableTimestamp = (event: StackEvent): event is StackEvent & { Timestamp: Date } =>
  event.Timestamp instanceof Date && Number.isFinite(event.Timestamp.getTime());

const isMonitoredStackEvent = (event: StackEvent): event is MonitoredStackEvent =>
  hasUsableTimestamp(event) &&
  typeof event.EventId === 'string' &&
  typeof event.LogicalResourceId === 'string' &&
  typeof event.ResourceStatus === 'string';

/** The reasons CloudFormation gives when it fails a change set only because nothing would change. */
const NO_CHANGE_REASONS = ["didn't contain changes", 'No updates are to be performed'];

/** CloudFormation lists a deleted stack for 90 days, so an account with preview stages has pages of them. */
const EXISTING_STACK_STATUSES = Object.values(StackStatus).filter((status) => status !== StackStatus.DELETE_COMPLETE);

const findOldestUsableTimestamp = (events: StackEvent[]): Date | undefined => {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (hasUsableTimestamp(event)) {
      return event.Timestamp;
    }
  }
  return undefined;
};

export class AwsCloudFormationStacks {
  readonly #createClient: CloudFormationClientFactory;
  readonly #getErrorHandler: ErrorHandlerFactory;
  readonly #getPermissionsBoundary: () => string | undefined;

  constructor({
    createClient,
    getErrorHandler,
    getPermissionsBoundary = () => undefined
  }: {
    createClient: CloudFormationClientFactory;
    getErrorHandler: ErrorHandlerFactory;
    /**
     * The boundary every role in the account must carry, for an account connected with deploy limits. Templates sent in
     * the request body get it here; the stack's own template gets it when it is finalized.
     */
    getPermissionsBoundary?: () => string | undefined;
  }) {
    this.#createClient = createClient;
    this.#getErrorHandler = getErrorHandler;
    this.#getPermissionsBoundary = getPermissionsBoundary;
  }

  #body = (template: CloudFormationTemplate) => {
    const boundary = this.#getPermissionsBoundary();
    return JSON.stringify(
      boundary ? applyPermissionsBoundary(JSON.parse(JSON.stringify(template)), boundary) : template
    );
  };

  validateTemplate = ({ templateBody, templateUrl }: { templateUrl?: string; templateBody?: string }) => {
    return this.#createClient()
      .send(
        new ValidateTemplateCommand({
          ...(templateUrl && { TemplateURL: templateUrl }),
          ...(templateBody && { TemplateBody: templateBody })
        })
      )
      .catch((error) => {
        throw new CliError({
          category: 'CLOUDFORMATION',
          code: 'CLOUDFORMATION_TEMPLATE_INVALID',
          message: `Template validation failed.\nCode: ${error.code}\nMessage: ${error.message}`,
          cause: error
        });
      });
  };

  create = (template: CloudFormationTemplate, stackParams: CreateStackInput) => {
    const handleError = this.#getErrorHandler('Failed to initiate stack creation.');
    return this.#createClient()
      .send(new CreateStackCommand({ ...stackParams, TemplateBody: this.#body(template) }))
      .catch(handleError);
  };

  /** For templates too large to send in the request: CloudFormation reads them from S3. */
  createFromUrl = (templateUrl: string, stackParams: CreateStackInput) => {
    const handleError = this.#getErrorHandler('Failed to initiate stack creation.');
    return this.#createClient()
      .send(new CreateStackCommand({ ...stackParams, TemplateURL: templateUrl }))
      .catch(handleError);
  };

  /** Shared-resource orchestration handles CloudFormation races itself, so errors intentionally remain unwrapped. */
  createSharedStack = (template: CloudFormationTemplate, stackParams: CreateStackInput) =>
    this.#createClient().send(new CreateStackCommand({ ...stackParams, TemplateBody: this.#body(template) }));

  /** Shared stacks are small enough to update from TemplateBody and do not use the deployment artifact bucket. */
  updateSharedStack = (template: CloudFormationTemplate, stackParams: UpdateStackInput) =>
    this.#createClient().send(new UpdateStackCommand({ ...stackParams, TemplateBody: this.#body(template) }));

  update = (templateUrl: string, stackParams: UpdateStackInput) => {
    const handleError = this.#getErrorHandler('Failed to initiate stack update.');
    return this.#createClient()
      .send(new UpdateStackCommand({ ...stackParams, TemplateURL: templateUrl }))
      .then((result) => ({ ...result, skipped: false as const }))
      .catch((error) => {
        if (error.message === 'No updates are to be performed.') {
          return { skipped: true as const };
        }
        return handleError(error);
      });
  };

  cancelUpdate = (stackName: string) => {
    const handleError = this.#getErrorHandler('Failed to cancel update stack.');
    return this.#createClient()
      .send(new CancelUpdateStackCommand({ StackName: stackName }))
      .catch(handleError);
  };

  delete = (
    stackName: string,
    {
      roleArn,
      express = false,
      retainResources = []
    }: { roleArn?: string; express?: boolean; retainResources?: string[] }
  ) => {
    const handleError = this.#getErrorHandler('Failed to initiate stack deletion.');
    return this.#createClient()
      .send(
        new DeleteStackCommand({
          StackName: stackName,
          RoleARN: roleArn,
          ...(express && { DeploymentConfig: { Mode: 'EXPRESS' } }),
          ...(retainResources.length && { RetainResources: retainResources })
        })
      )
      .catch(handleError);
  };

  rollback = (stackName: string, { roleArn }: { roleArn: string }) => {
    const handleError = this.#getErrorHandler('Failed to initiate stack rollback.');
    return this.#createClient()
      .send(new RollbackStackCommand({ StackName: stackName, RoleARN: roleArn }))
      .catch(handleError);
  };

  continueRollback = (
    stackName: string,
    { roleArn, resourcesToSkip }: { roleArn: string; resourcesToSkip?: string[] }
  ) => {
    const handleError = this.#getErrorHandler('Failed to initiate stack rollback continuation.');
    return this.#createClient()
      .send(
        new ContinueUpdateRollbackCommand({
          StackName: stackName,
          RoleARN: roleArn,
          ResourcesToSkip: resourcesToSkip
        })
      )
      .catch(handleError);
  };

  /** Fetches monitorable events at or after `since`, preserving CloudFormation's newest-first order. */
  getEvents = async (stackName: string, since: Date): Promise<MonitoredStackEvent[]> => {
    const handleError = this.#getErrorHandler('Failed to fetch stack events.');
    const result: MonitoredStackEvent[][] = [];
    let nextToken: string | undefined;

    do {
      const page = await this.#createClient()
        .send(
          new DescribeStackEventsCommand(
            nextToken ? { StackName: stackName, NextToken: nextToken } : { StackName: stackName }
          )
        )
        .catch(handleError);
      const events = page.StackEvents || [];
      result.push(events.filter(isMonitoredStackEvent).filter(({ Timestamp }) => Timestamp >= since));
      nextToken = page.NextToken;
      const oldestUsableTimestamp = findOldestUsableTimestamp(events);
      if (oldestUsableTimestamp && oldestUsableTimestamp < since) {
        break;
      }
    } while (nextToken);

    return result.flat();
  };

  /** When the stack's newest event happened, on AWS's clock. */
  getNewestEventTime = async (stackName: string): Promise<Date | undefined> => {
    const page = await this.#createClient()
      .send(new DescribeStackEventsCommand({ StackName: stackName }))
      .catch(this.#getErrorHandler('Failed to fetch stack events.'));
    return (page.StackEvents || [])
      .filter(isMonitoredStackEvent)
      .reduce<Date | undefined>(
        (newest, { Timestamp }) => (!newest || Timestamp > newest ? Timestamp : newest),
        undefined
      );
  };

  /**
   * The findings of CloudFormation's pre-deployment validation for one stack operation. A stack event only says
   * "Validation failed with N error(s). Call DescribeEvents…"; the resource, property path and reason are here.
   */
  getValidationErrors = async ({
    stackName,
    operationId
  }: {
    stackName: string;
    operationId: string;
  }): Promise<OperationEvent[]> => {
    const handleError = this.#getErrorHandler('Failed to fetch the validation errors of the stack operation.');
    const result: OperationEvent[] = [];
    let nextToken: string | undefined;
    do {
      const page = await this.#createClient()
        .send(
          new DescribeEventsCommand({
            StackName: stackName,
            OperationId: operationId,
            ...(nextToken ? { NextToken: nextToken } : {})
          })
        )
        .catch(handleError);
      result.push(...(page.OperationEvents ?? []).filter(({ EventType }) => EventType === 'VALIDATION_ERROR'));
      nextToken = page.NextToken;
    } while (nextToken);
    return result;
  };

  getResources = async (stackName: string): Promise<StackResourceSummary[]> => {
    const handleError = this.#getErrorHandler('Could not fetch existing stack information.');
    const result: StackResourceSummary[] = [];
    const fetchPage = (nextToken?: string) =>
      this.#createClient()
        .send(new ListStackResourcesCommand({ StackName: stackName, ...(nextToken ? { NextToken: nextToken } : {}) }))
        .catch((error) => {
          if (
            (error.message.startsWith('Stack with id') && error.message.endsWith('does not exist')) ||
            /^Stack \[.+\] does not exist$/.test(error.message)
          ) {
            return {} as ListStackResourcesCommandOutput;
          }
          return handleError(error);
        });

    let { StackResourceSummaries, NextToken } = await fetchPage();
    result.push(...(StackResourceSummaries || []));
    while (NextToken) {
      ({ StackResourceSummaries, NextToken } = await fetchPage(NextToken));
      result.push(...(StackResourceSummaries || []));
    }
    return result;
  };

  /** Every stack of the region, except the deleted ones. */
  list = async (): Promise<StackSummary[]> => {
    const handleError = this.#getErrorHandler('Could not list stacks');
    const result: StackSummary[] = [];
    let NextToken: string | undefined;
    do {
      const page = await this.#createClient()
        .send(new ListStacksCommand({ StackStatusFilter: EXISTING_STACK_STATUSES, ...(NextToken && { NextToken }) }))
        .catch(handleError);
      result.push(...(page.StackSummaries || []));
      NextToken = page.NextToken;
    } while (NextToken);
    return result;
  };

  getDetails = async (stackName: string, region?: string): Promise<StackDetails | null> => {
    const handleError = this.#getErrorHandler('Could not fetch existing stack information.');
    const stackDescription = await this.#createClient(region)
      .send(new DescribeStacksCommand({ StackName: stackName }))
      .catch((error) => {
        if (
          (error.message.startsWith('Stack with id') && error.message.endsWith('does not exist')) ||
          /^Stack \[.+\] does not exist$/.test(error.message)
        ) {
          return null;
        }
        return handleError(error);
      });
    if (!stackDescription) {
      return null;
    }

    const stackData = requireAwsField(stackDescription.Stacks, 'Stacks')[0] as Stack;
    return {
      ...stackData,
      Outputs: stackData?.Outputs || [],
      stackOutput: (stackData.Outputs || []).reduce(
        (outputs, { OutputKey, OutputValue }) => {
          outputs[requireAwsField(OutputKey, 'OutputKey')] = requireAwsField(OutputValue, 'OutputValue');
          return outputs;
        },
        {} as Record<string, string>
      )
    };
  };

  /**
   * Creates a change set to preview the changes and deletes it once it is described: nothing executes it, and a kept
   * change set would stay on the stack after every preview.
   */
  createChangeSet = async (input: CreateChangeSetInput & { includePropertyValues?: boolean }) => {
    const handleError = this.#getErrorHandler('Failed to fetch change-set details.');
    const { includePropertyValues, ...createChangeSetInput } = input;
    const { Id, StackId } = await this.#createClient()
      .send(new CreateChangeSetCommand(createChangeSetInput))
      .catch(this.#getErrorHandler('Failed to initiate creation of changes set.'));

    try {
      let changeSet = await this.#createClient()
        .send(new DescribeChangeSetCommand({ ChangeSetName: Id, IncludePropertyValues: includePropertyValues }))
        .catch(handleError);
      while (changeSet.Status !== 'CREATE_COMPLETE') {
        if (changeSet.Status === 'FAILED') {
          // CloudFormation fails a change set that contains no changes instead of completing it empty.
          if (NO_CHANGE_REASONS.some((reason) => changeSet.StatusReason?.includes(reason))) {
            return { changes: [], changeSetId: Id, stackId: StackId };
          }
          throw new CliError({
            category: 'CLOUDFORMATION',
            code: 'CLOUDFORMATION_CHANGE_SET_FAILED',
            message: `CloudFormation could not calculate the changes: ${changeSet.StatusReason}`
          });
        }
        await wait(750);
        changeSet = await this.#createClient()
          .send(new DescribeChangeSetCommand({ ChangeSetName: Id, IncludePropertyValues: includePropertyValues }))
          .catch(handleError);
      }

      return { changes: changeSet.Changes, changeSetId: Id, stackId: StackId };
    } finally {
      // The preview already has its result; a change set left behind is only clutter, not a reason to fail it.
      await this.#createClient()
        .send(new DeleteChangeSetCommand({ ChangeSetName: Id }))
        .catch(() => undefined);
    }
  };

  setTerminationProtection = async (enabled: boolean, stackName: string) => {
    const handleError = this.#getErrorHandler('Failed to set termination protection');
    return this.#createClient()
      .send(new UpdateTerminationProtectionCommand({ EnableTerminationProtection: enabled, StackName: stackName }))
      .catch(handleError);
  };

  getTemplate = async (stackName: string) => {
    const handleError = this.#getErrorHandler(
      `Unable to retrieve template of a Cloudformation stack with name ${stackName}`
    );
    const result = await this.#createClient()
      .send(new GetTemplateCommand({ StackName: stackName }))
      .catch(handleError);
    return parseYaml(requireAwsField(result.TemplateBody, 'TemplateBody'));
  };
}
