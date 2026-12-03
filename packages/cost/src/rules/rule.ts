import type { PricedStage } from '../cost-lines';
import { round } from '../cost-lines';
import {
  boundedText,
  FINDING_TEXT_LIMITS,
  findingKey,
  type ConfigValue,
  type ChangeFinding,
  type ConfigEdit,
  type CostEffect,
  type Evidence,
  type Finding,
  type FindingRisk,
  type InvestigateFinding,
  type SavingUpTo
} from '../findings';
import { savingAloneUsd } from '../scenario';
import type { StageSnapshot } from '../snapshot';

/** What a rule states about itself. The docs page, the report and the agent output list it. */
export type RuleDescription = {
  id: string;
  /** What the rule looks for, in a few words, for example "oversized database". */
  label: string;
  version: number;
  kind: 'change' | 'investigate';
  /** What the rule reads, for example "hourly maximum CPU of the service (AWS/ECS)". */
  reads: string;
  /** Days of data the rule needs before it says anything. */
  minimumDays: number;
  /** The share of those days with data, from 0 to 1. */
  minimumCoverage: number;
  /** When it carries a dollar figure and an edit, in plain words. Empty when it never does. */
  prices: string;
  /** When it says only "worth a look", without a figure or an edit. */
  investigates: string;
  /** When the rule stays silent, in plain words. */
  exclusions: string[];
};

/**
 * One edit as the installed config schema sees it: `value` at `path` (from the config root) in a config that holds
 * only what the schema needs to choose the right branch: the resource's `type` for a path under `resources`, and
 * `alongside` values such as a database engine's `type`.
 */
export type ConfigEditProbe = {
  resourceType?: string;
  path: Array<string | number>;
  value: ConfigValue;
  alongside?: Array<{ path: Array<string | number>; value: ConfigValue }>;
};

export type RuleContext = {
  snapshot: StageSnapshot;
  priced: PricedStage;
  /** The rule's `minimumDays`, unless a qualification run lowered it to test rules on a fresh stack. */
  minimumDays: number;
  /**
   * Whether the config this scan runs with accepts the edit with its value. A change with an edit it does not accept
   * (a feature or a value not released yet) is not offered: no figure, no edit, not in a total.
   */
  supportsEdit: (probe: ConfigEditProbe) => boolean;
  /**
   * The rule stays silent on the stage, or on `resourceName`, because it has `observedDays` of history, fewer than the
   * rule's `minimumDays`.
   */
  tooLittleHistory?: (observedDays: number, resourceName?: string) => void;
};

export type CostRule = RuleDescription & { run: (context: RuleContext) => Finding[] };

/** A finding below this monthly saving is noise next to the rest of the output. */
export const MINIMUM_MONTHLY_SAVING_USD = 1;

type FindingInput = {
  rule: RuleDescription;
  snapshot: StageSnapshot;
  resourceName?: string;
  resourceType?: string;
  physicalResourceId?: string;
  /** For rules with several targets per resource, or targets no resource owns: keeps their keys apart. */
  targetId?: string;
  title: string;
  evidence: Evidence;
  risk: FindingRisk;
  warnings?: string[];
  alternativeGroup?: string;
  /** For a finding without a priced saving: the most it can save, when a ceiling is known. */
  savingUpTo?: SavingUpTo;
};

type ChangeInput = FindingInput & {
  context: RuleContext;
  edits: ConfigEdit[];
  /** Values the schema needs next to the edits to choose the right branch, for example a database engine's type. */
  schemaContext?: ConfigEditProbe['alongside'];
};

/** Every edit sets a value the installed config schema accepts at its path. */
export const editsSupported = ({ context, edits, resourceType, schemaContext }: ChangeInput) =>
  edits.every(
    (edit) =>
      edit.set.state === 'absent' ||
      context.supportsEdit({
        ...(resourceType ? { resourceType } : {}),
        path: edit.path,
        value: edit.set.value,
        ...(schemaContext ? { alongside: schemaContext } : {})
      })
  );

const identity = ({
  rule,
  snapshot,
  resourceName,
  resourceType,
  physicalResourceId,
  targetId,
  title,
  evidence,
  risk,
  warnings,
  alternativeGroup,
  savingUpTo
}: FindingInput) => ({
  ruleId: rule.id,
  ruleVersion: rule.version,
  key: findingKey({
    ruleId: rule.id,
    awsAccountId: snapshot.awsAccountId,
    region: snapshot.region,
    stackId: snapshot.stackId,
    ...(resourceName ? { resourceName } : {}),
    ...(targetId ? { targetId } : {})
  }),
  awsAccountId: snapshot.awsAccountId,
  region: snapshot.region,
  stackName: snapshot.stackName,
  stackId: snapshot.stackId,
  projectName: snapshot.projectName,
  stage: snapshot.stage,
  deploymentVersion: snapshot.deploymentVersion,
  ...(resourceName ? { resourceName } : {}),
  ...(resourceType ? { resourceType } : {}),
  ...(physicalResourceId ? { physicalResourceId } : {}),
  title: boundedText(title, FINDING_TEXT_LIMITS.title),
  evidence: {
    ...evidence,
    coverage: round(evidence.coverage, 2),
    summary: boundedText(evidence.summary, FINDING_TEXT_LIMITS.summary)
  },
  risk,
  warnings: (warnings ?? [])
    .slice(0, FINDING_TEXT_LIMITS.warnings)
    .map((warning) => boundedText(warning, FINDING_TEXT_LIMITS.warning)),
  ...(alternativeGroup ? { alternativeGroup } : {}),
  ...(savingUpTo ? { savingUpTo } : {})
});

/**
 * A change priced from its effects on the stage's cost lines. Returns nothing when the change saves less than
 * `MINIMUM_MONTHLY_SAVING_USD`, so small findings do not crowd the output. Call it only once every limit that matters
 * for the new shape has been checked against what was observed.
 */
export const pricedChange = (input: ChangeInput & { effects: CostEffect[] }): ChangeFinding | null => {
  if (!editsSupported(input)) return null;
  const saving = savingAloneUsd(input.context.priced.lines, { effects: input.effects });
  if (saving < MINIMUM_MONTHLY_SAVING_USD) return null;
  return {
    ...identity(input),
    kind: 'change',
    monthlySavingUsd: round(saving, 2),
    edits: input.edits,
    effects: input.effects
  };
};

/** A change whose saving cannot be priced from what was observed. Null when the schema rejects one of its edits. */
export const unpricedChange = (input: ChangeInput): ChangeFinding | null =>
  editsSupported(input)
    ? { ...identity(input), kind: 'change', monthlySavingUsd: null, edits: input.edits, effects: [] }
    : null;

/** Something only a person can judge: no figure, no edit, never in a total. */
export const investigation = (input: FindingInput): InvestigateFinding => ({
  ...identity(input),
  kind: 'investigate',
  monthlySavingUsd: null
});

/** The stage is positively non-production; an unreadable source that could have overridden the name counts as no. */
export const isNonProduction = (snapshot: StageSnapshot) => snapshot.stageType.type === 'non-production';

/** Plain words for where the stage type came from, for evidence summaries. */
export const stageTypeReason = (snapshot: StageSnapshot) => {
  const { type, source, detail } = snapshot.stageType;
  const kind = type === 'production' ? 'production' : 'non-production';
  if (source === 'explicit') return `\`stackConfig.stageType\` marks it ${kind}`;
  if (source === 'console') return `the Stacktape Console marks it ${kind}`;
  if (source === 'name') return `its name \`${snapshot.stage}\` says ${kind}`;
  if (source === 'unreadable') return `${detail ?? 'its stage type could not be read'}, so it counts as production`;
  if (source === 'marked') return `Stacktape records it as production since a deploy or rollback said so`;
  return `its name \`${snapshot.stage}\` does not say, so it counts as production`;
};

/**
 * The sentence a change allowed only outside production gives about the stage type. A stage name with only
 * non-production words is enough by design, so such a finding says so and how to correct it.
 */
export const nonProductionNote = (snapshot: StageSnapshot) =>
  snapshot.stageType.source === 'name'
    ? 'This stage is treated as non-production because of its name; set `stageType` if that is wrong.'
    : `The stage is non-production: ${stageTypeReason(snapshot)}.`;

export const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/** Days of the window the evidence covers when a resource or its size is younger than the window. */
export const observedDays = (snapshot: StageSnapshot, since: string) =>
  Math.min(snapshot.windowDays, Math.max(0, daysBetween(since, snapshot.takenAt)));

export const usd = (value: number) => `$${value < 10 ? value.toFixed(2) : Math.round(value).toLocaleString('en-US')}`;

/** The first few names of a list and how many more there are, so a finding's text stays short on a large stage. */
export const fewOf = (items: string[], separator = ', ', shown = 3) =>
  items.length <= shown
    ? items.join(separator)
    : `${items.slice(0, shown).join(separator)}${separator}and ${items.length - shown} more`;

export const percent = (value: number) => `${Math.round(value)}%`;

export const resourcePath = (resourceName: string, ...path: Array<string | number>) => [
  'resources',
  resourceName,
  'properties',
  ...path
];
