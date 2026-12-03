import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { Capability, OnFailure } from '@aws-sdk/client-cloudformation';
import { setTimeout as delay } from 'node:timers/promises';
import { SharedResourceStackManager, type SharedStackDetails } from '@domain-services/shared-resource-stack-manager';
import { getTunnelStackName, TUNNEL_STACK_NAME_PREFIX } from '@stacktape/naming/shared-stacks';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError } from '@utils/errors';
import type { TunnelEndpoint } from './client';
import { sanitizeTunnelName, TUNNEL_NAME_PATTERN } from './protocol';
import { readTunnelTransport, toRelayEndpoint } from './relay-transport';
import { buildTunnelStackTemplate, TUNNEL_CONTRACT_VERSION, TUNNEL_KIND } from './template';

export type TunnelEndpointStack = TunnelEndpoint & {
  name: string;
  stackName: string;
  functionName: string;
  contractVersion: number;
};

/** The CloudFormation operations of tunnel endpoints, narrow so the flow can be tested with fakes. */
export type TunnelStacksAws = {
  get: (stackName: string) => Promise<SharedStackDetails | undefined>;
  create: (input: {
    stackName: string;
    template: CloudFormationTemplate;
    parameters: Array<{ ParameterKey: string; ParameterValue: string }>;
    tags: Array<{ Key: string; Value: string }>;
  }) => Promise<unknown>;
  update: (input: {
    stackName: string;
    template: CloudFormationTemplate;
    parameters: Array<{ ParameterKey: string; ParameterValue: string }>;
    tags: Array<{ Key: string; Value: string }>;
  }) => Promise<unknown>;
  delete: (stackName: string) => Promise<void>;
  /** Stacks whose name starts with the tunnel prefix, deleted ones excluded. */
  list: () => Promise<SharedStackDetails[]>;
  countResources: (stackName: string) => Promise<{ done: number; total: number }>;
};

export const createTunnelStacksAws = (): TunnelStacksAws => ({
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
  list: async () => {
    const names = (await awsSdkManager.cloudFormation.list())
      .filter(
        ({ StackName, StackStatus }) =>
          StackName?.startsWith(TUNNEL_STACK_NAME_PREFIX) && StackStatus !== 'DELETE_COMPLETE'
      )
      .map(({ StackName }) => StackName!);
    const stacks = await Promise.all(names.map((name) => awsSdkManager.cloudFormation.getDetails(name)));
    return stacks.filter((stack): stack is NonNullable<typeof stack> => Boolean(stack));
  },
  countResources: async (stackName) => {
    const resources = await awsSdkManager.cloudFormation.getResources(stackName);
    return {
      done: resources.filter(
        ({ ResourceStatus }) => ResourceStatus === 'CREATE_COMPLETE' || ResourceStatus === 'UPDATE_COMPLETE'
      ).length,
      total: resources.length
    };
  }
});

/** The resources a new endpoint creates, for its progress line. */
const ENDPOINT_RESOURCE_COUNT = 8;

/**
 * The tunnel name to use: `--name` when given (it must already be valid), otherwise the current directory's name made
 * valid. `derived` says which, so the command can tell the user.
 */
export const resolveTunnelName = ({ name, directory }: { name?: string; directory: string }) => {
  if (name !== undefined) {
    if (!TUNNEL_NAME_PATTERN.test(name)) {
      throw new CliError({
        category: 'CLI',
        code: 'TUNNEL_NAME_INVALID',
        message: `\`${name}\` cannot be a tunnel name.`,
        hints: `Use lowercase letters, digits and hyphens, at most 40 characters, for example \`--name ${sanitizeTunnelName(name) || 'my-app'}\`.`
      });
    }
    return { name, derived: false };
  }
  const derived = sanitizeTunnelName(directory.split(/[\\/]/).filter(Boolean).at(-1) ?? '');
  if (!derived) {
    throw new CliError({
      category: 'CLI',
      code: 'TUNNEL_NAME_REQUIRED',
      message: 'The current directory has no name a tunnel can use.',
      hints: 'Name the tunnel with `--name`, for example `--name my-app`.'
    });
  }
  return { name: derived, derived: true };
};

/**
 * A tunnel name keeps the transport it was created with, and with it its address: the CLI never moves a name to the
 * other transport by itself, because the address would change.
 */
export const tunnelTransportMismatchError = ({
  name,
  existing,
  requested
}: {
  name: string;
  existing: 'serverless' | 'relay';
  requested: 'serverless' | 'relay';
}) =>
  new CliError({
    category: 'CLI',
    code: 'TUNNEL_TRANSPORT_MISMATCH',
    message:
      existing === 'serverless'
        ? `The tunnel \`${name}\` was created without \`--websockets\`, and a tunnel keeps its kind and address.`
        : `The tunnel \`${name}\` was created with \`--websockets\`, and a tunnel keeps its kind and address.`,
    hints:
      requested === 'relay'
        ? [
            `To get WebSockets under a new address, use another name: \`stacktape tunnel --websockets --name ${name}-ws\`.`,
            `Or delete this tunnel first with \`stacktape tunnel delete --name ${name}\`; the new one gets a new address.`
          ]
        : [`Delete it with \`stacktape tunnel delete --name ${name}\` to create it again without \`--websockets\`.`]
  });

const output = (stack: SharedStackDetails, key: string) =>
  stack.Outputs?.find(({ OutputKey }) => OutputKey === key)?.OutputValue;

const toEndpoint = (stack: SharedStackDetails): TunnelEndpointStack | undefined => {
  const name = output(stack, 'OwnershipKey');
  const url = output(stack, 'TunnelUrl');
  const queueUrl = output(stack, 'TunnelQueueUrl');
  const tableName = output(stack, 'TunnelTableName');
  const functionName = output(stack, 'TunnelFunctionName');
  if (output(stack, 'ResourceKind') !== TUNNEL_KIND || !name || !url || !queueUrl || !tableName || !functionName) {
    return undefined;
  }
  return {
    name,
    stackName: stack.StackName ?? getTunnelStackName(name),
    url,
    queueUrl,
    tableName,
    functionName,
    contractVersion: Number(output(stack, 'ContractVersion'))
  };
};

/** A tunnel's stack, its transport, and its endpoint when the stack has one. */
const describeTunnelStack = (stack: SharedStackDetails) => {
  const transport = readTunnelTransport(stack);
  return {
    stack,
    transport,
    endpoint: transport === 'serverless' ? toEndpoint(stack) : undefined,
    relayEndpoint: transport === 'relay' ? toRelayEndpoint(stack) : undefined
  };
};

/** The endpoint of `name` as deployed, or `undefined` when it does not exist. */
export const readTunnelEndpoint = async (aws: TunnelStacksAws, name: string) => {
  const stack = await aws.get(getTunnelStackName(name));
  if (!stack || stack.StackStatus === 'DELETE_COMPLETE') return undefined;
  return describeTunnelStack(stack);
};

/**
 * The endpoint of `name`, created on first use (about a minute) and updated in place when an older CLI created it.
 * Neither changes its address. `onProgress` reports the creation every few seconds.
 */
export const ensureTunnelEndpoint = async ({
  aws,
  name,
  onCreate,
  onUpgrade,
  onProgress,
  pollIntervalMs = 3000
}: {
  aws: TunnelStacksAws;
  name: string;
  onCreate?: () => void;
  onUpgrade?: () => void;
  onProgress?: (progress: { elapsedMs: number; done: number; total: number }) => void;
  pollIntervalMs?: number;
}): Promise<{ endpoint: TunnelEndpointStack; action: 'create' | 'upgrade' | 'reuse' }> => {
  const stackName = getTunnelStackName(name);
  const existing = await aws.get(stackName);
  // The contract versions of the two transports are unrelated: a relay stack must never get this template.
  if (existing && existing.StackStatus !== 'DELETE_COMPLETE' && readTunnelTransport(existing) === 'relay')
    throw tunnelTransportMismatchError({ name, existing: 'relay', requested: 'serverless' });
  const existingVersion = Number(output(existing ?? {}, 'ContractVersion'));
  if (existing && existingVersion < TUNNEL_CONTRACT_VERSION && !existing.StackStatus?.endsWith('_IN_PROGRESS'))
    onUpgrade?.();
  if (existing?.StackStatus === 'ROLLBACK_COMPLETE' || existing?.StackStatus === 'DELETE_FAILED') {
    throw new CliError({
      category: 'CLOUDFORMATION',
      code: 'TUNNEL_ENDPOINT_BROKEN',
      message: `The stack of the tunnel \`${name}\` (\`${stackName}\`) is in a failed state (${existing.StackStatus}${existing.StackStatusReason ? `: ${existing.StackStatusReason}` : ''}).`,
      hints: [`Delete it with \`stacktape tunnel delete --name ${name}\`, then run \`stacktape tunnel\` again.`]
    });
  }
  const manager = new SharedResourceStackManager({ adapter: aws, pollIntervalMs });
  const startedAt = Date.now();
  const settled = new AbortController();
  const progress = (async () => {
    if (!onProgress) return;
    while (!settled.signal.aborted) {
      await delay(pollIntervalMs);
      if (settled.signal.aborted) return;
      const counts = await aws.countResources(stackName).catch(() => undefined);
      if (counts && !settled.signal.aborted)
        onProgress({
          elapsedMs: Date.now() - startedAt,
          done: counts.done,
          total: Math.max(counts.total, ENDPOINT_RESOURCE_COUNT)
        });
    }
  })();
  try {
    const { action } = await manager.ensure({
      kind: TUNNEL_KIND,
      contractVersion: TUNNEL_CONTRACT_VERSION,
      ownershipKey: name,
      stackName,
      parameters: {},
      template: buildTunnelStackTemplate({ tunnelName: name }),
      beforeCreate: async () => onCreate?.(),
      recreateAfterDeletion: true
    });
    const stack = await aws.get(stackName);
    const endpoint = stack && toEndpoint(stack);
    if (!endpoint) {
      throw new CliError({
        category: 'CLOUDFORMATION',
        code: 'TUNNEL_ENDPOINT_OUTPUTS_MISSING',
        message: `The stack of the tunnel \`${name}\` (\`${stackName}\`) has no address.`,
        hints: [`Delete it with \`stacktape tunnel delete --name ${name}\`, then run \`stacktape tunnel\` again.`]
      });
    }
    return { endpoint, action };
  } finally {
    settled.abort();
    await progress.catch(() => {});
  }
};

/** Every tunnel endpoint of the account and region. */
export const listTunnelEndpoints = async (aws: TunnelStacksAws) => {
  const stacks = await aws.list();
  return stacks
    .filter((stack) => stack.StackStatus !== 'DELETE_COMPLETE')
    .map((stack) => describeTunnelStack(stack))
    .sort((left, right) => (left.stack.StackName ?? '').localeCompare(right.stack.StackName ?? ''));
};

/**
 * Deletes the stack of `name` and waits until CloudFormation has removed it: about a minute, or about 5 minutes for a
 * `--websockets` tunnel, whose CloudFront distribution is disabled before it is deleted.
 */
export const deleteTunnelEndpoint = async ({
  aws,
  name,
  pollIntervalMs = 3000,
  timeoutMs = 25 * 60_000
}: {
  aws: TunnelStacksAws;
  name: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
}) => {
  const stackName = getTunnelStackName(name);
  const before = await aws.get(stackName);
  if (!before || before.StackStatus === 'DELETE_COMPLETE') return { deleted: false as const };
  await aws.delete(stackName);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const stack = await aws.get(stackName);
    if (!stack || stack.StackStatus === 'DELETE_COMPLETE' || stack.StackId !== before.StackId)
      return { deleted: true as const };
    if (stack.StackStatus === 'DELETE_FAILED' || Date.now() > deadline) {
      throw new CliError({
        category: 'CLOUDFORMATION',
        code: 'TUNNEL_DELETE_FAILED',
        message: `The stack of the tunnel \`${name}\` (\`${stackName}\`) ${stack.StackStatus === 'DELETE_FAILED' ? `could not be deleted: ${stack.StackStatusReason ?? 'no reason given'}` : 'is still being deleted'}.`,
        hints: 'Check the stack in the CloudFormation console, then run the command again.'
      });
    }
    await delay(pollIntervalMs);
  }
};
