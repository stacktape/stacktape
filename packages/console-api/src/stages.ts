/**
 * The single production-stage classifier. Incident severity, error-tracking escalation, the
 * delete-production permission gate, deploy gates, and remediation autonomy all branch on "is this
 * stage production?" — they must agree, so every classification goes through here.
 *
 * An explicit `stageType` from stack config always wins. Without it, the type chosen when the stage was created in the
 * Console decides, and the name inference only fills the absence of both.
 */

export type StageType = 'production' | 'non-production';

/** A token that marks a stage name as production-like when it appears alone or as a segment. */
const PRODUCTION_TOKENS = new Set(['prod', 'production', 'prd', 'live']);

/**
 * A token that vetoes the production inference even when a production token is present:
 * `pre-prod`, `prod-test`, and `staging-live` are rehearsal environments, and paging someone for
 * them defeats the point of the classification.
 */
const NON_PRODUCTION_TOKENS = new Set([
  'pre',
  'preprod',
  'nonprod',
  'non',
  'dev',
  'development',
  'test',
  'testing',
  'qa',
  'uat',
  'stage',
  'staging',
  'demo',
  'sandbox',
  'preview',
  'local',
  'pr',
  'feature',
  'feat',
  'e2e',
  'ci'
]);

/**
 * Splits a stage name into comparable segments: `Prod-EU_west` -> ['prod', 'eu', 'west']. A number glued to the end
 * of a segment is dropped, so `prod2` and `live1` read like `prod` and `live`, and `staging2` like `staging`.
 */
const tokenizeStageName = (stageName: string): string[] =>
  stageName
    .trim()
    .toLowerCase()
    .split(/[-_.]/)
    .map((token) => token.replace(/(?<=[a-z])\d+$/, ''))
    .filter(Boolean);

/** What a stage name alone says. */
export type StageNameKind = 'production' | 'non-production' | 'unknown';

/**
 * Name-based inference with its uncertainty kept. A name says `production` or `non-production` only with tokens of
 * one kind; `main`, `acme` and mixed names such as `pre-prod` or `prod-ci` are `unknown`. Paging and permissions treat
 * unknown names as non-production (see `isProductionStageName`); network placement gives them a VPC of their own.
 */
export const inferStageNameKind = (stageName: string): StageNameKind => {
  const tokens = tokenizeStageName(stageName);
  const nonProduction = tokens.some((token) => NON_PRODUCTION_TOKENS.has(token));
  const production = tokens.some((token) => PRODUCTION_TOKENS.has(token));
  if (nonProduction === production) return 'unknown';
  return production ? 'production' : 'non-production';
};

/** Name-based inference alone. Prefer `classifyStage`, which honors an explicit stage type. */
export const isProductionStageName = (stageName: string): boolean => inferStageNameKind(stageName) === 'production';

export type StageClassification = {
  isProduction: boolean;
  /**
   * What decided: the config's `stackConfig.stageType`, the type chosen when the stage was created in the Console,
   * or the name inference.
   */
  source: 'explicit' | 'console' | 'inferred';
};

export const classifyStage = ({
  stageName,
  explicitStageType,
  consoleStageType
}: {
  stageName: string;
  explicitStageType?: StageType | null;
  consoleStageType?: StageType | null;
}): StageClassification => {
  if (explicitStageType) {
    return { isProduction: explicitStageType === 'production', source: 'explicit' };
  }
  if (consoleStageType) {
    return { isProduction: consoleStageType === 'production', source: 'console' };
  }
  return { isProduction: isProductionStageName(stageName), source: 'inferred' };
};

export type StageTypeForAutomaticActions = {
  type: StageType;
  /**
   * What decided: the config's `stackConfig.stageType`, the type chosen in the Console, a stage name with words of one
   * kind only, or a name that says nothing (which counts as production).
   */
  source: 'explicit' | 'console' | 'name' | 'unknown-name';
};

/**
 * The stage type for changes that are allowed only outside production: sleeping a stage, Spot capacity, removing a
 * database standby, stopping work automatically. Unlike `classifyStage`, non-production must be positive. A name that
 * says nothing, such as `main` or `acme`, counts as production. Every deploy-time feature and every read-only scan
 * decides with this one function.
 */
export const stageTypeForAutomaticActions = ({
  stageName,
  explicitStageType,
  consoleStageType
}: {
  stageName: string;
  explicitStageType?: StageType | null;
  consoleStageType?: StageType | null;
}): StageTypeForAutomaticActions => {
  if (explicitStageType) return { type: explicitStageType, source: 'explicit' };
  if (consoleStageType) return { type: consoleStageType, source: 'console' };
  const nameKind = inferStageNameKind(stageName);
  return nameKind === 'unknown' ? { type: 'production', source: 'unknown-name' } : { type: nameKind, source: 'name' };
};

/** A stored stage type, or null for anything this version does not know. */
export const parseStageType = (value: string | null | undefined): StageType | null =>
  value === 'production' || value === 'non-production' ? value : null;
