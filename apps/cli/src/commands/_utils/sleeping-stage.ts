import { setTimeout as delay } from 'node:timers/promises';
import { requireAwsField } from 'src/aws/response';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import {
  findDeployedInternalWorkflows,
  getDeployedSettingsRevision
} from '@domain-services/stacktape-features/reconcile';
import { readStageSettingsRecord, stageStateStore } from '@domain-services/stacktape-features/stage-records';
import { type FeatureState, readStageState } from '@helper-lambdas/stage-runtime/stage-state';
import { type PowerPhase, type StagePowerSettings, STAGE_POWER_FEATURE } from '@helper-lambdas/stagePower/contract';
import { phaseOf, powerDataOf } from '@helper-lambdas/stagePower/decide';
import { beforeOf } from '@helper-lambdas/stagePower/transition';
import { EXPECTED_WAKE_SECONDS } from '@stacktape/cost/sleep-plan';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError } from '@utils/errors';
import { stageBucketName, wakeStageForCommand } from '../stage';
import { canAskForConfirmation } from './agent-mode';

/**
 * Commands that need a running database, bastion or service (`bastion tunnel`, `query sql`, `container exec`, `script
 * run` and others) check first whether the stage's `sleep` has stopped it. Without the check they fail with whatever
 * AWS says about a stopped database or an Auto Scaling group without instances.
 *
 * The check costs nothing on a stage without `sleep`: it reads the deployed stack the command has already loaded. With
 * `sleep`, it reads the stage's state record (the one `stage status` reads) and the settings, two small S3 objects,
 * at the same time. When they cannot be read in time, the command goes on as it would without the check.
 */

/** How long the check may wait for the records before the command goes on without it. Tests shorten it. */
export const sleepCheckLimits = { readMs: 3000 };

export type StoppedKind = 'database' | 'bastion' | 'service' | 'nat';
export type StoppedResource = { resourceName: string; kind: StoppedKind };
export type SleepingPhase = Exclude<PowerPhase, 'awake'>;

/**
 * Which of the resources a command needs the sleep has stopped, or is stopping.
 *
 * The state record's `before` lists what a sleep stopped and a wake has not brought back yet, so it is exact for a stage
 * that is asleep or waking. A sleep in progress has not listed everything yet: then the settings' targets count too. A
 * resource in `sleep.keepAwake` is neither, and never stops the command.
 */
export const findStoppedResources = ({
  state,
  settings,
  needs
}: {
  state: FeatureState | undefined;
  settings: StagePowerSettings | undefined;
  needs: string[];
}): { phase: SleepingPhase; stopped: StoppedResource[] } | undefined => {
  const phase = phaseOf(state);
  const stopped = new Map<string, StoppedKind>();
  const before = beforeOf(state);
  for (const { resourceName } of before.services) stopped.set(resourceName, 'service');
  for (const { resourceName } of [...before.clusters, ...before.instances]) stopped.set(resourceName, 'database');
  for (const { resourceName, use } of before.groups) stopped.set(resourceName, use);
  if (phase === 'going-to-sleep') {
    for (const target of settings?.targets ?? []) {
      stopped.set(
        target.resourceName,
        target.kind === 'group' ? target.use : target.kind === 'service' ? 'service' : 'database'
      );
    }
  }
  const needed = [...new Set(needs)].flatMap((resourceName) => {
    const kind = stopped.get(resourceName);
    return kind ? [{ resourceName, kind }] : [];
  });
  if (!needed.length) return undefined;
  // An awake stage with something not brought back: a wake that failed half way. It is still waking.
  return { phase: phase === 'awake' ? 'waking' : phase, stopped: needed };
};

const KIND_WORDS: Record<StoppedKind, string> = {
  database: 'database',
  bastion: 'bastion',
  service: 'service',
  nat: 'NAT instance'
};

const joinWords = (words: string[]) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

/** How long a wake should take: the stage's last wake, or what one took on AWS. */
export const expectedWakeSeconds = ({
  state,
  settings
}: {
  state: FeatureState | undefined;
  settings: StagePowerSettings | undefined;
}) => {
  const last = powerDataOf(state).lastWakeSeconds;
  if (last) return last;
  const stopsDatabase = (settings?.targets ?? []).some(({ kind }) => kind === 'cluster' || kind === 'instance');
  return stopsDatabase ? EXPECTED_WAKE_SECONDS.database : EXPECTED_WAKE_SECONDS.containers;
};

const aboutMinutes = (seconds: number) => `about ${Math.max(1, Math.round(seconds / 60))} min`;

/** The message for a command that needs what the sleep stopped. `wakeCommand` is the full `stage wake` command line. */
export const describeSleepingStage = ({
  stage,
  phase,
  stopped,
  wakeSeconds,
  wakeCommand
}: {
  stage: string;
  phase: SleepingPhase;
  stopped: StoppedResource[];
  wakeSeconds: number;
  wakeCommand: string;
}) => {
  const what = joinWords(stopped.map(({ kind, resourceName }) => `its ${KIND_WORDS[kind]} \`${resourceName}\``));
  const plural = stopped.length > 1;
  const message = {
    asleep: `Stage \`${stage}\` is asleep, so ${what} ${plural ? 'are' : 'is'} stopped.`,
    'going-to-sleep': `Stage \`${stage}\` is going to sleep, so ${what} ${plural ? 'are' : 'is'} stopping.`,
    waking: `Stage \`${stage}\` is waking up, and ${what} ${plural ? 'are' : 'is'} not running yet.`
  }[phase];
  const hint =
    phase === 'waking'
      ? `Wait until it is awake (${aboutMinutes(wakeSeconds)} in all), then run this command again. \`${wakeCommand}\` waits for it.`
      : `Wake it with \`${wakeCommand}\` (${aboutMinutes(wakeSeconds)}), then run this command again.`;
  return { message, hint };
};

/** `stacktape stage wake` with the options that pick the same stack and AWS account as the command that was run. */
export const wakeCommandFor = ({
  stage,
  region,
  projectName,
  profile
}: {
  stage: string;
  region: string;
  projectName?: string;
  profile?: string;
}) =>
  [
    `stacktape stage wake --stage ${stage} --region ${region}`,
    projectName && `--projectName ${projectName}`,
    profile && `--profile ${profile}`
  ]
    .filter(Boolean)
    .join(' ');

/** The bastion a command uses: the one it names, or the stack's first bastion, the way the command picks it. */
export const bastionOfCommand = (bastionResource?: string): string | undefined =>
  bastionResource ||
  Object.entries(deployedStackOverviewManager.stackInfoMap?.resources ?? {}).find(
    ([, { resourceType }]) => resourceType === 'bastion'
  )?.[0];

const readWithinLimit = <Value>(read: Promise<Value>): Promise<Value> => {
  // A read that fails after the limit has passed is of no interest any more.
  read.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`no answer within ${sleepCheckLimits.readMs} ms`)),
      sleepCheckLimits.readMs
    );
  });
  return Promise.race([read, limit]).finally(() => clearTimeout(timer));
};

const readPower = async () => {
  const stackInfoMap = deployedStackOverviewManager.stackInfoMap;
  const usesSleep = findDeployedInternalWorkflows(stackInfoMap).some(({ feature }) => feature === STAGE_POWER_FEATURE);
  if (!usesSleep) return undefined;
  const bucketName = stageBucketName();
  const revision = getDeployedSettingsRevision(stackInfoMap);
  try {
    const [stored, settings] = await readWithinLimit(
      Promise.all([
        readStageState(stageStateStore(bucketName)),
        revision ? readStageSettingsRecord({ bucketName, revision }) : undefined
      ])
    );
    return {
      state: stored?.record.features[STAGE_POWER_FEATURE],
      settings: settings?.features[STAGE_POWER_FEATURE] as StagePowerSettings | undefined
    };
  } catch (error) {
    // The command works as it did before the check: whatever stops it, AWS says so.
    tuiManager.debug(`Could not read whether the stage sleeps: ${(error as Error)?.message ?? error}`);
    return undefined;
  }
};

/**
 * Stops a command that needs a resource the stage's sleep has stopped, and says how to wake the stage. In a terminal
 * it offers to wake the stage, waits, reloads the deployed stack and lets the command go on.
 *
 * `needs`: the names of the resources the command connects to, its bastion included.
 */
export const assertStageAwakeFor = async ({ needs }: { needs: (string | undefined)[] }) => {
  const names = needs.filter((name): name is string => Boolean(name));
  if (!names.length) return;
  const power = await readPower();
  if (!power) return;
  const found = findStoppedResources({ ...power, needs: names });
  if (!found) return;

  const { stage, stackName } = globalStateManager.targetStack;
  const region = globalStateManager.region;
  const wakeSeconds = expectedWakeSeconds(power);
  const { message, hint } = describeSleepingStage({
    stage,
    ...found,
    wakeSeconds,
    wakeCommand: wakeCommandFor({
      stage,
      region,
      projectName: globalStateManager.args.projectName,
      profile: globalStateManager.args.profile
    })
  });
  const error = new CliError({ category: 'STACK', code: 'STAGE_ASLEEP', message, hints: hint });
  if (!canAskForConfirmation()) throw error;

  tuiManager.warn(message);
  const wake = await tuiManager.promptConfirm({
    message: `Wake stage ${stage} now and wait for it (${aboutMinutes(wakeSeconds)})?`
  });
  // The error carries the command that wakes the stage later.
  if (!wake) throw error;
  const { tookSeconds } = await wakeStageForCommand({ stage, region });
  // The command resolves the bastion's instance and the services' tasks from the stack it loaded before the wake.
  await stackManager.refetchStackDetails(stackName);
  await deployedStackOverviewManager.refreshStackInfoMap({
    stackDetails: stackManager.deployedStackDetails,
    stackResources: stackManager.existingStackResources
  });
  const took = tookSeconds < 60 ? `${tookSeconds} s` : `${Math.floor(tookSeconds / 60)} min ${tookSeconds % 60} s`;
  tuiManager.info(`Stage ${stage} is awake${tookSeconds ? ` (${took})` : ''}.`);
  // The wake ends when the bastion's instance is in service. Its SSM agent connects a little later, and a session or a
  // tunnel started before that fails.
  for (const { resourceName } of found.stopped.filter(({ kind }) => kind === 'bastion')) {
    const bastionInstanceId = requireAwsField(
      deployedStackOverviewManager.resolveBastionInstanceInfo(resourceName).bastionInstanceId,
      'InstanceId'
    );
    await waitForBastionAgent({
      resourceName,
      instanceId: bastionInstanceId,
      // The user's role may not allow `ssm:DescribeInstanceInformation`: the command then goes on as it did before.
      isOnline: () =>
        awsSdkManager.systemsManager.isInstanceOnline({ instanceId: bastionInstanceId }).catch((readError) => {
          tuiManager.debug(
            `Could not read the SSM status of ${bastionInstanceId}: ${(readError as Error)?.message ?? readError}`
          );
          return true;
        }),
      info: (line) => tuiManager.info(line)
    });
  }
  tuiManager.info('Going on with the command.');
};

/** How long to wait for a woken bastion's SSM agent, and how often to ask. Tests shorten them. */
export const bastionAgentWait = { limitMs: 2 * 60_000, pollMs: 5000 };

/** Waits until the bastion's SSM agent is connected, or fails after `bastionAgentWait.limitMs`. */
export const waitForBastionAgent = async ({
  resourceName,
  instanceId,
  isOnline,
  info,
  now = Date.now
}: {
  resourceName: string;
  instanceId: string;
  isOnline: () => Promise<boolean>;
  info: (line: string) => void;
  now?: () => number;
}) => {
  const startedAt = now();
  if (await isOnline()) return;
  info(`Waiting for the SSM agent of bastion ${resourceName} to connect. This usually takes under a minute.`);
  while (now() - startedAt < bastionAgentWait.limitMs) {
    await delay(bastionAgentWait.pollMs);
    if (await isOnline()) return;
  }
  throw new CliError({
    category: 'AWS',
    code: 'BASTION_AGENT_NOT_ONLINE',
    message: `The stage is awake, but the SSM agent of bastion \`${resourceName}\` (instance ${instanceId}) did not connect within ${Math.round(bastionAgentWait.limitMs / 60_000)} minutes, so a session to it cannot start yet.`,
    hints: [
      'Run this command again in a minute or two.',
      `If it keeps failing, check the instance in the AWS console: Systems Manager > Fleet Manager should list ${instanceId} as online.`
    ]
  });
};
