import type { AlarmNotificationEventRuleInput } from '@domain-services/config-manager/resolved-types/alarms';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { ALARM_DELIVERY_MARKER_PREFIX, ALARM_STAGE_SLEEPS_ENV } from 'src/config/constants';
import { STAGE_STATE_S3_KEY } from '../../stage-runtime/contracts';
import { parseStageState, type StageStateRecord } from '../../stage-runtime/stage-state';

/**
 * A sleeping stage fires its own alarms. A stopped database sends no metrics, and its alarms treat missing data as
 * breaching, so they fire minutes after the sleep. The waker answers every request with `503`, so one scanner request
 * puts an error-rate alarm at 100%. Neither is an outage, so neither is sent.
 *
 * The stage is asleep while the sleep feature's phase in the state record is anything but `awake` (`going-to-sleep`,
 * `asleep`, `waking`), unless the sleep or wake failed, ran past its deadline, or has been going to sleep or waking for
 * more than 30 minutes. An alarm that fired while the stage was asleep is remembered, so that its recovery after the
 * wake is not announced either. Anything that cannot be read counts as awake: a notification too many is better than a
 * lost one.
 *
 * Only a stack with sleep sets `ALARM_STAGE_SLEEPS_ENV`. Other stacks make no extra AWS call.
 */

const STAGE_POWER = 'stage-power';

// Reads of the state record need no protocol User-Agent: the deployment bucket gates only writes of the records.
const s3Client = new S3Client({});

type SleepMarker = { asleep: boolean; sourceEventId: string; time: string };

const bucketName = () => awsResourceNames.deploymentBucket(process.env.GLOBALLY_UNIQUE_STACK_HASH!);
const markerKey = (alarmAwsResourceName: string) =>
  `${ALARM_DELIVERY_MARKER_PREFIX}asleep/${encodeURIComponent(alarmAwsResourceName)}`;

const readJson = async (key: string): Promise<unknown> => {
  const response = await s3Client.send(new GetObjectCommand({ Bucket: bucketName(), Key: key }));
  return JSON.parse(await response.Body!.transformToString());
};

/**
 * A sleep or wake that failed, or that runs far longer than it should, leaves its phase behind. The stage may then serve
 * errors, so its alarms are sent: a stuck phase never keeps them quiet.
 */
export const MAX_TRANSITION_MS = 30 * 60 * 1000;

/** Whether the state record says the stage sleeps now, and the phase it is in. Anything unclear counts as awake. */
export const sleepPhaseOf = (record: StageStateRecord, now = Date.now()): string | undefined => {
  const power = record.features[STAGE_POWER];
  if (!power || power.phase === 'awake' || power.failure) return undefined;
  if (power.operation && now >= Date.parse(power.operation.dueBy)) return undefined;
  const since = typeof power.data?.since === 'string' ? Date.parse(power.data.since) : Number.NaN;
  if (power.phase !== 'asleep' && !(now - since <= MAX_TRANSITION_MS)) return undefined;
  return power.phase;
};

/** The phase while the stage sleeps, or `undefined` when it is awake, stuck, or the record cannot be read. */
const readSleepPhase = async (): Promise<string | undefined> => {
  try {
    const response = await s3Client.send(new GetObjectCommand({ Bucket: bucketName(), Key: STAGE_STATE_S3_KEY }));
    return sleepPhaseOf(parseStageState(await response.Body!.transformToString()));
  } catch (error) {
    console.warn(`Could not read whether the stage sleeps (${(error as Error)?.name}); the alarm is sent.`);
    return undefined;
  }
};

const readMarker = async (alarmAwsResourceName: string): Promise<SleepMarker | undefined> => {
  try {
    return (await readJson(markerKey(alarmAwsResourceName))) as SleepMarker;
  } catch {
    // Missing (AccessDenied without s3:ListBucket) or unreadable: the recovery is announced.
    return undefined;
  }
};

const writeMarker = async (alarmAwsResourceName: string, marker: SleepMarker) => {
  try {
    await s3Client.send(
      new PutObjectCommand({
        Bucket: bucketName(),
        Key: markerKey(alarmAwsResourceName),
        Body: JSON.stringify(marker),
        ContentType: 'application/json'
      })
    );
  } catch (error) {
    // Only the recovery's message depends on it: without it, the recovery after the wake is announced.
    console.warn(`Could not record whether the stage slept when the alarm fired (${(error as Error)?.name}).`);
  }
};

/**
 * Whether this alarm event is left unsent because of sleep: a firing while the stage is not awake, or the recovery of a
 * firing that was left unsent for that reason.
 */
export const isQuietBecauseAsleep = async (event: AlarmNotificationEventRuleInput): Promise<boolean> => {
  if (process.env[ALARM_STAGE_SLEEPS_ENV] !== 'true') return false;
  // Only the alarms of the config. Stacktape's own alerts (failed operations, spend protection) are reported by the
  // stage check straight to the Console and never come here; should one ever do, it is sent whatever the stage does.
  if (String(event.alarmConfig?.trigger?.type ?? '').startsWith('stacktape-')) return false;
  if (event.stateValue === 'ALARM') {
    const phase = await readSleepPhase();
    const asleep = phase !== undefined;
    await writeMarker(event.alarmAwsResourceName, { asleep, sourceEventId: event.sourceEventId, time: event.time });
    if (asleep) console.info(`Alarm "${event.alarmAwsResourceName}" fired while the stage is ${phase}: not sent.`);
    return asleep;
  }
  if (event.stateValue === 'OK' && event.previousStateValue === 'ALARM') {
    const quiet = (await readMarker(event.alarmAwsResourceName))?.asleep === true;
    if (quiet) console.info(`Alarm "${event.alarmAwsResourceName}" recovered from a firing during sleep: not sent.`);
    return quiet;
  }
  return false;
};
