import type { KnownCloudFormationResourceType } from '@stacktape/cloudformation/resource';
import type { StackActionType } from '@domain-services/cloudformation-stack-manager/types';
import type { DetailedStackInfoMap } from '@domain-services/stack-info/types';
import type { SupportedPrivateCfResourceType } from '@domain-services/cloudformation-registry-manager/types';
import type { StacktapeCliArgs } from 'src/config/cli/types';
import { requireAwsField } from 'src/aws/response';
import type { ResourceImpact, TemplateDiff } from '@aws-cdk/cloudformation-diff';
import { diffTemplates } from '@utils/cloudformation-diff';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { templateManager } from '@domain-services/template-manager';
import { join } from 'node:path';
import { operationProgress } from '@application-services/operation-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { configManager } from '@domain-services/config-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { confirmationRequiredError } from '@utils/errors';
import { canAskForConfirmation } from './agent-mode';

import { stringifyToYaml } from '@utils/yaml';
import { getCriticalResourcesPotentiallyEndangeredByOperation } from '@utils/stack-info-map-diff';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import {
  type WorkflowRunsAtRisk,
  describeWorkflowRunsAtRisk,
  findWorkflowFunctionsEndedByOperation,
  findWorkflowRunsAtRisk,
  partitionWorkflowsEnded,
  toEndangeredResources
} from './durable-workflow-guard';
import type { InternalWorkflowEnded } from './stage-features';
import { parse as dotenvParse } from 'dotenv';
import dotenvStringify from 'dotenv-stringify';
import { existsSync, outputFile, readFile, writeFile } from 'fs-extra';
import { merge } from 'lodash';
import type { EnvironmentVar } from '@stacktape/config/shared';
import { getAllFilesInDir } from '@stacktape/packaging/fs/files';

export type EndangeredResources = ReturnType<typeof getCriticalResourcesPotentiallyEndangeredByOperation>;

/** One entry per stateful CloudFormation resource and what the operation does to it. */
const describeEndangeredResources = (resources: EndangeredResources) =>
  resources.flatMap(({ stpResourceName, impactedCfResources }) =>
    Object.entries(impactedCfResources).map(([logicalId, { impact }]) => `${stpResourceName}/${logicalId}/${impact}`)
  );

/**
 * The deployed durable workflows that the operation's template deletes or replaces, with their runs in progress
 * (running or paused). Such runs cannot finish, so they are confirmed like stateful resources. `newTemplate` is the
 * template `cfTemplateDiff` compares with the deployed one.
 */
const findWorkflowRunsEndedByOperation = async (cfTemplateDiff: TemplateDiff, newTemplate: CloudFormationTemplate) => {
  const ended = findWorkflowFunctionsEndedByOperation({
    operation: stackManager.stackActionType,
    cfTemplateDiff,
    templates: { old: templateManager.oldTemplate, new: newTemplate },
    deployedStackInfoMap: deployedStackOverviewManager.stackInfoMap,
    existingStackResources: stackManager.existingStackResources
  });
  const { userWorkflows, internalWorkflows } = partitionWorkflowsEnded(ended);
  return {
    workflowRunsAtRisk: await findWorkflowRunsAtRisk({
      workflows: userWorkflows,
      listOpenDurableExecutions: awsSdkManager.lambda.listOpenDurableExecutions
    }),
    // Ended by the command itself, after its reconcile (`endInternalWorkflowRuns`).
    internalWorkflowsEnded: internalWorkflows.map(({ stpResourceName, functionName }): InternalWorkflowEnded => ({
      stpResourceName,
      functionName
    }))
  };
};

const requireConfirmation = (parts: (string | false | 0 | undefined)[]) =>
  confirmationRequiredError({
    message: [
      `${tuiManager.prettyCommand(globalStateManager.runningCommand)} needs confirmation, and this run cannot ask for it.`,
      ...parts.filter(Boolean)
    ].join('\n'),
    hints: `Review the operation, then run it again with ${tuiManager.prettyOption('autoConfirmOperation')}. --agent and machine-readable output do not confirm an operation.`
  });

/**
 * Asks before a rollback whose template deletes or replaces durable workflows with runs in progress. A rollback to a
 * release from before a workflow was added deletes it, and its waiting runs fail the next time they continue.
 */
export const potentiallyPromptBeforeEndingWorkflowRuns = async ({
  newTemplate
}: {
  newTemplate: CloudFormationTemplate;
}): Promise<{ abort: boolean; internalWorkflowsEnded: InternalWorkflowEnded[] }> => {
  const { workflowRunsAtRisk, internalWorkflowsEnded } = await findWorkflowRunsEndedByOperation(
    diffTemplates(templateManager.oldTemplate, newTemplate),
    newTemplate
  );
  if (!workflowRunsAtRisk.length) return { abort: false, internalWorkflowsEnded };
  const workflowRunsPart = describeWorkflowRunsAtRisk(workflowRunsAtRisk);
  tuiManager.warn(workflowRunsPart);
  if ((globalStateManager.args as StacktapeCliArgs).autoConfirmOperation)
    return { abort: false, internalWorkflowsEnded };
  if (!canAskForConfirmation()) throw requireConfirmation([workflowRunsPart]);
  const proceed = await tuiManager.promptConfirm({
    message: 'Proceed? The runs in progress listed above will fail.'
  });
  if (!proceed) {
    tuiManager.info('Operation canceled.');
    return { abort: true, internalWorkflowsEnded };
  }
  return { abort: false, internalWorkflowsEnded };
};

/**
 * Asks before an operation that deletes or replaces stateful resources, or deletes the stack. `confirmed` lists what
 * was already confirmed for this operation: a deploy asks before its hooks and packaging, from a template built without
 * them, and asks again here only when the final template endangers something that one did not. A `dev` update asks
 * only before it ends runs in progress of a durable workflow: its databases run locally.
 */
export const potentiallyPromptBeforeOperation = async ({
  cfTemplateDiff,
  confirmed
}: {
  cfTemplateDiff: TemplateDiff;
  confirmed?: EndangeredResources;
}): Promise<{
  abort: boolean;
  possiblyImpactedResources: EndangeredResources;
  /** Stacktape's own workflows that the operation deletes or replaces. See `endInternalWorkflowRuns`. */
  internalWorkflowsEnded: InternalWorkflowEnded[];
}> => {
  // Every caller diffs the deployed template against the template manager's current one.
  const { workflowRunsAtRisk, internalWorkflowsEnded } = await findWorkflowRunsEndedByOperation(
    cfTemplateDiff,
    templateManager.getTemplate()
  );
  const possiblyImpactedResources: EndangeredResources = [
    ...getCriticalResourcesPotentiallyEndangeredByOperation({
      calculatedStackInfoMap: calculatedStackOverviewManager.stackInfoMap,
      deployedStackInfoMap: deployedStackOverviewManager.stackInfoMap,
      cfTemplateDiff
    }),
    ...toEndangeredResources(workflowRunsAtRisk)
  ];
  if (confirmed) {
    const alreadyConfirmed = new Set(describeEndangeredResources(confirmed));
    if (describeEndangeredResources(possiblyImpactedResources).every((entry) => alreadyConfirmed.has(entry))) {
      return { abort: false, possiblyImpactedResources, internalWorkflowsEnded };
    }
    tuiManager.warn(
      'The template built after the beforeDeploy hooks and packaging endangers resources that the check before them did not list.'
    );
  }
  if (
    isPromptBeforeOperationNeeded({
      possiblyImpactedResources,
      workflowRunsAtRisk,
      operation: stackManager.stackActionType
    })
  ) {
    const { deployedStackDetails } = stackManager;
    const stackName = requireAwsField(deployedStackDetails.StackName, 'StackName');
    const created = deployedStackDetails.CreationTime?.toLocaleString();
    const updated = deployedStackDetails.LastUpdatedTime?.toLocaleString();
    tuiManager.warn(
      [
        `About to ${stackManager.stackActionType === 'delete' ? 'delete' : 'update'} stack:`,
        `    ${tuiManager.colorize('yellow', 'Stack name')}: ${tuiManager.prettyStackName(stackName)}`,
        created && `    ${tuiManager.colorize('yellow', 'Creation time')}: ${created}`,
        updated && `    ${tuiManager.colorize('yellow', 'Last updated time')}: ${updated}`,
        `    ${tuiManager.colorize('yellow', 'Number of resources')}: ${stackManager.existingStackResources.length}`,
        ''
      ]
        .filter(Boolean)
        .join('\n')
    );
    const possiblyImpactedResourcesPart =
      stackManager.stackActionType !== 'delete' &&
      possiblyImpactedResources?.length &&
      `These resources may be deleted during this operation. This can cause data loss.\n${possiblyImpactedResources
        .map(
          ({ stpResourceName, resourceType }) =>
            `- ${tuiManager.prettyResourceName(stpResourceName)} (type ${tuiManager.prettyResourceType(resourceType)})`
        )
        .join('\n')}`;
    if (possiblyImpactedResourcesPart) {
      tuiManager.warn(possiblyImpactedResourcesPart);
    }
    const workflowRunsPart = workflowRunsAtRisk.length ? describeWorkflowRunsAtRisk(workflowRunsAtRisk) : undefined;
    if (workflowRunsPart) {
      tuiManager.warn(workflowRunsPart);
    }
    if (!canAskForConfirmation()) {
      throw requireConfirmation([possiblyImpactedResourcesPart, workflowRunsPart]);
    }
    // The active prompt is what the user's eyes are on — it must carry the
    // stakes itself, not just reference warnings that scrolled by above.
    const proceed = await tuiManager.promptConfirm({
      message:
        stackManager.stackActionType === 'delete'
          ? `Delete stack ${stackName} and all of its resources?`
          : possiblyImpactedResourcesPart
            ? 'Proceed with the update? Resources listed above may be deleted (possible data loss).'
            : 'Proceed with the update?'
    });
    if (!proceed) {
      tuiManager.info('Operation canceled.');
      return { abort: true, possiblyImpactedResources, internalWorkflowsEnded };
    }
  }

  return { abort: false, possiblyImpactedResources, internalWorkflowsEnded };
};

const isPromptBeforeOperationNeeded = ({
  possiblyImpactedResources,
  workflowRunsAtRisk,
  operation
}: {
  workflowRunsAtRisk: WorkflowRunsAtRisk[];
  possiblyImpactedResources: {
    stpResourceName: string;
    resourceType: string;
    impactedCfResources: {
      [cfLogicalName: string]: {
        cfResourceType: KnownCloudFormationResourceType | SupportedPrivateCfResourceType;
        impact: ResourceImpact;
      };
    };
  }[];
  operation: StackActionType | undefined;
}) => {
  const args = globalStateManager.args as StacktapeCliArgs;
  // Only --yes confirms. Agent mode selects output and interaction; it does not approve the operation.
  if (!args.autoConfirmOperation) {
    if (operation === 'update' && possiblyImpactedResources.length) {
      return true;
    }
    if (operation === 'delete') {
      return true;
    }
    if (operation === 'dev' && workflowRunsAtRisk.length) {
      return true;
    }
  }
  return false;
};

export const injectEnvironmentToHostedHtmlFiles = async () => {
  const hostingBucketsWithInject = configManager.hostingBuckets.filter((bucket) => bucket.injectEnvironment);
  if (hostingBucketsWithInject.length > 0) {
    const injectEnvironmentActivity = operationProgress.start({
      kind: 'INJECT_ENVIRONMENT',
      title: 'Injecting environment to HTML files'
    });
    configManager.invalidatePotentiallyChangedDirectiveResults();
    const allEnvironmentInjectJobs = await Promise.all(
      hostingBucketsWithInject.map(async (bucket) => {
        const directory = join(globalStateManager.workingDir, bucket.uploadDirectoryPath);
        const [allFiles, environmentToInject] = await Promise.all([
          getAllFilesInDir(directory, false),
          // The buckets were filtered to those that set `injectEnvironment`.
          configManager.resolveDirectives<EnvironmentVar[]>({
            itemToResolve: bucket.injectEnvironment,
            resolveRuntime: true,
            useLocalResolve: true
          })
        ]);
        const allHtmlFiles = allFiles.filter((filePath) => filePath.endsWith('.html'));
        return allHtmlFiles.map((htmlFilePath) => injectEnvScriptToHtml({ htmlFilePath, environmentToInject }));
      })
    );
    await Promise.all(allEnvironmentInjectJobs.flat());
    injectEnvironmentActivity.succeed({ message: 'Environment injected into HTML files' });
  }
};

export const writeEnvironmentDotenvFile = async () => {
  return Promise.all(
    configManager.hostingBuckets.map(async (bucket) => {
      // Without `injectEnvironment` there are no values to write.
      if (!bucket.writeDotenvFilesTo || !bucket.injectEnvironment) {
        return null;
      }
      const environmentVars = await configManager.resolveDirectives<EnvironmentVar[]>({
        itemToResolve: bucket.injectEnvironment,
        resolveRuntime: true,
        useLocalResolve: true
      });
      const resolvedEnv = {};
      environmentVars.forEach(({ name, value }) => {
        resolvedEnv[name] = value;
      });
      const dotenvFilePath = join(
        globalStateManager.workingDir,
        bucket.writeDotenvFilesTo,
        `.env.${globalStateManager.targetStack.stage}`
      );
      if (existsSync(dotenvFilePath)) {
        const fileContent = await readFile(dotenvFilePath, { encoding: 'utf-8' });
        const existingEnv = dotenvParse(fileContent);
        await writeFile(dotenvFilePath, dotenvStringify(merge(existingEnv, resolvedEnv)));
      } else {
        await writeFile(dotenvFilePath, dotenvStringify(resolvedEnv));
      }
    })
  );
};

const injectEnvScriptToHtml = async ({
  htmlFilePath,
  environmentToInject
}: {
  htmlFilePath: string;
  environmentToInject: EnvironmentVar[];
}) => {
  const fileContent = await readFile(htmlFilePath, { encoding: 'utf-8' });
  let adjustedContent: string;
  const env = {};
  environmentToInject.forEach(({ name, value }) => {
    env[name] = value;
  });
  const injectedScript = `<script>window.STP_INJECTED_ENV = ${JSON.stringify(env)}</script>`;
  if (fileContent.includes('<head>')) {
    adjustedContent = fileContent.replace('<head>', `<head>\n\t${injectedScript}`);
  } else {
    adjustedContent = fileContent.replace('<body>', `<head>\n\t${injectedScript}</head><body>`);
  }
  return writeFile(htmlFilePath, adjustedContent);
};

export const saveDetailedStackInfoMap = async ({
  detailedStackInfo,
  outFormat,
  filePath
}: {
  detailedStackInfo: DetailedStackInfoMap;
  filePath: string;
  outFormat: 'json' | 'yml';
}) => {
  const content = outFormat === 'yml' ? stringifyToYaml(detailedStackInfo) : JSON.stringify(detailedStackInfo, null, 2);
  await outputFile(filePath, content);
};
