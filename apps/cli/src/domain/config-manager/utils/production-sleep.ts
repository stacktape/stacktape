import type { StacktapeConfig } from '@stacktape/config';
import type { StageType } from '@stacktape/console-api/stages';
import { productionReason, stageClassificationForSleep } from '@domain-services/stacktape-features/stage-power-feature';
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
  /** Why the stage counts as production (`productionReason`). */
  why: string;
  /** The config's own `stageType: production` decided it; asking for `non-production` would contradict it. */
  stageTypeInConfig: boolean;
}>;

export const turnOffSleepOnProduction = ({
  configManager,
  rawConfig,
  stack,
  consoleStageType
}: {
  configManager: ConfigManager;
  rawConfig: StacktapeConfig | undefined;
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
  return {
    stage: stack.stage,
    why: productionReason(stack.stage, stageType.source),
    stageTypeInConfig: stageType.source === 'explicit'
  };
};

/** The deploy's one line about a `sleep` that this production stage leaves out. */
export const describeSleepOffForProduction = ({ stage, why, stageTypeInConfig }: SleepOffForProduction) =>
  `Sleep: off for stage \`${stage}\`, because it counts as production: ${why}. Stacktape never puts production to sleep.${
    stageTypeInConfig ? '' : ' If this stage is not production, set `stackConfig.stageType: non-production`.'
  }`;
