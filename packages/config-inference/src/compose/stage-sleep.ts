/**
 * "Sleep when unused": the wizard's choice to let a stage that nobody uses stop what bills by the hour
 * (`stackConfig.sleep`). A stage that counts as production ignores it, so the file needs no stage type.
 */

/** The choice's id, among `composeConfig`'s `decisions` and the page's. */
export const STAGE_SLEEP_DECISION = 'stage-sleep';

export type StageSleepChoice = 'off' | 'on';
export const STAGE_SLEEP_OPTIONS: readonly StageSleepChoice[] = ['off', 'on'];

/** `stackConfig.sleep` of a stage that sleeps when nobody uses it. */
export const SLEEP_WHEN_UNUSED = { whenIdle: true } as const;

/**
 * What a configuration answers to the choice. Undefined for any other `sleep` (awake hours, another idle time): that
 * one is the user's own, and Off and On would both misread it.
 */
export const stageSleepChoiceIn = (config: unknown): StageSleepChoice | undefined => {
  const { sleep } = ((config as { stackConfig?: { sleep?: unknown } | null } | null)?.stackConfig ?? {}) as {
    sleep?: unknown;
  };
  if (sleep === undefined || sleep === null || sleep === false) return 'off';
  if (typeof sleep !== 'object' || (sleep as { whenIdle?: unknown }).whenIdle !== true) return undefined;
  return Object.keys(sleep).length === 1 ? 'on' : undefined;
};

/**
 * Whether a site outside the containers answers visitors. It loads while the stage sleeps, so a visitor meets its API
 * calls failing instead of the page a sleeping stage shows.
 */
export const hasSeparateSite = (resources: unknown): boolean =>
  Object.values((resources ?? {}) as Record<string, { type?: unknown } | null>).some((resource) => {
    const type = resource?.type;
    return typeof type === 'string' && (type === 'hosting-bucket' || type.endsWith('-web'));
  });
