import type { PricedStage } from '../cost-lines';
import { round } from '../cost-lines';
import {
  findingKey,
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

/** What a rule states about itself. The docs page and the agent output list it. */
export type RuleDescription = {
  id: string;
  version: number;
  kind: 'change' | 'investigate';
  /** What the rule reads, for example "hourly maximum CPU and memory of the service (AWS/ECS)". */
  reads: string;
  /** Days of data the rule needs before it says anything. */
  minimumDays: number;
  /** The share of those days with data, from 0 to 1. */
  minimumCoverage: number;
  /** When the rule stays silent, in plain words. */
  exclusions: string[];
};

export type RuleContext = {
  snapshot: StageSnapshot;
  priced: PricedStage;
  /** The rule's `minimumDays`, unless a qualification run lowered it to test rules on a fresh stack. */
  minimumDays: number;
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
    ...(resourceName ? { resourceName } : {})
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
 * `MINIMUM_MONTHLY_SAVING_USD`, so small findings do not crowd the output.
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

export const investigation = (input: FindingInput & { edits?: ConfigEdit[] }): InvestigateFinding => ({
  ...identity(input),
  kind: 'investigate',
  monthlySavingUsd: null,
  ...(input.edits ? { edits: input.edits } : {})
});

export const isNonProduction = (snapshot: StageSnapshot) => snapshot.stageType.type === 'non-production';

/** Plain words for where the stage type came from, for evidence summaries. */
export const stageTypeReason = (snapshot: StageSnapshot) => {
  const { type, source } = snapshot.stageType;
  const kind = type === 'production' ? 'production' : 'non-production';
  if (source === 'explicit') return `\`stackConfig.stageType\` marks it ${kind}`;
  if (source === 'console') return `the Stacktape Console marks it ${kind}`;
  if (source === 'name') return `its name \`${snapshot.stage}\` says ${kind}`;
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
