import type { PricedStage } from '../cost-lines';
import { round } from '../cost-lines';
import {
  findingKey,
  type ConfigValue,
  type ChangeFinding,
  type ConfigEdit,
  type CostEffect,
  type Evidence,
  type Finding,
  type FindingRisk,
  type InvestigateFinding
} from '../findings';
import { savingAloneUsd } from '../scenario';
import type { StageSnapshot } from '../snapshot';

/** What a rule states about itself. The docs page, the report and the agent output list it. */
export type RuleDescription = {
  id: string;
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
 * A config option an edit sets, as a small example that sets it. For a resource option, `example` is the resource's
 * `properties` and `resourceType` its type; otherwise `example` is the config root. The example names a union's
 * `type` where the option depends on it (a database engine), so a schema can check the right branch.
 */
export type ConfigOption = { resourceType?: string; example: { [property: string]: ConfigValue } };

export type RuleContext = {
  snapshot: StageSnapshot;
  priced: PricedStage;
  /** The rule's `minimumDays`, unless a qualification run lowered it to test rules on a fresh stack. */
  minimumDays: number;
  /**
   * Whether the config this scan runs with accepts the option. A change whose option it does not accept (a feature
   * that is not released yet) is shown as an investigation: no figure, no edit, not in a total.
   */
  supportsOption: (option: ConfigOption) => boolean;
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
};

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
  alternativeGroup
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
  title,
  evidence: { ...evidence, coverage: round(evidence.coverage, 2) },
  risk,
  warnings: warnings ?? [],
  ...(alternativeGroup ? { alternativeGroup } : {})
});

/**
 * A change priced from its effects on the stage's cost lines. Returns nothing when the change saves less than
 * `MINIMUM_MONTHLY_SAVING_USD`, so small findings do not crowd the output. Call it only once every limit that matters
 * for the new shape has been checked against what was observed.
 */
export const pricedChange = (
  input: FindingInput & { context: RuleContext; edits: ConfigEdit[]; effects: CostEffect[] }
): ChangeFinding | null => {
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

/** A change whose saving cannot be priced from what was observed. */
export const unpricedChange = (input: FindingInput & { edits: ConfigEdit[] }): ChangeFinding => ({
  ...identity(input),
  kind: 'change',
  monthlySavingUsd: null,
  edits: input.edits,
  effects: []
});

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
  return `its name \`${snapshot.stage}\` does not say, so it counts as production`;
};

export const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/** Days of the window the evidence covers when a resource or its size is younger than the window. */
export const observedDays = (snapshot: StageSnapshot, since: string) =>
  Math.min(snapshot.windowDays, Math.max(0, daysBetween(since, snapshot.takenAt)));

export const usd = (value: number) => `$${value < 10 ? value.toFixed(2) : Math.round(value).toLocaleString('en-US')}`;

export const percent = (value: number) => `${Math.round(value)}%`;

export const resourcePath = (resourceName: string, ...path: Array<string | number>) => [
  'resources',
  resourceName,
  'properties',
  ...path
];
