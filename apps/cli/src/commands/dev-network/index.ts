import type { RelaySessionInfo } from '../dev/tunnel-manager';
import type { DevNetworkDeletionProgress } from '@domain-services/dev-network';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager, UserCancelledError } from '@application-services/tui-manager';
import {
  createDevNetworkAws,
  deleteDevNetwork,
  deleteFailedDevNetwork,
  FAILED_DEV_NETWORK_RECOVERY,
  getDevNetworkName,
  readDevNetwork,
  readFailedDevNetwork
} from '@domain-services/dev-network';
import { createTunnelStacksAws } from '@domain-services/tunnel';
import {
  createRelayTransportAws,
  deleteTunnelGateway,
  listNetworkRelayTunnels,
  output
} from '@domain-services/tunnel/relay-transport';
import { parseDevRelayDistributionComment } from '@domain-services/tunnel/dev-endpoints';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { getDevNetworkGatewayStackName, getDevNetworkLeaseParameterPrefix } from '@stacktape/naming/shared-stacks';
import { CliError, confirmationRequiredError } from '@utils/errors';
import { loadUserCredentials } from '../_utils/initialization';
import { canAskForConfirmation, isAgentMode } from '../_utils/agent-mode';
import { queryDevBoxRelay } from '../dev/dev-box';
import { listRelaySessions } from '../dev/tunnel-manager';
import { formatTimeWithZone } from '@utils/formatting';

const describeBoxState = (state: string | undefined) => {
  if (state === 'running') return 'running (about $0.01 per hour; it stops itself 30 minutes after the last session)';
  if (state === 'stopped')
    return 'stopped (about $0.75 per month for its disk and relay parameter; the next `stacktape dev` starts it)';
  return state ?? 'unknown';
};

/** How long `dev network` waits for a running box's relay to list its sessions. */
const SESSIONS_TIMEOUT_MS = 30_000;

/** A `stacktape dev` session that holds a stage, as `dev network` reports it. */
export type DevStageHolder = { stack: string; holder: string; since: string };

/**
 * The live `stacktape dev` sessions of the network, from the relay of a running box. A session keeps the box running,
 * so a stopped box has none and is not started to ask. `undefined` with a reason when the relay cannot be asked.
 */
export const readStageHolders = async ({
  boxState,
  listSessions
}: {
  boxState: string | undefined;
  /** Lists the sessions through the relay of the running box; rejects when it cannot. */
  listSessions: () => Promise<RelaySessionInfo[]>;
}): Promise<{ holders: DevStageHolder[] } | { holders: undefined; reason: string }> => {
  if (boxState !== 'running' && boxState !== 'pending') return { holders: [] };
  try {
    const sessions = await listSessions();
    return {
      holders: sessions
        .map(({ stack, label, since }) => ({ stack, holder: label, since: new Date(since * 1000).toISOString() }))
        .sort((left, right) => left.stack.localeCompare(right.stack) || left.since.localeCompare(right.since))
    };
  } catch (error) {
    return { holders: undefined, reason: (error as Error).message };
  }
};

const formatDuration = (milliseconds: number) => {
  const minutes = Math.max(0, Math.round(milliseconds / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
};

/** The sessions part of `dev network`'s output: one line per stage and holder. */
export const formatStageHolders = (
  result: Awaited<ReturnType<typeof readStageHolders>>,
  boxState: string | undefined,
  now = Date.now()
) => {
  if ('reason' in result) return [`  Dev sessions: unknown (${result.reason})`];
  if (!result.holders.length) {
    return [
      boxState === 'running' || boxState === 'pending'
        ? '  Dev sessions: none'
        : '  Dev sessions: none (a running session keeps the dev box running)'
    ];
  }
  return [
    '  Dev sessions (stage: who runs it, since when):',
    ...result.holders.map(
      ({ stack, holder, since }) =>
        `    ${stack}: ${holder}, since ${formatTimeWithZone(new Date(since), new Date(now))} (${formatDuration(now - Date.parse(since))})`
    )
  ];
};

/**
 * Shows the dev network of the account and region: the box, what it costs now, the stages that use it, and which
 * `stacktape dev` session runs each stage.
 */
export const commandDevNetwork = async () => {
  const { args } = await loadUserCredentials();
  const aws = createDevNetworkAws();
  const region = globalStateManager.region;
  const failed = await readFailedDevNetwork(aws);
  if (failed) {
    const result = {
      region,
      exists: true,
      stackName: failed.stackName,
      failed: { status: failed.status, reason: failed.reason }
    };
    if (isAgentMode(args)) tuiManager.info(JSON.stringify(result, null, 2));
    else {
      tuiManager.printLines([
        `Dev network ${failed.stackName} in ${region} failed to be created and was not deleted again (${failed.status}${failed.reason ? `: ${failed.reason}` : ''}).`,
        ...FAILED_DEV_NETWORK_RECOVERY.map((step, index) => `  ${index + 1}. ${step}`)
      ]);
    }
    return result;
  }
  const network = await readDevNetwork(aws);
  if (!network) {
    const result = { region, exists: false };
    if (isAgentMode(args)) tuiManager.info(JSON.stringify(result, null, 2));
    else
      tuiManager.info(`There is no dev network in ${region}. The first \`stacktape dev\` that needs one creates it.`);
    return result;
  }
  const [box, functions, leases] = await Promise.all([
    aws.describeBox(network.boxInstanceId),
    aws.listFunctionsInSecurityGroup(network.lambdaSecurityGroupId),
    aws.leases.list(getDevNetworkLeaseParameterPrefix(network.stackName))
  ]);
  const sessions = await readStageHolders({
    boxState: box?.state,
    listSessions: () =>
      queryDevBoxRelay({ aws, network, request: (relay) => listRelaySessions(relay), timeoutMs: SESSIONS_TIMEOUT_MS })
  });
  const prefix = `${getDevNetworkLeaseParameterPrefix(network.stackName)}/`;
  const stages = [...new Set(leases.map(({ name }) => name.slice(prefix.length).split('/')[0]))].sort();
  const devFunctions = functions.filter((name) => name !== network.keeperFunctionName).sort();
  const result = {
    region,
    exists: true,
    stackName: network.stackName,
    vpcId: network.vpcId,
    box: {
      instanceId: network.boxInstanceId,
      state: box?.state,
      privateIp: network.boxPrivateIp,
      publicIp: box?.publicIp
    },
    devFunctions,
    stacksWithLeases: stages,
    /** `null` when the running box's relay could not be asked; see `sessionsUnknownReason`. */
    sessions: sessions.holders ?? null,
    ...('reason' in sessions ? { sessionsUnknownReason: sessions.reason } : {})
  };
  if (isAgentMode(args)) {
    tuiManager.info(JSON.stringify(result, null, 2));
    return result;
  }
  tuiManager.printLines([
    `Dev network ${network.stackName} in ${region} (VPC ${network.vpcId})`,
    `  Dev box: ${network.boxInstanceId}, ${describeBoxState(box?.state)}`,
    ...formatStageHolders(sessions, box?.state),
    `  Dev functions in the network: ${devFunctions.length ? devFunctions.join(', ') : 'none'}`,
    `  Stacks with relay ports: ${stages.length ? stages.join(', ') : 'none'}`,
    '',
    'Delete it with `stacktape dev network delete`. The next `stacktape dev` that needs it creates it again.'
  ]);
  return result;
};

/**
 * Reports a long network deletion once a minute, so a deletion of 20 minutes does not look hung. The subnets and the
 * keeper function are deleted in every run; only when they are still being deleted after `lambdaWaitAfterMs` does the
 * report say that CloudFormation waits for Lambda to release their network interfaces, and it says so at once.
 */
export const createDeletionProgressReporter = ({
  report = (message: string) => tuiManager.info(message),
  intervalMs = 60_000,
  lambdaWaitAfterMs = 120_000
}: { report?: (message: string) => void; intervalMs?: number; lambdaWaitAfterMs?: number } = {}) => {
  let lastReportAt = 0;
  let reportedLambdaWait = false;
  return ({ elapsedMs, deleting, waitingForLambdaNetworkInterfaces }: DevNetworkDeletionProgress) => {
    const lambdaWait = waitingForLambdaNetworkInterfaces && elapsedMs >= lambdaWaitAfterMs;
    const lambdaWaitStarted = lambdaWait && !reportedLambdaWait;
    if (!lambdaWaitStarted && elapsedMs - lastReportAt < intervalMs) return;
    reportedLambdaWait ||= lambdaWait;
    lastReportAt = elapsedMs;
    const elapsed = `${Math.floor(elapsedMs / 60_000)} min`;
    report(
      lambdaWait
        ? `Still deleting the dev network (${elapsed}): waiting for AWS to release the network interfaces of deleted Lambda functions, which can take up to about 20 minutes.`
        : `Still deleting the dev network (${elapsed})${deleting.length ? `: ${deleting.join(', ')}` : ''}.`
    );
  };
};

/** Deletes the dev network of the account and region, after its dev stages are deleted. */
export const commandDevNetworkDelete = async () => {
  const { args } = await loadUserCredentials();
  const aws = createDevNetworkAws();
  const confirm = async (stackName: string) => {
    if (args.autoConfirmOperation) return true;
    if (!canAskForConfirmation()) {
      throw confirmationRequiredError({
        message: `Deleting the dev network ${stackName} needs confirmation.`,
        hints: 'Run it in a terminal, or add `--yes`. `--agent` does not confirm it.'
      });
    }
    const proceed = await tuiManager.promptConfirm({
      message: `Delete the dev network ${stackName}, its dev box and its relay ports?`
    });
    if (!proceed) {
      tuiManager.info('Operation canceled.');
      // A cancelled command does not report success (exit code 130).
      throw new UserCancelledError();
    }
    return proceed;
  };
  // A network whose creation failed has no box or relay to ask; it is deleted by its stack name.
  const failed = await readFailedDevNetwork(aws);
  if (failed) {
    if (!(await confirm(failed.stackName))) return { deleted: false };
    tuiManager.info(`Deleting the dev network ${failed.stackName}, whose creation failed (${failed.status}).`);
    const { deletedLeases, recreated } = await deleteFailedDevNetwork({ aws, failed });
    tuiManager.success(
      `Deleted the dev network ${failed.stackName} and ${deletedLeases} relay port lease${deletedLeases === 1 ? '' : 's'}. The next \`stacktape dev\` creates a new one.`
    );
    return { deleted: true, recreated };
  }
  const network = await readDevNetwork(aws);
  if (!network) {
    tuiManager.info(`There is no dev network (${getDevNetworkName()}) in ${globalStateManager.region}.`);
    return { deleted: false };
  }
  // The VPC origin of `--websockets` tunnels is in the network, and CloudFront keeps it while a tunnel uses it.
  const relayTunnels = listNetworkRelayTunnels(await createTunnelStacksAws().list(), network.stackName);
  if (relayTunnels.length) {
    throw new CliError({
      category: 'CLI',
      code: 'DEV_NETWORK_HAS_TUNNELS',
      message: `The dev network carries the \`--websockets\` tunnel${relayTunnels.length === 1 ? '' : 's'} ${relayTunnels.map(({ name }) => name).join(', ')}.`,
      hints: `Delete ${relayTunnels.length === 1 ? 'it' : 'them'} first with \`stacktape tunnel delete --name <name>\`.`
    });
  }
  const relayAws = createRelayTransportAws();
  const hasGateway = await relayAws.network.stacks.get(getDevNetworkGatewayStackName(network.stackName));
  // So does every `stacktape dev --public --websockets` address of a dev stage.
  const vpcOriginId = output(hasGateway, 'VpcOriginId');
  const publicUrls = vpcOriginId
    ? (await awsSdkManager.cloudFront.findDistributionsForVpcOrigin({ vpcOriginId })).map(({ id, comment }) => {
        const endpoint = parseDevRelayDistributionComment(comment);
        return endpoint ? `${endpoint.resourceName} in ${endpoint.stackName}` : `distribution ${id}`;
      })
    : [];
  if (publicUrls.length) {
    throw new CliError({
      category: 'CLI',
      code: 'DEV_NETWORK_HAS_PUBLIC_URLS',
      message: `The dev network carries public URLs with WebSockets of dev stages: ${publicUrls.join(', ')}.`,
      hints: [
        'Delete those dev stages first with `stacktape delete --stage <stage>`.',
        'Or start each once with `stacktape dev --public <names> --websockets false --yes`, which gives the resources new addresses outside the dev network.'
      ]
    });
  }
  if (!(await confirm(network.stackName))) return { deleted: false };
  tuiManager.info(
    `Deleting the dev network ${network.stackName}. This takes about 2 minutes, or up to about 20 minutes when dev functions were deleted shortly before: AWS releases their network interfaces with a delay.${hasGateway ? ' Its tunnel gateway goes first, which takes about 8 more minutes: CloudFront deletes its connection to the dev box.' : ''}`
  );
  let lastGatewayReport = 0;
  const { deletedLeases, recreated } = await deleteDevNetwork({
    aws,
    network,
    force: Boolean(args.force),
    beforeDelete: async () => {
      await deleteTunnelGateway({
        aws: relayAws,
        networkName: network.stackName,
        onWaiting: (elapsedMs) => {
          if (elapsedMs - lastGatewayReport < 60_000) return;
          lastGatewayReport = elapsedMs;
          tuiManager.info(`Still deleting the tunnel gateway (${Math.floor(elapsedMs / 60_000)} min).`);
        }
      });
    },
    onWaiting: createDeletionProgressReporter(),
    findLiveSessions: (target) =>
      queryDevBoxRelay({ aws, network: target, request: (relay) => listRelaySessions(relay) })
  });
  if (recreated) {
    tuiManager.success(
      `Deleted the dev network ${network.stackName}. A \`stacktape dev\` session that started meanwhile created a new one under the same name; its relay port leases were kept.`
    );
    return { deleted: true, recreated };
  }
  tuiManager.success(
    `Deleted the dev network ${network.stackName} and ${deletedLeases} relay port lease${deletedLeases === 1 ? '' : 's'}.`
  );
  return { deleted: true, recreated };
};
