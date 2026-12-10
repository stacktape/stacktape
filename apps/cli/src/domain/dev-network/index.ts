import type { Instance } from '@aws-sdk/client-ec2';
import { setTimeout as delay } from 'node:timers/promises';
import { Capability, OnFailure } from '@aws-sdk/client-cloudformation';
import {
  SharedResourceStackManager,
  type SharedResourceStackAdapter,
  type SharedStackDetails
} from '@domain-services/shared-resource-stack-manager';
import {
  getDevNetworkHolderParameterPrefix,
  getDevNetworkLeaseParameterPrefix,
  getDevNetworkPortParameterPrefix,
  getDevNetworkRelayParameterName,
  getDevNetworkStackName
} from '@stacktape/naming/shared-stacks';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError } from '@utils/errors';
import type { LeaseStore } from './leases';
import { getDevBoxRelayUpdateScript } from './boot-script';
import {
  buildDevNetworkTemplate,
  DEV_BOX_IMAGE_PARAMETER,
  DEV_NETWORK_CONTRACT_VERSION,
  DEV_NETWORK_KIND,
  readDevBoxUserData
} from './template';
import { formatTimeWithZone } from '@utils/formatting';

export type DevNetwork = {
  stackName: string;
  vpcId: string;
  privateSubnetIds: string[];
  lambdaSecurityGroupId: string;
  boxInstanceId: string;
  /** The relay host of every lease. The box keeps its private IP across stops, so dev stacks are deployed with it. */
  boxPrivateIp: string;
  keeperFunctionName: string;
  /** The box's instance profile, which `stacktape dev` attaches; unknown until the network is created. */
  boxInstanceProfileName?: string;
};

export type DevBoxState = {
  state: string;
  publicIp?: string;
  privateIp?: string;
  /** The private DNS name, which a CloudFront VPC origin addresses the box by. */
  privateDnsName?: string;
  securityGroupIds?: string[];
  launchTime?: Date;
  /** Whether an instance profile is attached or being attached. */
  hasInstanceProfile?: boolean;
};

export type DevNetworkStackResource = {
  LogicalResourceId?: string;
  PhysicalResourceId?: string;
  ResourceStatus?: string;
};

/** The AWS operations of the dev network, narrow so the session flow can be tested with fakes. */
export type DevNetworkAws = {
  stacks: SharedResourceStackAdapter & {
    delete: (stackName: string) => Promise<void>;
    listResources: (stackName: string) => Promise<DevNetworkStackResource[]>;
    /** The deployed template, as CloudFormation keeps it. */
    getTemplate: (stackName: string) => Promise<unknown>;
  };
  resolveBoxImageId: () => Promise<string>;
  describeBox: (instanceId: string) => Promise<DevBoxState | undefined>;
  startBox: (instanceId: string) => Promise<void>;
  attachBoxProfile: (instanceId: string, instanceProfileName: string) => Promise<void>;
  isBoxOnline: (instanceId: string) => Promise<boolean>;
  /** Runs a shell script on the running box through SSM Run Command; resolves once it succeeded. */
  runOnBox: (input: { instanceId: string; script: string; comment: string }) => Promise<void>;
  listFunctionsInSecurityGroup: (securityGroupId: string) => Promise<string[]>;
  leases: LeaseStore;
};

/**
 * The network's stack name. One network per account and region; `STACKTAPE_DEV_NETWORK_SUFFIX` exists for guarded live
 * tests, which must own an isolated network.
 */
export const getDevNetworkName = () => getDevNetworkStackName(process.env.STACKTAPE_DEV_NETWORK_SUFFIX?.trim());

const toBoxState = (instance: Instance | undefined): DevBoxState | undefined =>
  instance?.State?.Name
    ? {
        state: instance.State.Name,
        publicIp: instance.PublicIpAddress,
        privateIp: instance.PrivateIpAddress,
        privateDnsName: instance.PrivateDnsName || undefined,
        securityGroupIds: instance.SecurityGroups?.flatMap(({ GroupId }) => (GroupId ? [GroupId] : [])),
        launchTime: instance.LaunchTime,
        hasInstanceProfile: Boolean(instance.IamInstanceProfile)
      }
    : undefined;

export const createDevNetworkAws = (): DevNetworkAws => ({
  stacks: {
    get: async (stackName) => (await awsSdkManager.cloudFormation.getDetails(stackName)) ?? undefined,
    create: ({ stackName, template, parameters, tags }) =>
      awsSdkManager.cloudFormation.createSharedStack(template, {
        StackName: stackName,
        Parameters: parameters,
        Tags: tags,
        Capabilities: [Capability.CAPABILITY_IAM],
        OnFailure: OnFailure.DELETE
      }),
    update: ({ stackName, template, parameters, tags }) =>
      awsSdkManager.cloudFormation.updateSharedStack(template, {
        StackName: stackName,
        Parameters: parameters,
        Tags: tags,
        Capabilities: [Capability.CAPABILITY_IAM]
      }),
    delete: async (stackName) => {
      await awsSdkManager.cloudFormation.delete(stackName, {});
    },
    listResources: (stackName) => awsSdkManager.cloudFormation.getResources(stackName),
    getTemplate: (stackName) => awsSdkManager.cloudFormation.getTemplate(stackName)
  },
  resolveBoxImageId: async () => {
    const { Parameter } = await awsSdkManager.parameterStore.get({ name: DEV_BOX_IMAGE_PARAMETER });
    if (!Parameter?.Value) throw new Error(`The public parameter ${DEV_BOX_IMAGE_PARAMETER} has no value.`);
    return Parameter.Value;
  },
  describeBox: async (instanceId) => toBoxState(await awsSdkManager.ec2.describeInstance(instanceId)),
  startBox: (instanceId) => awsSdkManager.ec2.startInstance(instanceId),
  attachBoxProfile: (instanceId, instanceProfileName) =>
    awsSdkManager.ec2.associateInstanceProfile({ instanceId, instanceProfileName }),
  isBoxOnline: (instanceId) => awsSdkManager.systemsManager.isInstanceOnline({ instanceId }),
  runOnBox: (input) => awsSdkManager.systemsManager.runShellScriptAndWait(input),
  listFunctionsInSecurityGroup: (securityGroupId) => awsSdkManager.lambda.listFunctionsInSecurityGroup(securityGroupId),
  leases: {
    list: (prefix) => awsSdkManager.parameterStore.listByPath({ path: prefix }),
    create: (name, value) => awsSdkManager.parameterStore.createIfAbsent({ name, value }),
    delete: (names) => awsSdkManager.parameterStore.deleteMany({ names })
  }
});

/**
 * How to remove a network whose creation failed after dev stages were deployed into it, in the order that works: the
 * stages' functions keep network interfaces in its subnets, so CloudFormation cannot delete it before they are gone.
 */
export const FAILED_DEV_NETWORK_RECOVERY = [
  'Delete the dev stages that use the network, with `stacktape delete --stage <stage>`.',
  'Wait a few minutes: Lambda releases the network interfaces of deleted functions only after a while.',
  'Run `stacktape dev network delete`, then `stacktape dev`; it creates a new network.'
];

/** A network stack whose creation failed and that CloudFormation could not delete again: it has no outputs. */
export type FailedDevNetwork = { stackName: string; stackId?: string; status: string; reason?: string };

const describeFailure = ({ status, reason }: { status?: string; reason?: string }) =>
  `${status ?? 'unknown state'}${reason?.trim() ? `: ${reason.trim()}` : ''}`;

const failedDevNetworkError = (failed: FailedDevNetwork, cause?: unknown) =>
  new CliError({
    category: 'CLOUDFORMATION',
    code: 'DEV_NETWORK_CREATION_FAILED',
    cause,
    message: `The dev network stack \`${failed.stackName}\` failed to be created and was not deleted again (${describeFailure(failed)}).`,
    hints: FAILED_DEV_NETWORK_RECOVERY
  });

const readOutputs = (stackName: string, stack: SharedStackDetails): DevNetwork => {
  const output = (key: string) => {
    const value = stack.Outputs?.find(({ OutputKey }) => OutputKey === key)?.OutputValue;
    if (!value) {
      throw new CliError({
        category: 'CLOUDFORMATION',
        code: 'DEV_NETWORK_OUTPUT_MISSING',
        message: `The dev network stack \`${stackName}\` has no \`${key}\` output (${describeFailure({ status: stack.StackStatus, reason: stack.StackStatusReason })}).`,
        hints: FAILED_DEV_NETWORK_RECOVERY
      });
    }
    return value;
  };
  return {
    stackName,
    vpcId: output('VpcId'),
    privateSubnetIds: output('PrivateSubnetIds').split(','),
    lambdaSecurityGroupId: output('LambdaSecurityGroupId'),
    boxInstanceId: output('BoxInstanceId'),
    boxPrivateIp: output('BoxPrivateIp'),
    keeperFunctionName: output('KeeperFunctionName'),
    // Networks created before contract version 3 have none; they are updated before they are used.
    boxInstanceProfileName: stack.Outputs?.find(({ OutputKey }) => OutputKey === 'BoxInstanceProfileName')?.OutputValue
  };
};

/** A CloudFormation operation other than a deletion runs on the stack: a `stacktape dev` session creates or updates it. */
const isBeingChanged = (status: string | undefined) =>
  Boolean(status?.endsWith('_IN_PROGRESS') && status !== 'DELETE_IN_PROGRESS');

const devNetworkBusyError = (stackName: string, status: string | undefined) =>
  new CliError({
    category: 'CLOUDFORMATION',
    code: 'DEV_NETWORK_BUSY',
    message: `The dev network stack \`${stackName}\` is being ${status?.startsWith('CREATE') ? 'created' : 'updated'} (${status}), most likely by a \`stacktape dev\` session that just started.`,
    hints: 'Run the command again once CloudFormation has finished, in a few minutes.'
  });

const toFailedDevNetwork = (stackName: string, stack: SharedStackDetails | undefined): FailedDevNetwork | undefined => {
  const status = stack?.StackStatus;
  if (!stack || !status || stack.Outputs?.length || status === 'DELETE_COMPLETE' || status.endsWith('_IN_PROGRESS'))
    return undefined;
  return { stackName, stackId: stack.StackId, status, reason: stack.StackStatusReason?.trim() || undefined };
};

/**
 * The network's stack when its creation failed and CloudFormation could not delete it again, usually because dev
 * functions deployed while it was created keep its subnets in use. Such a stack has no outputs.
 */
export const readFailedDevNetwork = async (aws: DevNetworkAws): Promise<FailedDevNetwork | undefined> => {
  const stackName = getDevNetworkName();
  return toFailedDevNetwork(stackName, await aws.stacks.get(stackName));
};

/** The network as deployed, or `undefined` when this account and region has none. */
export const readDevNetwork = async (aws: DevNetworkAws): Promise<DevNetwork | undefined> => {
  const stackName = getDevNetworkName();
  const stack = await aws.stacks.get(stackName);
  if (!stack || stack.StackStatus === 'DELETE_COMPLETE') return undefined;
  // A network being created has no outputs yet.
  if (isBeingChanged(stack.StackStatus) && !stack.Outputs?.length)
    throw devNetworkBusyError(stackName, stack.StackStatus);
  const failed = toFailedDevNetwork(stackName, stack);
  if (failed) throw failedDevNetworkError(failed);
  if (stack.StackStatus === 'DELETE_IN_PROGRESS' && !stack.Outputs?.length) {
    throw new CliError({
      category: 'CLOUDFORMATION',
      code: 'DEV_NETWORK_BEING_DELETED',
      message: `CloudFormation is deleting the dev network stack \`${stackName}\` after its creation failed (${describeFailure({ status: stack.StackStatus, reason: stack.StackStatusReason })}).`,
      hints: [
        'Dev stages deployed into the network keep it from being deleted; then the deletion fails after a while.',
        ...FAILED_DEV_NETWORK_RECOVERY
      ]
    });
  }
  return readOutputs(stackName, stack);
};

/**
 * Waits until a deletion that runs ends: `stacktape dev network delete` may run while a session starts. A stack with
 * another id under the same name is a network another session created after the deletion.
 */
const waitForDeletion = async ({
  aws,
  stackName,
  stackId,
  pollIntervalMs,
  timeoutMs
}: {
  aws: DevNetworkAws;
  stackName: string;
  stackId: string | undefined;
  pollIntervalMs: number;
  timeoutMs: number;
}) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const stack = await aws.stacks.get(stackName);
    if (!stack || stack.StackStatus === 'DELETE_COMPLETE' || stack.StackId !== stackId) return;
    if (stack.StackStatus !== 'DELETE_IN_PROGRESS' || Date.now() > deadline) {
      throw new CliError({
        category: 'CLOUDFORMATION',
        code: 'DEV_NETWORK_DELETE_FAILED',
        message: `The dev network stack \`${stackName}\` ${stack.StackStatus === 'DELETE_IN_PROGRESS' ? 'is still being deleted' : `could not be deleted (${describeFailure({ status: stack.StackStatus, reason: stack.StackStatusReason })})`}.`,
        hints: FAILED_DEV_NETWORK_RECOVERY
      });
    }
    await delay(pollIntervalMs);
  }
};

/** What the dev stack and the box connection need of a network that is being created, as its logical ids. */
const EARLY_RESOURCES = ['Vpc', 'PrivateSubnet0', 'PrivateSubnet1', 'LambdaSecurityGroup', 'Box'] as const;

/**
 * The network that is being created, once its subnets, the dev functions' security group and the box exist. The keeper
 * function takes minutes longer: Lambda creates the network interfaces of the dev functions with it. Resolves
 * `undefined` when `isSettled` turns true first, or when the stack is not being created.
 */
const waitForBoxOfCreatedNetwork = async ({
  aws,
  stackName,
  isSettled,
  isCreationStarted,
  pollIntervalMs
}: {
  aws: DevNetworkAws;
  stackName: string;
  isSettled: () => boolean;
  /**
   * Whether the creation call returned, here or in another session. Before it returns, a stack under this name may be
   * one another session created after a deletion.
   */
  isCreationStarted: () => boolean;
  pollIntervalMs: number;
}): Promise<DevNetwork | undefined> => {
  while (!isSettled()) {
    const stack = await aws.stacks.get(stackName);
    // Before the creation call returns the stack may not exist yet; any other state is a finished creation.
    if (stack && stack.StackStatus !== 'CREATE_IN_PROGRESS') return undefined;
    if (stack && isCreationStarted()) {
      const resources = new Map(
        (await aws.stacks.listResources(stackName)).map((resource) => [resource.LogicalResourceId, resource])
      );
      const created = EARLY_RESOURCES.map((id) => resources.get(id));
      if (created.every((resource) => resource?.ResourceStatus === 'CREATE_COMPLETE' && resource.PhysicalResourceId)) {
        const [vpc, subnet0, subnet1, securityGroup, box] = created.map((resource) => resource!.PhysicalResourceId!);
        const boxPrivateIp = (await aws.describeBox(box))?.privateIp;
        if (boxPrivateIp) {
          return {
            stackName,
            vpcId: vpc,
            privateSubnetIds: [subnet0, subnet1],
            lambdaSecurityGroupId: securityGroup,
            boxInstanceId: box,
            boxPrivateIp,
            // The template names it.
            keeperFunctionName: `${stackName}-keeper`
          };
        }
      }
    }
    await delay(pollIntervalMs);
  }
  return undefined;
};

/**
 * Attaches the box's instance profile when it has none: the template starts the box without it (see the template), and
 * a session that created the network may have ended before it attached it.
 */
const attachMissingBoxProfile = async (aws: DevNetworkAws, network: DevNetwork) => {
  if (!network.boxInstanceProfileName) return;
  const box = await aws.describeBox(network.boxInstanceId);
  if (!box || box.hasInstanceProfile || box.state === 'terminated' || box.state === 'shutting-down') return;
  await aws.attachBoxProfile(network.boxInstanceId, network.boxInstanceProfileName);
};

/**
 * The user data of the deployed box, which an update keeps (see `buildDevNetworkTemplate`). Read from the stack as it is
 * when the update is submitted: a network that another CLI updated meanwhile has that CLI's user data.
 */
const readDeployedBoxUserData = async (aws: DevNetworkAws, stack: SharedStackDetails) => {
  const stackName = stack.StackName ?? getDevNetworkName();
  const userData = readDevBoxUserData(await aws.stacks.getTemplate(stackName));
  if (!userData) {
    throw new CliError({
      category: 'CLOUDFORMATION',
      code: 'DEV_NETWORK_TEMPLATE_UNREADABLE',
      message: `The template of the dev network stack \`${stackName}\` has no dev box user data that Stacktape can keep, so updating it would stop the dev box.`,
      hints: FAILED_DEV_NETWORK_RECOVERY
    });
  }
  return userData;
};

/**
 * Returns the account and region's dev network, creating it on first use or updating one created by an older Stacktape
 * version. `onCreate` runs once, before a creation starts; `onUpgrade` before this session updates an older network.
 *
 * A network that is being created is returned as soon as its box exists, about 1 minute after the creation starts, so
 * the dev stack deploys while CloudFormation finishes the network: the keeper function and the box's instance profile
 * take about 3 more minutes. That holds for a creation another session started too (`join`), which CloudFormation
 * finishes whether that session still runs or not. `ready` resolves once the network is complete and the box has its
 * instance profile, and rejects as soon as the creation fails. A session must wait for it before it reports itself
 * ready.
 */
export const ensureDevNetwork = async ({
  aws,
  onCreate,
  onUpgrade,
  onDeletionWait,
  onJoinCreation,
  pollIntervalMs
}: {
  aws: DevNetworkAws;
  onCreate: () => void;
  onUpgrade?: () => void;
  /** Called when a deletion of the network runs, before this waits for it to end and creates the network again. */
  onDeletionWait?: () => void;
  /** Called when another session creates the network, before this waits for that creation. */
  onJoinCreation?: () => void;
  pollIntervalMs?: number;
}): Promise<{ network: DevNetwork; action: 'create' | 'join' | 'upgrade' | 'reuse'; ready: Promise<void> }> => {
  const stackName = getDevNetworkName();
  let existing = await aws.stacks.get(stackName);
  if (existing?.StackStatus === 'DELETE_IN_PROGRESS' || existing?.StackStatus === 'DELETE_FAILED') {
    if (existing.StackStatus === 'DELETE_IN_PROGRESS') onDeletionWait?.();
    await waitForDeletion({
      aws,
      stackName,
      stackId: existing.StackId,
      pollIntervalMs: pollIntervalMs ?? 5000,
      timeoutMs: 20 * 60_000
    });
    existing = undefined;
  }
  const failedBefore = toFailedDevNetwork(stackName, existing);
  if (failedBefore) throw failedDevNetworkError(failedBefore);
  // A session that finds another one's creation running uses the network as early as the creating session.
  const joinsCreation = existing?.StackStatus === 'CREATE_IN_PROGRESS';
  const existingVersion = Number(
    existing?.Outputs?.find(({ OutputKey }) => OutputKey === 'ContractVersion')?.OutputValue
  );
  if (!joinsCreation && existingVersion < DEV_NETWORK_CONTRACT_VERSION) onUpgrade?.();
  let createdHere = false;
  const adapter: SharedResourceStackAdapter = {
    ...aws.stacks,
    create: async (input) => {
      const created = await aws.stacks.create(input);
      createdHere = true;
      return created;
    }
  };
  const manager = new SharedResourceStackManager({ adapter, pollIntervalMs });
  const ensured = manager
    .ensure({
      kind: DEV_NETWORK_KIND,
      contractVersion: DEV_NETWORK_CONTRACT_VERSION,
      ownershipKey: stackName,
      stackName,
      // A new image would replace the box and change its private IP: keep the image the network was created with.
      parameters: { ImageId: existing ? '' : await aws.resolveBoxImageId() },
      mergeParameters: ({ desired, existing: current }) => ({ ImageId: current.ImageId || desired.ImageId }),
      template: buildDevNetworkTemplate({ networkName: stackName }),
      templateForUpdate: async (deployed) =>
        buildDevNetworkTemplate({ networkName: stackName, boxUserData: await readDeployedBoxUserData(aws, deployed) }),
      beforeCreate: async () => onCreate()
    })
    .then(async ({ action }) => {
      const stack = await aws.stacks.get(stackName);
      if (!stack) {
        throw new CliError({
          category: 'CLOUDFORMATION',
          code: 'DEV_NETWORK_DISAPPEARED',
          message: `The dev network stack \`${stackName}\` disappeared while it was being prepared: \`stacktape dev network delete\` probably deleted it.`,
          hints: 'Run `stacktape dev` again; it creates a new network.'
        });
      }
      const network = readOutputs(stackName, stack);
      return { action, network, profileAttached: attachMissingBoxProfile(aws, network) };
    });
  let settled = false;
  ensured.then(
    () => (settled = true),
    () => (settled = true)
  );
  const isSettled = () => settled;
  const pollMs = pollIntervalMs ?? 3000;
  // CloudFormation's rollback of a failed creation can take far longer than the creation, for example while network
  // interfaces of dev functions block it, so a failure is reported as soon as the stack leaves the creation.
  const watchesCreation = !existing || existing.StackStatus === 'CREATE_IN_PROGRESS';
  const creationFailed = watchesCreation
    ? (async (): Promise<never> => {
        while (!isSettled()) {
          await delay(pollMs);
          const stack = await aws.stacks.get(stackName).catch(() => undefined);
          const status = stack?.StackStatus;
          if (status && status !== 'CREATE_IN_PROGRESS' && status !== 'CREATE_COMPLETE' && !isSettled()) {
            throw new Error(`CloudFormation reports ${describeFailure({ status, reason: stack?.StackStatusReason })}.`);
          }
        }
        return new Promise<never>(() => {});
      })()
    : new Promise<never>(() => {});
  creationFailed.catch(() => {});
  const creationFailedError = (error: Error, deployedMeanwhile: boolean) =>
    new CliError({
      category: 'CLOUDFORMATION',
      code: 'DEV_NETWORK_CREATE_FAILED',
      cause: error,
      message: `Creating the dev network \`${stackName}\` failed. ${error.message}`,
      hints: [
        deployedMeanwhile
          ? 'This session deployed its dev stage into the network meanwhile, so CloudFormation cannot delete the failed network until the stage is gone.'
          : 'Another `stacktape dev` session created it and may have deployed its dev stage into it; CloudFormation cannot delete the failed network until such stages are gone.',
        ...FAILED_DEV_NETWORK_RECOVERY
      ]
    });
  if (joinsCreation) onJoinCreation?.();
  const early =
    !existing || joinsCreation
      ? await Promise.race([
          waitForBoxOfCreatedNetwork({
            aws,
            stackName,
            isSettled,
            isCreationStarted: () => createdHere || joinsCreation,
            pollIntervalMs: pollMs
          }),
          creationFailed
        ]).catch((error: Error) => {
          throw creationFailedError(error, false);
        })
      : undefined;
  if (early) {
    const ready = Promise.race([ensured.then(({ profileAttached }) => profileAttached), creationFailed]).catch(
      (error: Error) => {
        throw error instanceof CliError ? error : creationFailedError(error, true);
      }
    );
    // Awaited later; until then a failed creation must not crash the process.
    ready.catch(() => {});
    return { network: early, action: joinsCreation ? 'join' : 'create', ready };
  }
  const { action, network, profileAttached } = await Promise.race([ensured, creationFailed]).catch(
    async (error: unknown) => {
      if (!(error instanceof CliError) && watchesCreation) throw creationFailedError(error as Error, false);
      // A creation that failed and could not be deleted again, by this session or another, needs the recovery steps.
      const failed = toFailedDevNetwork(stackName, await aws.stacks.get(stackName).catch(() => undefined));
      if (failed) throw failedDevNetworkError(failed, error);
      throw error;
    }
  );
  profileAttached.catch(() => {});
  return { network, action, ready: profileAttached };
};

const BOX_POLL_MS = 2000;

/** CloudFormation updates the network, or rolls an update back; either may stop the box and start it again. */
const isBeingUpdated = (status: string | undefined) =>
  Boolean(status?.startsWith('UPDATE_') && status.endsWith('_IN_PROGRESS'));

/**
 * Starts the box if it is stopped and resolves once it runs. A box that is stopping (its idle stop) is started again
 * once the stop completes.
 *
 * A stopped box of a network that CloudFormation updates stays stopped: the update may have stopped it to change it, and
 * starting it then keeps the update waiting for the stop until someone stops the box again (r2ab). CloudFormation starts
 * the box itself when it is done; a box still stopped after the update is started here.
 */
export const wakeDevBox = async ({
  aws,
  instanceId,
  stackName,
  timeoutMs = 5 * 60_000,
  updateTimeoutMs = 20 * 60_000,
  pollMs = BOX_POLL_MS,
  onStart,
  onNetworkUpdate
}: {
  aws: DevNetworkAws;
  instanceId: string;
  /** The network's stack, whose updates this waits for; without it, a stopped box is always started. */
  stackName?: string;
  timeoutMs?: number;
  /** How long a stopped box waits for an update of the network. */
  updateTimeoutMs?: number;
  pollMs?: number;
  /** Called once when the box is not running yet, so the caller can say that it waits for it. */
  onStart?: () => void;
  /** Called once when a stopped box waits for CloudFormation to finish updating the network. */
  onNetworkUpdate?: (status: string) => void;
}): Promise<{ started: boolean }> => {
  let deadline = Date.now() + timeoutMs;
  let started = false;
  let waiting = false;
  let updateSince: number | undefined;
  while (Date.now() < deadline) {
    const box = await aws.describeBox(instanceId);
    if (!box || box.state === 'terminated' || box.state === 'shutting-down') {
      throw new CliError({
        category: 'AWS',
        code: 'DEV_BOX_TERMINATED',
        message: `The dev box ${instanceId} no longer exists.`,
        hints: 'Delete the dev network with `stacktape dev network delete`; the next `stacktape dev` creates it again.'
      });
    }
    if (box.state === 'running') return { started };
    const status = stackName ? (await aws.stacks.get(stackName))?.StackStatus : undefined;
    if (isBeingUpdated(status)) {
      if (updateSince === undefined) {
        updateSince = Date.now();
        deadline = Math.max(deadline, updateSince + updateTimeoutMs);
        onNetworkUpdate?.(status!);
      }
      if (Date.now() - updateSince > updateTimeoutMs) throw devBoxHeldByUpdateError(stackName!, status!);
      await delay(pollMs);
      continue;
    }
    if (!waiting) {
      waiting = true;
      onStart?.();
    }
    if (box.state === 'stopped') {
      await aws.startBox(instanceId);
      started = true;
    }
    await delay(pollMs);
  }
  if (updateSince !== undefined && stackName) {
    const status = (await aws.stacks.get(stackName))?.StackStatus;
    if (isBeingUpdated(status)) throw devBoxHeldByUpdateError(stackName, status!);
  }
  throw new CliError({
    category: 'AWS',
    code: 'DEV_BOX_START_TIMEOUT',
    message: `The dev box ${instanceId} did not start within ${Math.round(timeoutMs / 60_000)} minutes.`,
    hints: 'Check the instance in the EC2 console, then run `stacktape dev` again.'
  });
};

const devBoxHeldByUpdateError = (stackName: string, status: string) =>
  new CliError({
    category: 'CLOUDFORMATION',
    code: 'DEV_NETWORK_UPDATE_HOLDS_BOX',
    message: `The dev box stays stopped while CloudFormation updates the dev network stack \`${stackName}\` (${status}), and the update has not ended.`,
    hints: [
      'CloudFormation stops the dev box when an update changes it. A `stacktape dev` session of an older Stacktape version starts the box again at once, and the update then waits until the box is stopped.',
      'Stop the `stacktape dev` sessions of older Stacktape versions in this AWS account and region, then run `stacktape dev` again.'
    ]
  });

/**
 * Resolves once the box runs and its SSM agent is connected, so a session can start. A box that stops meanwhile (its
 * idle stop, or someone stopping it) is started again instead of waiting for SSM until the deadline, unless the network
 * is being updated (see `wakeDevBox`).
 */
export const waitForDevBoxOnline = async ({
  aws,
  instanceId,
  stackName,
  timeoutMs = 5 * 60_000,
  pollMs = BOX_POLL_MS,
  onStart,
  onNetworkUpdate
}: {
  aws: DevNetworkAws;
  instanceId: string;
  stackName?: string;
  timeoutMs?: number;
  pollMs?: number;
  /** Called when the box has to be started again. */
  onStart?: () => void;
  onNetworkUpdate?: (status: string) => void;
}) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // The instance state first: SSM can report a box online for a while after it stopped.
    const box = await aws.describeBox(instanceId);
    if (box?.state !== 'running' && box?.state !== 'pending') {
      await wakeDevBox({ aws, instanceId, stackName, pollMs, onStart, onNetworkUpdate });
      continue;
    }
    if (box.state === 'running' && (await aws.isBoxOnline(instanceId))) return;
    await delay(pollMs);
  }
  throw new CliError({
    category: 'AWS',
    code: 'DEV_BOX_SSM_TIMEOUT',
    message: `The dev box ${instanceId} runs, but its SSM agent did not connect within ${Math.round(timeoutMs / 60_000)} minutes.`,
    hints: [
      'The box needs outbound internet for SSM. Check the instance in the EC2 console, then run `stacktape dev` again.',
      ...REPLACE_DEV_NETWORK_HINTS
    ]
  });
};

/**
 * What to do with a box that never connects to SSM, for instance one of a network created before the box installed
 * nftables without dnf, which ran out of memory there: a new network gets a healthy box.
 */
export const REPLACE_DEV_NETWORK_HINTS = [
  'When it keeps failing, replace the dev network. Delete the dev stages that use it (`stacktape delete --stage <stage>`) and its `stacktape tunnel --websockets` tunnels (`stacktape tunnel list`, then `stacktape tunnel delete --name <name>`; they get new addresses), then run `stacktape dev network delete`. The next `stacktape dev` or `stacktape tunnel --websockets` creates a new network in about 5 minutes.'
];

/**
 * Installs the relay of the network's relay parameter on the running box and restarts the relay service (see
 * `getDevBoxRelayUpdateScript`). Every session connected to the relay reconnects within seconds.
 */
export const updateDevBoxRelay = async ({ aws, network }: { aws: DevNetworkAws; network: DevNetwork }) => {
  await aws.runOnBox({
    instanceId: network.boxInstanceId,
    script: getDevBoxRelayUpdateScript(getDevNetworkRelayParameterName(network.stackName)),
    comment: `Stacktape: update the relay of the dev box of ${network.stackName}`
  });
};

/** A live `stacktape dev` session in the network, as the relay reports it. */
export type LiveDevSession = { stack: string; label: string; since: number };

/**
 * Deletes the network and its leases. It refuses up front, instead of failing after many minutes or breaking someone's
 * session:
 * - while CloudFormation creates or updates the network, which a starting `stacktape dev` session does;
 * - while `stacktape dev` sessions use the network, unless `force`. A session keeps the box running, so only a running
 *   or starting box is asked; a box whose sessions cannot be listed refuses too;
 * - while dev functions are in the network: they keep its subnets in use, and the deletion would fail.
 *
 * The stack state is read again right before the deletion, so an update a session started meanwhile is not cut off.
 * A deletion that runs already is waited for. A session that starts during the deletion creates a new network under
 * the same name once the old one is gone; the deletion then ends without removing the leases the new one may use.
 */
export const deleteDevNetwork = async ({
  aws,
  network,
  force = false,
  findLiveSessions,
  beforeDelete,
  onWaiting,
  pollIntervalMs = 5000,
  timeoutMs = DEV_NETWORK_DELETE_TIMEOUT_MS
}: {
  aws: DevNetworkAws;
  network: DevNetwork;
  force?: boolean;
  /** Lists the sessions through the relay of a running box; rejects when it cannot. */
  findLiveSessions: (network: DevNetwork) => Promise<LiveDevSession[]>;
  /** Runs once the checks passed, right before the network's stack is deleted: removes what depends on the network. */
  beforeDelete?: () => Promise<void>;
  onWaiting?: (progress: DevNetworkDeletionProgress) => void;
  pollIntervalMs?: number;
  timeoutMs?: number;
}) => {
  const assertNotBeingChanged = async () => {
    const stack = await aws.stacks.get(network.stackName);
    if (isBeingChanged(stack?.StackStatus)) throw devNetworkBusyError(network.stackName, stack?.StackStatus);
    return stack;
  };
  let stack = await assertNotBeingChanged();
  if (stack && stack.StackStatus !== 'DELETE_IN_PROGRESS') {
    const box = await aws.describeBox(network.boxInstanceId);
    if (!force && (box?.state === 'running' || box?.state === 'pending')) {
      let sessions: LiveDevSession[];
      try {
        sessions = await findLiveSessions(network);
      } catch (error) {
        throw new CliError({
          category: 'CLI',
          code: 'DEV_NETWORK_SESSIONS_UNKNOWN',
          message: `The dev box runs, so a \`stacktape dev\` session may use the network, but its sessions could not be listed: ${(error as Error).message}.`,
          hints: [
            'Run the command again in a minute. A box that has just started needs about a minute to answer.',
            'To delete the network anyway, add `--force`; sessions that use it lose their connection.'
          ]
        });
      }
      if (sessions.length) {
        const listed = sessions
          .map(
            ({ stack: stackName, label, since }) =>
              `${stackName} (${label}, since ${formatTimeWithZone(new Date(since * 1000))})`
          )
          .join(', ');
        throw new CliError({
          category: 'CLI',
          code: 'DEV_NETWORK_SESSIONS_LIVE',
          message: `\`stacktape dev\` sessions use the dev network: ${listed}.`,
          hints: [
            'Stop those sessions, then delete their dev stages with `stacktape delete --stage <stage>`.',
            'To delete the network anyway, add `--force`; those sessions lose their connection.'
          ]
        });
      }
    }
    const users = (await aws.listFunctionsInSecurityGroup(network.lambdaSecurityGroupId)).filter(
      (name) => name !== network.keeperFunctionName
    );
    if (users.length) {
      throw new CliError({
        category: 'CLI',
        code: 'DEV_NETWORK_IN_USE',
        message: `The dev network is still used by ${users.length} dev function${users.length === 1 ? '' : 's'}: ${users.join(', ')}.`,
        hints: 'Delete the dev stages they belong to first, with `stacktape delete --stage <stage>`.'
      });
    }
    await beforeDelete?.();
    // A session may have started creating or updating the network while the checks above ran.
    stack = await assertNotBeingChanged();
    await aws.stacks.delete(network.stackName);
  }
  return waitForNetworkDeletion({
    aws,
    stackName: network.stackName,
    stackId: stack?.StackId,
    deleteStartedFrom: stack?.StackStatus,
    onWaiting,
    pollIntervalMs,
    timeoutMs
  });
};

/**
 * Lambda releases the network interfaces of deleted VPC functions only after a while, and CloudFormation cannot delete
 * the network's subnets and security group until it has. A network whose dev stages were just deleted took 1,207 s in
 * the r2p dogfood run; AWS documents up to 20 minutes, and it has been seen to take longer.
 */
const DEV_NETWORK_DELETE_TIMEOUT_MS = 45 * 60_000;

export type DevNetworkDeletionProgress = {
  elapsedMs: number;
  /** The network's resources CloudFormation is deleting now. */
  deleting: string[];
  /** Whether it waits for Lambda to release network interfaces in the subnets or the functions' security group. */
  waitingForLambdaNetworkInterfaces: boolean;
};

const LAMBDA_NETWORK_INTERFACE_HOLDERS = /^(PrivateSubnet\d+|LambdaSecurityGroup|Keeper)$/;

/**
 * Waits for a deletion of the network's stack, then removes its leases. A stack with another id under the same name is a
 * network a session created after the deletion; its leases are kept. A deletion started on a stack in `DELETE_FAILED`
 * reads that state until CloudFormation has started it, so the state counts only after the deletion was seen running.
 */
const waitForNetworkDeletion = async ({
  aws,
  stackName,
  stackId,
  deleteStartedFrom,
  onWaiting,
  pollIntervalMs,
  timeoutMs
}: {
  aws: DevNetworkAws;
  stackName: string;
  stackId: string | undefined;
  deleteStartedFrom: string | undefined;
  onWaiting?: (progress: DevNetworkDeletionProgress) => void;
  pollIntervalMs: number;
  timeoutMs: number;
}) => {
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let seenRunning = deleteStartedFrom !== 'DELETE_FAILED';
  for (;;) {
    const current = await aws.stacks.get(stackName);
    if (!current || current.StackStatus === 'DELETE_COMPLETE') break;
    if (stackId && current.StackId !== stackId) return { deletedLeases: 0, recreated: true };
    if (current.StackStatus === 'DELETE_IN_PROGRESS') seenRunning = true;
    if (Date.now() > deadline) {
      throw new CliError({
        category: 'CLOUDFORMATION',
        code: 'DEV_NETWORK_DELETE_TIMEOUT',
        message: `The dev network stack \`${stackName}\` is still being deleted (${current.StackStatus}).`,
        hints: 'Run the command again later; it continues the deletion.'
      });
    }
    if (onWaiting && current.StackStatus === 'DELETE_IN_PROGRESS') {
      const deleting = (await aws.stacks.listResources(stackName).catch(() => []))
        .filter(({ ResourceStatus }) => ResourceStatus === 'DELETE_IN_PROGRESS')
        .map(({ LogicalResourceId }) => LogicalResourceId ?? '')
        .filter(Boolean);
      onWaiting({
        elapsedMs: Date.now() - startedAt,
        deleting,
        waitingForLambdaNetworkInterfaces: deleting.some((name) => LAMBDA_NETWORK_INTERFACE_HOLDERS.test(name))
      });
    }
    if (current.StackStatus === 'DELETE_FAILED' && seenRunning) {
      throw new CliError({
        category: 'CLOUDFORMATION',
        code: 'DEV_NETWORK_DELETE_FAILED',
        message: `CloudFormation could not delete the dev network stack \`${stackName}\` (${describeFailure({ status: current.StackStatus, reason: current.StackStatusReason })}).`,
        hints: [
          'Lambda releases the network interfaces of deleted dev functions only after a few minutes; run the command again then.',
          'If it fails again, the CloudFormation console shows which resource is still in use.'
        ]
      });
    }
    await delay(pollIntervalMs);
  }
  const leases = await aws.leases.list(getDevNetworkLeaseParameterPrefix(stackName));
  // The port reservations and holder records of the stages go with the network (see `leases.ts`, `holders.ts`).
  const ports = await aws.leases.list(getDevNetworkPortParameterPrefix(stackName));
  const holders = await aws.leases.list(getDevNetworkHolderParameterPrefix(stackName));
  // A session waiting for the deletion may have created a new network under the same name meanwhile, and recorded its
  // leases and holder in it: they were listed after its stack existed, so a stack that exists now keeps them (r2af).
  const after = await aws.stacks.get(stackName);
  if (after && after.StackStatus !== 'DELETE_COMPLETE') return { deletedLeases: 0, recreated: true };
  const names = [...leases, ...ports, ...holders].map(({ name }) => name);
  if (names.length) await aws.leases.delete(names);
  return { deletedLeases: leases.length, recreated: false };
};

/**
 * Deletes a network whose creation failed (see `readFailedDevNetwork`) by its stack name alone: it has no box or relay
 * to ask, and no outputs. It refuses a stack Stacktape does not own, and while dev functions still use the network's
 * security group, whose network interfaces would make the deletion fail again.
 */
export const deleteFailedDevNetwork = async ({
  aws,
  failed,
  pollIntervalMs = 5000,
  timeoutMs = DEV_NETWORK_DELETE_TIMEOUT_MS
}: {
  aws: DevNetworkAws;
  failed: FailedDevNetwork;
  pollIntervalMs?: number;
  timeoutMs?: number;
}) => {
  const stack = await aws.stacks.get(failed.stackName);
  if (!stack || stack.StackStatus === 'DELETE_COMPLETE') return { deletedLeases: 0, recreated: false };
  if (stack.StackId !== failed.stackId || isBeingChanged(stack.StackStatus))
    throw devNetworkBusyError(failed.stackName, stack.StackStatus);
  const kind = stack.Tags?.find(({ Key }) => Key === 'stacktape:shared-resource-kind')?.Value;
  if (kind !== DEV_NETWORK_KIND) {
    throw new CliError({
      category: 'CLOUDFORMATION',
      code: 'DEV_NETWORK_FOREIGN',
      message: `The CloudFormation stack \`${failed.stackName}\` is not a Stacktape dev network; Stacktape does not delete it.`,
      hints: 'Check who created the stack, and delete it in the CloudFormation console if it is safe to.'
    });
  }
  if (stack.StackStatus !== 'DELETE_IN_PROGRESS') {
    const resources = await aws.stacks.listResources(failed.stackName);
    const securityGroupId = resources.find(
      ({ LogicalResourceId, ResourceStatus }) =>
        LogicalResourceId === 'LambdaSecurityGroup' && ResourceStatus !== 'DELETE_COMPLETE'
    )?.PhysicalResourceId;
    const users = securityGroupId
      ? (await aws.listFunctionsInSecurityGroup(securityGroupId)).filter(
          (name) => name !== `${failed.stackName}-keeper`
        )
      : [];
    if (users.length) {
      throw new CliError({
        category: 'CLI',
        code: 'DEV_NETWORK_IN_USE',
        message: `The failed dev network is still used by ${users.length} dev function${users.length === 1 ? '' : 's'}: ${users.join(', ')}.`,
        hints: FAILED_DEV_NETWORK_RECOVERY
      });
    }
    await aws.stacks.delete(failed.stackName);
  }
  return waitForNetworkDeletion({
    aws,
    stackName: failed.stackName,
    stackId: stack.StackId,
    deleteStartedFrom: stack.StackStatus,
    pollIntervalMs,
    timeoutMs
  });
};
