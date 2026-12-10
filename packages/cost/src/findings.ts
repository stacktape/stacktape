/**
 * What a cost rule found in one deployed stage, in a form the CLI prints, a coding agent applies and the Console
 * stores. This module has no dependencies: the Console API, the CLI and their tests all read the same types.
 *
 * A finding never carries a raw AWS response. Describe responses can hold environment values and secrets, so every
 * value in a finding comes from an allowlisted scalar the snapshot adapter copied on purpose.
 */

/**
 * Bump when a stored finding or the agent output changes shape in a way an older reader misreads: a field removed,
 * renamed or given another meaning. An optional field added (`savingUpTo`) keeps the version. Each rule versions its
 * own evidence and maths.
 */
export const FINDING_FORMAT_VERSION = 1;

/** A value as it appears in a Stacktape config (YAML, JSON or the object a TypeScript config returns). */
export type ConfigValue = string | number | boolean | null | ConfigValue[] | { [property: string]: ConfigValue };

/**
 * The state of one config path. `absent` and `present` with `null` differ: an absent option takes its default, while
 * `null` is a value someone wrote.
 */
export type ConfigValueState = { state: 'absent' } | { state: 'present'; value: ConfigValue };

/**
 * One change to the config. A finding's edits are ordered and apply all together or not at all.
 *
 * `path` starts at the config root, for example `['resources', 'api', 'properties', 'resources', 'cpu']`. A number
 * indexes an array (`['resources', 'db', 'properties', 'engine', 'properties', 'instances', 0, 'instanceSize']`). In a
 * TypeScript config the same path names the property of the object the config returns, or of the resource class
 * instance passed in `resources`.
 */
export type ConfigEdit = {
  /** The resource the path points into. Absent for stack-level options such as `nat` or `sleep`. */
  resourceName?: string;
  path: Array<string | number>;
  /**
   * The edit's precondition: it applies only while the current value matches one of these. A rule reads the deployed
   * stack, not the config, so it lists every way the config can express what it saw (for example absent, which means
   * the default, and the default written out).
   */
  expect: ConfigValueState[];
  set: ConfigValueState;
  /**
   * The edit is meant for the finding's stage only. Apply it in a way that leaves other stages as they are: a stage
   * condition in a TypeScript config, or a value chosen per stage. Every rule that measured one stage sets this.
   */
  stageScoped: boolean;
};

/** A typed number or name from the observation. Never a value copied from a describe response's free-form fields. */
export type EvidenceValue = number | string | boolean;

export type Evidence = {
  /** How many days of history the rule read. */
  windowDays: number;
  /** The share of that window with data, from 0 to 1. Rules state their minimum and return nothing below it. */
  coverage: number;
  /** Allowlisted scalars, for example `{ peakCpuPercent: 9, cpuVcpu: 1, memoryMiB: 2048 }`. */
  facts: Record<string, EvidenceValue>;
  /** What was seen, in one or two plain sentences built only from `facts`. */
  summary: string;
};

/**
 * One billed quantity of a stage at its regional list price, for example the vCPU hours of one service. A snapshot
 * describes the stage as these lines; `./scenario` reprices them with findings applied.
 */
export type CostLine = {
  /** Unique within one stage's snapshot, for example `api:fargate-vcpu`. */
  id: string;
  /** The Stacktape resource the line belongs to. Absent for lines of the stage itself, such as its NAT gateways. */
  resourceName?: string;
  /** Plain words, for example `vCPU hours of api`. */
  label: string;
  /** The price product the rate came from, so the output can say which prices it used. */
  productName: string;
  /** The rate's unit, for example `hour`, `GB-month` or `GB`. */
  unit: string;
  quantityPerMonth: number;
  unitPriceUsd: number;
  /** True for what bills with zero traffic (running capacity, storage), false for what depends on use. */
  billsWithZeroTraffic: boolean;
  /**
   * The share of the month the line bills because the stage's own sleep stops it the rest of the time. The quantity
   * already counts only those hours; the deploy estimate, which knows nothing of sleep, prices the whole month.
   */
  sleepShare?: number;
  /** The line of one of Stacktape's own functions or their logs, not of a resource of the config. */
  stacktapeOwn?: true;
};

/**
 * How a finding changes the stage's cost lines. Effects of different findings compose: quantity factors multiply,
 * which is why sleep, a smaller size and Spot together never save more than the line costs.
 */
export type CostEffect =
  | { kind: 'scale-quantity'; lineId: string; factor: number }
  | { kind: 'set-unit-price'; lineId: string; unitPriceUsd: number; productName: string }
  | { kind: 'remove-line'; lineId: string }
  | { kind: 'add-line'; line: CostLine };

/**
 * Who may act on a finding:
 * - `none`: safe on any stage;
 * - `non-production`: offered only on a stage that is positively non-production (an explicit type, the Console's type
 *   or a stage name with non-production words only);
 * - `needs-approval`: a person decides, because availability, data or traffic can change.
 */
export type FindingRisk = 'none' | 'non-production' | 'needs-approval';

type FindingBase = {
  /** Stable and kebab-case, for example `oversized-fargate-service`. */
  ruleId: string;
  /** Bumped when the rule's evidence or maths changes. */
  ruleVersion: number;
  /** See `findingKey`. The Console stores dismissals against it. */
  key: string;
  awsAccountId: string;
  region: string;
  stackName: string;
  /** CloudFormation's `StackId`, the stack's ARN. A recreated stack has a new one, so its findings start fresh. */
  stackId: string;
  projectName: string;
  stage: string;
  /** The `deploymentVersion` stack output the rule saw, or null when the stack has none. */
  deploymentVersion: string | null;
  /** The Stacktape resource name. Absent for findings about the whole stage. */
  resourceName?: string;
  /** The Stacktape resource type, for example `web-service`. */
  resourceType?: string;
  /** The AWS identifier the evidence was read from (service ARN, DB instance identifier, log group name). */
  physicalResourceId?: string;
  /** One plain sentence, no jargon. */
  title: string;
  evidence: Evidence;
  risk: FindingRisk;
  /** For example "Outbound IP addresses change" or "No standby during a zone outage". */
  warnings: string[];
  /**
   * Findings that share a group are alternatives for the same thing. A total counts only the one that saves most.
   */
  alternativeGroup?: string;
  /**
   * The most a finding without a priced saving can save, when a ceiling is known. Absent when none is. Never an
   * estimate and never part of a total.
   */
  savingUpTo?: SavingUpTo;
};

/**
 * A ceiling on what a change could save:
 * - `list-price`: checked arithmetic on list prices, for example the same capacity on arm64. What is not known is
 *   whether the change works, not what it costs;
 * - `aws-stated-maximum`: the most AWS says the change saves, for example Fargate Spot's "up to 70%", when AWS
 *   publishes no price to compute it from.
 */
export type SavingUpTo = { basis: 'list-price'; monthlyUsd: number } | { basis: 'aws-stated-maximum'; percent: number };

/**
 * The ceiling in words, after the saving's place in a row: "up to $1.78 a month" or "up to about 70% less (AWS's
 * stated maximum)". `money` formats dollars as the caller shows its other amounts.
 */
export const savingUpToText = (upTo: SavingUpTo, money: (usd: number) => string) =>
  upTo.basis === 'list-price'
    ? `up to ${money(upTo.monthlyUsd)} a month`
    : `up to about ${upTo.percent}% less (AWS's stated maximum)`;

/** A change Stacktape can describe as a config edit and price from what it observed. */
export type ChangeFinding = FindingBase & {
  kind: 'change';
  /**
   * Monthly saving at list prices with this finding applied alone. Null when it cannot be priced from what was
   * observed. Never add these up: `./scenario` applies findings together and prices the result once.
   */
  monthlySavingUsd: number | null;
  edits: ConfigEdit[];
  /** How the change moves the stage's cost lines. Empty when the saving is null. */
  effects: CostEffect[];
};

/**
 * Something only a person can decide is safe. It never counts towards a total and offers no edit. Its evidence may
 * state the list price of what is deployed now; neither the evidence nor the title states a saving. A ceiling checked
 * on list prices goes in `savingUpTo`.
 */
export type InvestigateFinding = FindingBase & {
  kind: 'investigate';
  monthlySavingUsd: null;
};

export type Finding = ChangeFinding | InvestigateFinding;

/**
 * The identity of a finding. It includes the account, the region and the stack's ID, so two accounts never collide
 * and a recreated stack starts fresh.
 *
 * `targetId` tells apart findings of one rule that a resource name alone does not: a load balancer no Stacktape
 * resource owns, or one of several log groups of a resource. Rules pass the AWS identifier of the target then.
 */
export const findingKey = ({
  ruleId,
  awsAccountId,
  region,
  stackId,
  resourceName,
  targetId
}: {
  ruleId: string;
  awsAccountId: string;
  region: string;
  stackId: string;
  resourceName?: string;
  targetId?: string;
}): string => `${ruleId}:${awsAccountId}:${region}:${stackId}:${resourceName ?? ''}${targetId ? `:${targetId}` : ''}`;

/**
 * The longest text a finding carries, which the Console stores as is. Rules list names in their text, so a stage with
 * many resources would otherwise produce a summary no store accepts.
 */
export const FINDING_TEXT_LIMITS = { title: 300, summary: 500, warning: 300, warnings: 10 } as const;

/** Text cut to `max` characters at the last word boundary, ending with an ellipsis when cut. */
export const boundedText = (text: string, max: number) => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
};
