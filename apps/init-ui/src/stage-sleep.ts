import { parseStageType, stageTypeForAutomaticActions } from '@stacktape/console-api/stages';
import { parse } from 'yaml';
import { workingYamlOf } from './config-resources';
import type { WizardState } from './session';

/**
 * What the file says about sleep (`stackConfig.sleep`), and whether the stage it deploys to does. A stage that counts
 * as production leaves sleep out, so one file can deploy both.
 */

type FileSleep = {
  /** Minutes without use before the stage sleeps. Absent for a sleep that only follows the clock. */
  idleMinutes?: number;
  stageType: unknown;
};

const DEFAULT_IDLE_MINUTES = 30;

/** The file's sleep, or undefined when it has none. */
export const fileSleepOf = (state: WizardState): FileSleep | undefined => {
  const yaml = workingYamlOf(state) ?? state.composition?.configText?.yaml;
  if (yaml === undefined) return undefined;
  let stackConfig: { sleep?: unknown; stageType?: unknown } | null | undefined;
  try {
    stackConfig = (parse(yaml) as { stackConfig?: typeof stackConfig } | null)?.stackConfig;
  } catch {
    return undefined;
  }
  const sleep = stackConfig?.sleep;
  if (typeof sleep !== 'object' || sleep === null) return undefined;
  const { whenIdle } = sleep as { whenIdle?: boolean | { afterMinutes?: unknown } | null };
  const minutes = typeof whenIdle === 'object' ? whenIdle?.afterMinutes : undefined;
  return {
    stageType: stackConfig?.stageType,
    ...(whenIdle ? { idleMinutes: typeof minutes === 'number' ? minutes : DEFAULT_IDLE_MINUTES } : {})
  };
};

/**
 * Why the deploy leaves the file's sleep out of this stage: `because` ends "counts as production because …", the way
 * the deploy says it (`describeSleepOffForProduction` in the CLI). Undefined for a stage that may sleep.
 */
export const sleepOffReason = (
  sleep: FileSleep,
  stage: string
): { because: string; canBeOverridden: boolean } | undefined => {
  const { type, source } = stageTypeForAutomaticActions({
    stageName: stage,
    explicitStageType: parseStageType(typeof sleep.stageType === 'string' ? sleep.stageType : undefined)
  });
  if (type === 'non-production') return undefined;
  if (source === 'explicit') return { because: 'stackConfig.stageType says so', canBeOverridden: false };
  return {
    because: source === 'name' ? 'of its name' : 'its name does not say otherwise',
    canBeOverridden: true
  };
};
