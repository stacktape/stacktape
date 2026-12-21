import type { StacktapeConfig } from '@stacktape/config';
import type { StageType } from '@stacktape/console-api/stages';
import { stageClassificationForSleep } from '@domain-services/stacktape-features/stage-power-feature';
import type { StackContext } from '@domain-services/stack-context';
import type { ConfigManager } from '..';

/**
 * `sleep` on a stage that counts as production is off for that stage. Most teams deploy every stage from one config,
 * and a YAML config cannot set `sleep` for some stages only, so the production deploy leaves sleep out instead of
 * refusing. A stage that is wrongly taken for production only stays awake.
 *
 * Runs right after the configuration is resolved and before it is validated, like the preview defaults. `sleep` leaves
 * the resolved and the authored configuration, so every later step (validation, the template, the settings record, the
 * price, the stored configuration that `stacktape cost` and the Console price) sees a stage without sleep. A deploy
 * then wakes a stage that slept and removes its sleep, as for any config without it.
 *
 * Returns what it turned off and why, or `undefined` when the config keeps its `sleep`.
 */
export type SleepOffForProduction = Readonly<{
  stage: string;
  /** What made the stage count as production. */
  source: ReturnType<typeof stageClassificationForSleep>['source'];
}>;

export const turnOffSleepOnProduction = ({
  configManager,
  rawConfig,
  stack,
  consoleStageType
}: {
  configManager: ConfigManager;
  rawConfig: StacktapeConfig | null | undefined;
  stack: StackContext;
  consoleStageType: StageType | undefined;
}): SleepOffForProduction | undefined => {
  const stackConfig = configManager.config?.stackConfig;
  // `sleep: false` and no `sleep` leave nothing to turn off.
  if (!stackConfig?.sleep) return undefined;
  const stageType = stageClassificationForSleep({
    stageName: stack.stage,
    explicitStageType: stackConfig.stageType,
    consoleStageType
  });
  if (stageType.type === 'non-production') return undefined;
  delete stackConfig.sleep;
  const authored = rawConfig?.stackConfig as Record<string, unknown> | undefined;
  if (authored && typeof authored === 'object') delete authored.sleep;
  return { stage: stack.stage, source: stageType.source };
};

const BECAUSE: Record<SleepOffForProduction['source'], string> = {
  explicit: '`stackConfig.stageType` says so',
  console: 'the Stacktape Console marks it as production',
  name: 'of its name',
  'unknown-name': 'its name does not say otherwise'
};

/** The deploy's one line about a `sleep` that this production stage leaves out. */
export const describeSleepOffForProduction = ({ stage, source }: SleepOffForProduction) =>
  `Sleep: off for stage \`${stage}\`, which counts as production because ${BECAUSE[source]}. Stacktape never puts production to sleep.${
    // The config's own `stageType: production` decided it; asking for `non-production` would contradict it.
    source === 'explicit' ? '' : " If it isn't, set `stackConfig.stageType: non-production`."
  }`;
