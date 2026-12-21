import {
  FINDING_FORMAT_VERSION,
  savingUpToText,
  type ConfigEdit,
  type ConfigValueState,
  type Finding
} from '@stacktape/cost/findings';
import type { HistorySkip } from '@stacktape/cost/rules-contract';
import { stageConditionLine } from '@stacktape/cost/stage-condition';
import type { CostStageEstimate } from '@stacktape/cost/stage-scan';
import type { StageSnapshot } from '@stacktape/cost/snapshot';
import { formatAsleepHours, type PriceSummary } from '@stacktape/pricing/summary';
import { formatDeployPrice } from '../price-estimate/format';
import type { DeployPriceV1 } from '../price-estimate/deploy-price';
import { feeWhatIf, toCents, type FeeEstimateFromPlan, type FeeWhatIf, type PlanFeeOutcome } from './fee';
import { plural } from '@utils/formatting';

export const COST_AGENT_SCHEMA_VERSION = 'stacktape.cost.v1' as const;

/** What every amount leaves out. Printed with the totals and returned to agents. */
export const COST_LIMITS = [
  'Amounts are AWS list prices for the scanned stacks in this region, from what is deployed and the use seen in the last 14 days.',
  'They do not include credits, savings plans, reserved capacity, other regions or other accounts.',
  'Findings are not added up: the total applies the priced changes together and prices the stage once.'
];

/**
 * The meaning of every money field in the agent result, by path (`[]` is any array item, `*` any key). A path not
 * listed here is covered by the nearest listed parent.
 */
export const COST_MONEY_FIELDS: Record<string, string> = {
  'metricReads.estimatedCostUsd':
    'What reading the metrics of this scan costs at the CloudWatch list price, $0.01 per 1,000 metrics.',
  'stages[].estimate.summary':
    "The stage's monthly estimate from its deployed config, as `stacktape deploy` and `diff` show it: fixed cost, per-use rates, third-party charges, what is not priced. Amounts in it are rounded to cents per resource.",
  'stages[].estimate.observedUsage[].monthlyUsd':
    'What the deployed config cannot price, from the last 14 days: NAT data, function time and requests, incoming and stored logs, projected over a 30-day month at list price.',
  'stages[].estimate.knownMonthlyUsd':
    'Fixed cost plus the use the scan measured, per 30-day month, unrounded. A lower bound when `lowerBound` is true (`notMeasured` lists what it leaves out). Null when a charge that bills whatever the traffic has no price, a price is missing or what is deployed differs from its config (`unknownBecause`): the cost is then unknown, not lower. For a stage that sleeps, `assumes` says how its sleep is counted.',
  'stages[].savingUsd':
    "The stage's priced changes applied together and priced once, per month, on the same basis as `knownMonthlyUsd`. Null when no change is priced.",
  'stages[].assumes':
    "Not an amount: how `knownMonthlyUsd` and `savingUsd` count the stage's sleep. `sleep` is `none` (no sleep), `schedule` (asleep the hours its schedule gives), `from-schedule` (awakeHours with whenIdle: the lowest the bill can be, since time awake outside the awake hours adds to it) or `if-always-awake` (whenIdle only or sleep by hand: the cost of a stage that never sleeps; sleep lowers compute hours). `text` says the same in words, null for `none`.",
  'stages[].findings[].monthlySavingUsd':
    'One change applied alone, per month at list price, never more than what it changes costs now. Never add these up. Null when it cannot be priced on the same basis as the cost now; always null for an investigation.',
  'stages[].findings[].savingUpTo.monthlyUsd':
    'For a finding without an estimate (`savingUpTo.basis: "list-price"`): the most it can save, per month, from the difference in list prices, for example the same capacity on arm64. Whether the change works is not known. Never an estimate and never in a total.',
  'stages[].findings[].savingUpTo.percent':
    'For a finding without an estimate (`savingUpTo.basis: "aws-stated-maximum"`): the most AWS says the change saves, as a percentage of what it changes costs now, for example Fargate Spot. AWS publishes no price to compute an amount from. Never in a total.',
  'stages[].findings[].effects[].unitPriceUsd': 'The list price per unit a priced change moves a cost line to.',
  'stages[].findings[].effects[].line':
    'A cost line a priced change adds (`unitPriceUsd` per `unit`, `quantityPerMonth` units a month).',
  'stages[].findings[].evidence.facts.*':
    'Facts with `Usd` in their name are list prices of what is deployed now, per month; they are never savings and never add up to a total.',
  'totals.nowUsd':
    'Sum of the stages’ `knownMonthlyUsd`, rounded once, each counting sleep as its `assumes` says (`totals.assumes`). `totals.kind` says whether it is exact or the lowest the bill can be. Null only when a stage is unknown (`unknownBecause`).',
  'totals.kind':
    'Not an amount: `exact`; `from` when `nowUsd` is the lowest the bill can be, because `notMeasured` lists per-use charges it does not count or a sleeping stage is counted at its schedule’s minimum; `unknown` when `nowUsd` is null.',
  'totals.notMeasured':
    'Not an amount: per-use charges no stage total counts, as `stack: charge (resources)`. When any is listed, `kind` is `from`.',
  'totals.sleep':
    'Not an amount: `none` when no stage sleeps, `all` when every stage with an estimate does, `some` when the totals mix stages that sleep with stages that do not.',
  'totals.afterUsd': '`nowUsd` minus `savingUsd`. Null when `nowUsd` is.',
  'totals.savingUsd': 'Sum of the stages’ `savingUsd`: priced changes only.',
  fee: 'A what-if (`kind: "what-if"`) on `totals.nowUsd` and `totals.afterUsd`; with the scanned AWS account connected to your organization, an estimate on your plan (`kind: "plan-estimate"`), never a charge; or withheld (`kind: "withheld"`) when there is no total or it leaves out charges in `totals.notMeasured`. See `fee.label`, and `fee.note` for why your plan was not used.',
  'fee.awsBeforeUsd': 'What-if: `totals.nowUsd`, the AWS amount the fee is computed on now.',
  'fee.awsAfterUsd': 'What-if: `totals.afterUsd`, the AWS amount the fee is computed on after the changes.',
  'fee.feeBeforeUsd':
    'What-if: the published fee on `awsBeforeUsd`, nothing on Free up to `freePlanLimitUsd`, the Flexible rate above it.',
  'fee.feeAfterUsd': 'What-if: the published fee on `awsAfterUsd`.',
  'fee.reportedSpendUsd':
    'Plan estimate: the organization’s managed AWS spend reported for `fee.month`, as it stands now.',
  'fee.reportedSpendAfterUsd': 'Plan estimate: `reportedSpendUsd` lowered by `totals.savingUsd`.',
  'fee.estimatedFeeUsd':
    'Plan estimate: the fee billing’s rules give on `reportedSpendUsd`. An estimate, not what was or will be charged.',
  'fee.estimatedFeeAfterUsd': 'Plan estimate: the fee billing’s rules give on `reportedSpendAfterUsd`.',
  'fee.feeRise': 'Not an amount: why the fee rises although AWS costs less, when it does.',
  'fee.estimatedNetSavingUsd':
    'Plan estimate: AWS plus fee before, minus AWS plus fee after, per month. Negative means the organization would pay more.',
  'fee.freePlanLimitUsd': 'The monthly AWS amount up to which the Free plan has no fee.',
  'fee.netSavingIfPayingUsd':
    'For someone already paying: AWS plus fee now, minus AWS plus fee after. Negative means more.',
  'fee.netSavingIfStartingUsd':
    'For someone not paying yet: AWS now, minus AWS plus the whole new fee after. Negative means more.'
};

export type CostStageResult = {
  stackName: string;
  projectName: string;
  stage: string;
  stageType: { type: 'production' | 'non-production'; source: string; decidedBy: string };
  estimate: CostStageEstimate<PriceSummary>;
  savingUsd: number | null;
  /** Keys of the findings `savingUsd` includes. */
  applied: string[];
  findings: Finding[];
  /** What could not be read, in plain words. Rules that needed it said nothing or only investigate. */
  unreadable: string[];
  /** Rules that said nothing for lack of history: one entry per rule and resource (none for the stage itself). */
  notCheckedYet: HistorySkip[];
};

/** How a stage's monthly amounts count its sleep: see `stages[].assumes` in `COST_MONEY_FIELDS`. */
export type SleepBasis = 'none' | 'schedule' | 'from-schedule' | 'if-always-awake';

export type CostAssumption = { sleep: SleepBasis; text: string | null };

/** A stage as the agent result returns it: the scan's result and what its amounts assume. */
export type CostStageReportV1 = CostStageResult & { assumes: CostAssumption };

export type CostFee = FeeWhatIf | FeeEstimateFromPlan | { kind: 'withheld'; reason: string };

export type CostAgentResultV1 = {
  schemaVersion: typeof COST_AGENT_SCHEMA_VERSION;
  /** Version of each finding's shape (`@stacktape/cost/findings`). */
  findingFormatVersion: number;
  region: string;
  takenAt: string;
  /** The price snapshot every amount comes from, as `stacktape deploy` shows it. */
  prices: NonNullable<DeployPriceV1['prices']>;
  metricReads: { metrics: number; estimatedCostUsd: number };
  stages: CostStageReportV1[];
  totals: {
    /** `exact`, `from` (the lowest the bill can be) or `unknown` (`nowUsd` is null). */
    kind: 'exact' | 'from' | 'unknown';
    nowUsd: number | null;
    afterUsd: number | null;
    savingUsd: number;
    unknownBecause: string[];
    /** Per-use charges no stage total counts, by stage. The total then reads "from". */
    notMeasured: string[];
    /** Whether the stages in the totals sleep: none, all, or some of them. */
    sleep: 'none' | 'some' | 'all';
    /** How each stage that sleeps is counted, by stage. */
    assumes: string[];
  };
  fee: CostFee;
  /** The meaning of every money field above. */
  moneyFields: Record<string, string>;
  limits: string[];
};

/** Plain words for what decided the stage type, as a phrase that follows the type. */
const STAGE_TYPE_DECIDED_BY: Record<
  StageSnapshot['stageType']['source'],
  (snapshot: Pick<StageSnapshot, 'stage' | 'stageType'>) => string
> = {
  explicit: () => 'set by `stackConfig.stageType` in the deployed config',
  console: () => 'set in the Stacktape Console',
  name: ({ stage }) => `from the stage name \`${stage}\``,
  unreadable: ({ stageType }) =>
    `${stageType.detail ?? 'its stage type could not be read'}, so it counts as production`,
  marked: () =>
    'recorded by the stage itself: a deploy or rollback said production, and only a deploy that says otherwise ends that',
  'unknown-name': ({ stage }) => `the stage name \`${stage}\` says nothing either way, so it counts as production`
};

export const stageTypeDecidedBy = (snapshot: Pick<StageSnapshot, 'stage' | 'stageType'>) =>
  STAGE_TYPE_DECIDED_BY[snapshot.stageType.source](snapshot);

// ---------------------------------------------------------------------------------------------------------------
// What the amounts assume about sleep

type Sleep = NonNullable<PriceSummary['sleep']>;

const sleepOf = (estimate: CostStageResult['estimate']): Sleep | undefined =>
  estimate.basis === 'deployed-config' ? estimate.summary.sleep : undefined;

const basisOf = (sleep: Sleep | undefined): SleepBasis =>
  !sleep ? 'none' : sleep.kind === 'unscheduled' ? 'if-always-awake' : sleep.minimum ? 'from-schedule' : 'schedule';

/**
 * How a stage's monthly amounts count its sleep, worded as the deploy estimate words it: a schedule is priced from
 * its hours; with whenIdle as well the amount is the lowest the bill can be; with whenIdle only (or sleep by hand)
 * nobody can tell how long it sleeps, so the amount is the price of a stage that never sleeps.
 */
export const costAssumption = (estimate: CostStageResult['estimate']): CostAssumption => {
  const sleep = sleepOf(estimate);
  const basis = basisOf(sleep);
  if (!sleep || basis === 'none') return { sleep: basis, text: null };
  if (sleep.kind === 'unscheduled') return { sleep: basis, text: 'counted always awake (sleep lowers compute hours)' };
  return {
    sleep: basis,
    text: sleep.minimum
      ? `counted asleep at most ${formatAsleepHours(sleep)}, so its amount is the lowest it can be`
      : `counted asleep ${formatAsleepHours(sleep)}, from its schedule`
  };
};

// ---------------------------------------------------------------------------------------------------------------
// Totals and the fee

/**
 * Sums stages unrounded and rounds once, so the total is the stages' amounts added up. Per-use charges the scan did not
 * measure leave the total as the lowest the bill can be ("from"), as a sleeping stage counted at its schedule's minimum
 * does. Only a stage whose cost is unknown leaves no total.
 */
export const buildTotals = (stages: CostStageResult[]) => {
  const unknownBecause = stages.flatMap((stage) =>
    stage.estimate.basis === 'unavailable'
      ? [`${stage.stackName}: ${stage.estimate.reason}`]
      : stage.estimate.knownMonthlyUsd === null
        ? stage.estimate.unknownBecause.map((reason) => `${stage.stackName}: ${reason}`)
        : []
  );
  const savingUsd = stages.reduce((sum, stage) => sum + (stage.savingUsd ?? 0), 0);
  const notMeasured = stages.flatMap((stage) =>
    stage.estimate.basis === 'deployed-config'
      ? stage.estimate.notMeasured.map((charge) => `${stage.stackName}: ${charge}`)
      : []
  );
  const nowUsd = unknownBecause.length
    ? null
    : stages.reduce(
        (sum, stage) => sum + (stage.estimate.basis === 'deployed-config' ? (stage.estimate.knownMonthlyUsd ?? 0) : 0),
        0
      );
  const estimated = stages.filter((stage) => stage.estimate.basis === 'deployed-config');
  const assumptions = estimated.map((stage) => costAssumption(stage.estimate));
  const sleeping = estimated.flatMap((stage, index) => {
    const { text } = assumptions[index]!;
    return text ? [`${stage.stackName}: ${text}`] : [];
  });
  // A stage counted always awake is not a minimum (sleep lowers it), so sleep alone makes the total "from" only when
  // every sleeping stage is counted at its schedule's minimum.
  const sleepBases = assumptions.map(({ sleep }) => sleep);
  const sleepMinimum = sleepBases.includes('from-schedule') && !sleepBases.includes('if-always-awake');
  return {
    kind: nowUsd === null ? 'unknown' : notMeasured.length || sleepMinimum ? 'from' : 'exact',
    nowUsd: nowUsd === null ? null : toCents(nowUsd),
    afterUsd: nowUsd === null ? null : toCents(nowUsd - savingUsd),
    savingUsd: toCents(savingUsd),
    unknownBecause,
    notMeasured,
    sleep: !sleeping.length ? 'none' : sleeping.length === estimated.length ? 'all' : 'some',
    assumes: sleeping
  } satisfies CostAgentResultV1['totals'];
};

// ---------------------------------------------------------------------------------------------------------------
// Terminal output

type Style = { bold: (text: string) => string; color: (color: string, text: string) => string };

/**
 * Dollars and cents, as the amounts are stored: rounded once, to the cent. A second rounding to whole dollars showed
 * $125 for a finding and $124 for its stage (Astra P0 11).
 */
export const money = (value: number) => {
  const sign = value < 0 ? '−' : '';
  const amount = Math.abs(value);
  return `${sign}$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const describeValue = (state: ConfigValueState) =>
  state.state === 'absent' ? '(not set)' : JSON.stringify(state.value);

export const formatPath = (path: Array<string | number>) =>
  path.map((part, index) => (typeof part === 'number' ? `[${part}]` : index === 0 ? part : `.${part}`)).join('');

export const formatEdit = (edit: ConfigEdit, stage?: string) => {
  const from = edit.expect.map(describeValue).join(' or ');
  return `${formatPath(edit.path)}: ${from} → ${describeValue(edit.set)}${edit.stageScoped ? ` (${stage ?? 'this stage'} only)` : ''}`;
};

/**
 * The lines that say how to make a finding's edits: the path and values, and for an edit meant for its stage only the
 * TypeScript that keeps other stages as they are. A YAML config has no stage condition, so pasting the plain value
 * there would change every stage that deploys the file.
 */
export const changeLines = (finding: Pick<Finding, 'stage'> & { edits: ConfigEdit[] }) => {
  const lines: string[] = [];
  finding.edits.forEach((edit, index) => {
    lines.push(`${index === 0 ? 'Change:' : '       '} ${formatEdit(edit, finding.stage)}`);
    if (edit.stageScoped)
      lines.push(`  TypeScript, in defineConfig(({ stage }) => …): ${stageConditionLine(edit, finding.stage)}`);
  });
  if (finding.edits.some((edit) => edit.stageScoped))
    lines.push(
      `  A YAML config changes every stage that deploys it: deploy ${finding.stage} from a config file of its own (\`--config\`).`
    );
  return lines;
};

/** The first few items of a long list, and how many more the agent output lists. */
const SHORT_LIST_LENGTH = 6;
export const shortList = (items: string[]) =>
  items.length <= SHORT_LIST_LENGTH
    ? items.join('; ')
    : `${items.slice(0, SHORT_LIST_LENGTH).join('; ')}; and ${items.length - SHORT_LIST_LENGTH} more (\`--agent\` lists all)`;

const RISK_WORDS: Record<Finding['risk'], string> = {
  none: 'safe to apply',
  'non-production': 'non-production stage',
  'needs-approval': 'needs your approval'
};

const findingLines = (finding: Finding, index: number, style: Style) => {
  const lines = [`  ${index}. ${style.bold(finding.title)}`];
  // A ceiling is not an estimate: it is shown muted, next to the words that say the saving is not estimated.
  const upTo = finding.savingUpTo && style.color('gray', savingUpToText(finding.savingUpTo, money));
  // Worth a look has no estimate and nothing to approve: whether it is safe is the question it asks.
  if (finding.kind === 'change') {
    const saving =
      finding.monthlySavingUsd === null
        ? `${style.color('green', 'saving not estimated')}${upTo ? `, ${upTo}` : ''}`
        : style.color('green', `saves ${money(finding.monthlySavingUsd)} a month`);
    lines.push(`     ${saving} · ${RISK_WORDS[finding.risk]}`);
  } else if (upTo) {
    lines.push(`     ${upTo}`);
  }
  lines.push(`     Seen: ${finding.evidence.summary}`);
  for (const warning of finding.warnings) lines.push(`     ${style.color('yellow', 'Note:')} ${warning}`);
  if (finding.kind === 'change') for (const line of changeLines(finding)) lines.push(`     ${line}`);
  return lines;
};

/**
 * The stage's known monthly cost and what it assumes. Sleep and unmeasured charges can both apply: "at least" and
 * "from" are lower bounds, while a stage that sleeps only when idle is priced as if always awake, so it says that
 * instead of "less".
 */
const knownCostText = (estimate: Extract<CostStageResult['estimate'], { basis: 'deployed-config' }>) => {
  if (estimate.knownMonthlyUsd === null) return `Known monthly cost: unknown (${estimate.unknownBecause.join('; ')}).`;
  const notMeasured = estimate.lowerBound ? ` Not measured: ${shortList(estimate.notMeasured)}.` : '';
  if (estimate.lowerBound && toCents(estimate.knownMonthlyUsd) === 0)
    return `Known monthly cost: unknown; nothing bills whatever the traffic, and these are not measured: ${shortList(estimate.notMeasured)}.`;
  const amount = money(estimate.knownMonthlyUsd);
  const sleep = estimate.summary.sleep;
  switch (basisOf(sleep)) {
    case 'if-always-awake':
      return `Known monthly cost if always awake: ${estimate.lowerBound ? `at least ${amount}, fixed plus the use seen.` : `${amount} (fixed plus the use seen).`} Sleep lowers compute hours.${notMeasured}`;
    case 'from-schedule':
      return `Known monthly cost: from ${amount}, fixed plus the use seen, asleep at most ${formatAsleepHours(sleep as Extract<Sleep, { kind: 'schedule' }>)}. Time awake outside its awake hours adds to it.${notMeasured}`;
    case 'schedule':
      return `Known monthly cost: ${estimate.lowerBound ? 'at least ' : ''}${amount}, fixed plus the use seen, asleep ${formatAsleepHours(sleep as Extract<Sleep, { kind: 'schedule' }>)} by its schedule.${notMeasured}`;
    default:
      return estimate.lowerBound
        ? `Known monthly cost: at least ${amount}, fixed plus the use seen.${notMeasured}`
        : `Known monthly cost: ${amount} (fixed plus the use seen).`;
  }
};

const estimateLines = (stage: CostStageResult, prices: CostAgentResultV1['prices']) => {
  const { estimate } = stage;
  if (estimate.basis === 'unavailable') return [`  No monthly estimate: ${estimate.reason}.`];
  const lines = formatDeployPrice({
    schemaVersion: 1,
    estimate: estimate.summary,
    prices
  }).map((line) => `  ${line}`);
  if (estimate.observedUsage.length) {
    const total = estimate.observedUsage.reduce((sum, usage) => sum + usage.monthlyUsd, 0);
    // Stacktape's own functions are one item: their names mean nothing to the reader, and they are rarely a cent.
    const own = estimate.observedUsage
      .filter((usage) => usage.stacktapeOwn)
      .reduce((sum, usage) => sum + usage.monthlyUsd, 0);
    const items = [
      ...estimate.observedUsage
        .filter((usage) => !usage.stacktapeOwn)
        .map((usage) => ({ label: usage.label, monthlyUsd: usage.monthlyUsd })),
      ...(toCents(own) > 0 ? [{ label: "Stacktape's own functions", monthlyUsd: own }] : [])
    ].toSorted((a, b) => b.monthlyUsd - a.monthlyUsd);
    lines.push(
      `    At the use seen in the last 14 days: ${money(total)} a month${
        items.length ? ` (${shortList(items.map((usage) => `${usage.label} ${money(usage.monthlyUsd)}`))})` : ''
      }`
    );
  }
  lines.push(`  ${knownCostText(estimate)}`);
  return lines;
};

/** The rules that said nothing for lack of history, one line each: what they need and what the stage has. */
export const notCheckedLines = (skips: HistorySkip[]) => {
  const byRule = new Map<string, HistorySkip[]>();
  for (const skip of skips) byRule.set(skip.ruleId, [...(byRule.get(skip.ruleId) ?? []), skip]);
  if (!byRule.size) return [];
  const lines = ['  Not checked yet, for lack of history:'];
  for (const [, ruleSkips] of byRule) {
    const { label, minimumDays } = ruleSkips[0]!;
    const stage = ruleSkips.filter(({ resourceName }) => !resourceName);
    const resources = new Map<string, number>();
    for (const { resourceName, observedDays } of ruleSkips) {
      if (resourceName)
        resources.set(resourceName, Math.min(resources.get(resourceName) ?? observedDays, observedDays));
    }
    const has = [
      ...(stage.length ? [`this stage has ${Math.min(...stage.map(({ observedDays }) => observedDays))}`] : []),
      ...[...resources].map(([resourceName, days]) => `${resourceName} has ${days}`)
    ];
    lines.push(`    ${label}: needs ${minimumDays} days of metrics; ${has.join(', ')}.`);
  }
  return lines;
};

/** What the stage costs now, in a few words, from the same estimate the detail below it shows. */
const costNowText = (estimate: CostStageResult['estimate']) => {
  if (estimate.basis === 'unavailable') return 'No monthly estimate';
  if (estimate.knownMonthlyUsd === null) return 'Monthly cost unknown';
  if (estimate.lowerBound && toCents(estimate.knownMonthlyUsd) === 0) return 'Monthly cost not measured';
  const amount = money(estimate.knownMonthlyUsd);
  const atLeast = estimate.lowerBound ? 'at least ' : '';
  const sleep = estimate.summary.sleep;
  switch (basisOf(sleep)) {
    case 'if-always-awake':
      return `${estimate.lowerBound ? 'At least ' : ''}${amount} a month if always awake`;
    case 'from-schedule':
      return `Now from ${amount} a month`;
    case 'schedule':
      return `Now ${atLeast}${amount} a month, asleep ${formatAsleepHours(sleep as Extract<Sleep, { kind: 'schedule' }>)}`;
    default:
      return `Now ${atLeast}${amount} a month`;
  }
};

/**
 * The stage's answer in one line, before any detail: what it costs now, how many changes there are and what they save
 * together, and how many findings are worth a look. `savingUsd` counts priced changes only, so a stage with unpriced
 * changes says so.
 */
export const stageSummary = (stage: CostStageResult) => {
  const changes = stage.findings.filter((finding) => finding.kind === 'change');
  const investigations = stage.findings.length - changes.length;
  const priced = changes.filter((finding) => finding.monthlySavingUsd !== null).length;
  const parts = [costNowText(stage.estimate)];
  if (!stage.findings.length) {
    parts.push(stage.unreadable.length ? 'nothing to change in what could be read' : 'nothing to change');
  } else if (changes.length) {
    const count = plural(changes.length, 'change');
    parts.push(
      stage.savingUsd === null || priced === 0
        ? `${count}, saving not estimated`
        : priced === changes.length
          ? `${count} ${changes.length === 1 ? 'saves' : 'save'} ${money(stage.savingUsd)} a month${changes.length === 1 ? '' : ' together'}`
          : `${count}, the priced ${priced === 1 ? 'one saves' : 'ones save'} ${money(stage.savingUsd)} a month`
    );
  }
  if (investigations) parts.push(`${investigations} worth a look`);
  return parts.join(' · ');
};

/** Changes with the largest saving first, unpriced ones after them in the order the rules gave. */
const bySaving = (findings: Finding[]) =>
  findings.toSorted((a, b) => (b.monthlySavingUsd ?? -1) - (a.monthlySavingUsd ?? -1));

export const formatCostReport = (result: CostAgentResultV1, style: Style): string[] => {
  const lines: string[] = [];
  if (!result.stages.length) {
    lines.push(`No deployed Stacktape stacks found in ${result.region}.`);
    return lines;
  }
  for (const stage of result.stages) {
    lines.push(
      style.bold(`${stage.stackName} · ${stage.stageType.type}`) +
        style.color('gray', ` (${stage.stageType.decidedBy})`)
    );
    // The answer first: the summary and the findings, then the estimate they were priced from.
    lines.push(`  ${stageSummary(stage)}`);
    if (stage.unreadable.length) lines.push(style.color('yellow', `  Could not read: ${shortList(stage.unreadable)}.`));
    const changes = bySaving(stage.findings.filter((finding) => finding.kind === 'change'));
    const investigations = stage.findings.filter((finding) => finding.kind === 'investigate');
    changes.forEach((finding, index) => lines.push(...findingLines(finding, index + 1, style)));
    if (investigations.length) {
      lines.push(
        `  ${style.bold('Worth a look')} (${
          investigations.some((finding) => finding.savingUpTo)
            ? 'no estimate: only you can tell whether these are safe; "up to" is the most one could save'
            : 'no figure: only you can tell whether these are safe'
        }):`
      );
      investigations.forEach((finding, index) =>
        lines.push(...findingLines(finding, changes.length + index + 1, style))
      );
    }
    lines.push(...notCheckedLines(stage.notCheckedYet));
    lines.push(...estimateLines(stage, result.prices));
    lines.push('');
  }

  const { totals, fee } = result;
  const from = totals.kind === 'from' ? 'from ' : '';
  lines.push(style.bold('Totals'));
  if (totals.nowUsd === null) {
    lines.push(`  No total: ${shortList(totals.unknownBecause)}.`);
    if (totals.savingUsd > 0) lines.push(`  The priced changes together save ${money(totals.savingUsd)} a month.`);
  } else if (totals.nowUsd === 0 && totals.notMeasured.length) {
    // Nothing priced bills whatever the traffic: "from $0.00" would read as free.
    lines.push('  AWS: not measured; nothing that is priced bills whatever the traffic.');
  } else {
    lines.push(
      totals.savingUsd > 0
        ? `  AWS: ${from}${money(totals.nowUsd)} a month now, ${money(totals.afterUsd!)} with the priced changes applied together (${money(totals.savingUsd)} less).`
        : `  AWS: ${from}${money(totals.nowUsd)} a month now.`
    );
  }
  lines.push(...notCountedLines(result));
  lines.push(...sleepTotalLines(result));
  if (fee.kind === 'withheld') {
    lines.push(`  Stacktape fee: not shown, because ${fee.reason}.`);
  } else if (fee.kind === 'plan-estimate') {
    lines.push(
      `  Stacktape fee estimate on your plan (not a charge): ${money(fee.estimatedFeeUsd)} on the ${money(fee.reportedSpendUsd)} of managed AWS spend reported for ${fee.month}, ${money(fee.estimatedFeeAfterUsd)} with the priced changes (on ${money(fee.reportedSpendAfterUsd)}).`
    );
    if (fee.feeRise) lines.push(`  ${fee.feeRise}`);
    lines.push(
      fee.estimatedNetSavingUsd >= 0
        ? `  With the fee, your organization would pay about ${money(fee.estimatedNetSavingUsd)} a month less in total.`
        : `  With the fee, your organization would pay about ${money(-fee.estimatedNetSavingUsd)} a month more in total, because the lower bill falls into a band with a higher rate.`
    );
  } else {
    if (fee.note) lines.push(`  ${fee.note}`);
    if (fee.feeRise) lines.push(`  ${fee.feeRise}`);
    const band = (percentage: number) =>
      percentage ? `Flexible, ${percentage}%` : `Free, up to ${money(fee.freePlanLimitUsd)} a month`;
    lines.push(
      `  Stacktape fee, if these stacks were all the AWS spend Stacktape manages for you: ${money(fee.feeBeforeUsd)} now (${band(fee.feePercentageBefore)}), ${money(fee.feeAfterUsd)} after (${band(fee.feePercentageAfter)}).`
    );
    lines.push(
      fee.netSavingIfPayingUsd >= 0
        ? `  Already paying that fee: you would pay ${money(fee.netSavingIfPayingUsd)} a month less in total.`
        : `  Already paying that fee: you would pay ${money(-fee.netSavingIfPayingUsd)} a month more in total, because the lower bill falls into a band with a higher rate.`
    );
    lines.push(
      fee.netSavingIfStartingUsd >= 0
        ? `  Not paying Stacktape yet: after the new fee, you would pay ${money(fee.netSavingIfStartingUsd)} a month less.`
        : `  Not paying Stacktape yet: the fee would be ${money(-fee.netSavingIfStartingUsd)} a month more than the AWS saving. You can apply these changes yourself with the open-source CLI for free.`
    );
  }
  lines.push('');
  for (const limit of result.limits) lines.push(style.color('gray', limit));
  return lines;
};

/**
 * The per-use charges the total does not count, on one line. With one stage its name adds nothing, so each charge is
 * named with its resources only.
 */
const notCountedLines = ({ stages, totals }: CostAgentResultV1) => {
  if (!totals.notMeasured.length) return [];
  const estimated = stages.filter((stage) => stage.estimate.basis === 'deployed-config');
  const only = estimated.length === 1 ? estimated[0]!.estimate : undefined;
  const charges = only?.basis === 'deployed-config' ? only.notMeasured : totals.notMeasured;
  return [`  Not counted: ${shortList(charges)}.`];
};

/**
 * What the totals assume about sleep, on one line: how each stage that sleeps is counted, and how many do not sleep,
 * so a total that mixes them says so.
 */
const sleepTotalLines = ({ stages, totals }: CostAgentResultV1) => {
  if (totals.sleep === 'none') return [];
  const sleeping = stages.filter((stage) => stage.assumes.text);
  const awake = stages.filter((stage) => stage.estimate.basis === 'deployed-config' && !stage.assumes.text).length;
  const each = sleeping.map((stage) => `${stage.stackName} is ${stage.assumes.text}`).join('; ');
  const others = awake ? ` ${plural(awake, 'other stage')} ${awake === 1 ? 'does' : 'do'} not sleep.` : '';
  return [`  Sleep: ${each}.${others}`];
};

/** The fee what-if, only on a total that is known and counts every charge; otherwise no fee line. */
export const costFee = (totals: CostAgentResultV1['totals']): CostFee =>
  totals.unknownBecause.length
    ? { kind: 'withheld', reason: 'the total of the scanned stacks is unknown' }
    : totals.notMeasured.length || totals.nowUsd === null || totals.afterUsd === null
      ? { kind: 'withheld', reason: 'the total leaves out per-use charges the scan does not measure' }
      : feeWhatIf({ awsBeforeUsd: totals.nowUsd, awsAfterUsd: totals.afterUsd });

/**
 * The fee with the organization's plan applied: only when `costFee` gives one, and only as the
 * plan's answer allows.
 */
const withPlan = (fee: CostFee, plan: PlanFeeOutcome | null): CostFee => {
  if (fee.kind === 'withheld' || !plan) return fee;
  if (plan.kind === 'estimate') return plan.fee;
  if (plan.kind === 'withheld') return { kind: 'withheld', reason: plan.reason };
  return fee.kind === 'what-if' ? { ...fee, note: plan.note } : fee;
};

export const buildCostResult = ({
  region,
  takenAt,
  prices,
  metricReads,
  stages,
  planFee = null
}: Omit<
  CostAgentResultV1,
  'schemaVersion' | 'findingFormatVersion' | 'totals' | 'limits' | 'moneyFields' | 'fee' | 'stages'
> & {
  stages: CostStageResult[];
  /** What the organization's plan says about the fee; without it the fee is a what-if or withheld. */
  planFee?: PlanFeeOutcome | null;
}): CostAgentResultV1 => {
  const totals = buildTotals(stages);
  return {
    schemaVersion: COST_AGENT_SCHEMA_VERSION,
    findingFormatVersion: FINDING_FORMAT_VERSION,
    region,
    takenAt,
    prices,
    metricReads,
    stages: stages.map((stage) => ({ ...stage, assumes: costAssumption(stage.estimate) })),
    totals,
    fee: withPlan(costFee(totals), planFee),
    moneyFields: COST_MONEY_FIELDS,
    limits: COST_LIMITS
  };
};
