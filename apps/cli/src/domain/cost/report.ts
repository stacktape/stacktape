import { FINDING_FORMAT_VERSION, type ConfigEdit, type ConfigValueState, type Finding } from '@stacktape/cost/findings';
import type { StageCost } from '@stacktape/cost/scenario';
import { metricKey, metricSubjects, type MetricName, type StageSnapshot } from '@stacktape/cost/snapshot';
import { displayResourceName, type PriceSummary } from '@stacktape/pricing/summary';
import { formatDeployPrice } from '../price-estimate/format';
import type { DeployPriceV1 } from '../price-estimate/deploy-price';
import { feeWhatIf, toCents, type FeeWhatIf } from './fee';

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
    'Fixed cost plus the use the scan measured, per 30-day month, unrounded. A lower bound when `lowerBound` is true (`notMeasured` lists what it leaves out). Null when a charge that bills whatever the traffic has no price, a price is missing or what is deployed differs from its config (`unknownBecause`): the cost is then unknown, not lower.',
  'stages[].savingUsd':
    "The stage's priced changes applied together and priced once, per month, on the same basis as `knownMonthlyUsd`. Null when no change is priced.",
  'stages[].findings[].monthlySavingUsd':
    'One change applied alone, per month at list price, never more than what it changes costs now. Never add these up. Null when it cannot be priced on the same basis as the cost now; always null for an investigation.',
  'stages[].findings[].effects[].unitPriceUsd': 'The list price per unit a priced change moves a cost line to.',
  'stages[].findings[].effects[].line':
    'A cost line a priced change adds (`unitPriceUsd` per `unit`, `quantityPerMonth` units a month).',
  'stages[].findings[].evidence.facts.*':
    'Facts with `Usd` in their name are list prices of what is deployed now, per month; they are never savings and never add up to a total.',
  'totals.nowUsd':
    'Sum of the stages’ `knownMonthlyUsd`, rounded once. Null when any stage is unknown (`unknownBecause`) or only a lower bound (`notMeasured`).',
  'totals.afterUsd': '`nowUsd` minus `savingUsd`. Null when `nowUsd` is.',
  'totals.savingUsd': 'Sum of the stages’ `savingUsd`: priced changes only.',
  fee: 'A what-if (`kind: "what-if"`) on `totals.nowUsd` and `totals.afterUsd`, or withheld (`kind: "withheld"`) when there is no total. See `fee.label`.',
  'fee.awsBeforeUsd': '`totals.nowUsd`, the AWS amount the fee is computed on now.',
  'fee.awsAfterUsd': '`totals.afterUsd`, the AWS amount the fee is computed on after the changes.',
  'fee.feeBeforeUsd':
    'The published fee on `awsBeforeUsd`: nothing on Free up to `freePlanLimitUsd`, the Flexible rate above it.',
  'fee.feeAfterUsd': 'The published fee on `awsAfterUsd`.',
  'fee.freePlanLimitUsd': 'The monthly AWS amount up to which the Free plan has no fee.',
  'fee.netSavingIfPayingUsd':
    'For someone already paying: AWS plus fee now, minus AWS plus fee after. Negative means more.',
  'fee.netSavingIfStartingUsd':
    'For someone not paying yet: AWS now, minus AWS plus the whole new fee after. Negative means more.'
};

export type CostStageEstimate =
  | {
      basis: 'deployed-config';
      summary: PriceSummary;
      observedUsage: Array<{ label: string; monthlyUsd: number }>;
      knownMonthlyUsd: number | null;
      /** `knownMonthlyUsd` leaves out the charges in `notMeasured`: the cost is at least that much. */
      lowerBound: boolean;
      /** Why the known monthly cost is null, in plain words. */
      unknownBecause: string[];
      /** Per-use charges of the deployed config the scan did not measure or the estimator could not price. */
      notMeasured: string[];
    }
  | { basis: 'unavailable'; reason: string };

export type CostStageResult = {
  stackName: string;
  projectName: string;
  stage: string;
  stageType: { type: 'production' | 'non-production'; source: string; decidedBy: string };
  estimate: CostStageEstimate;
  savingUsd: number | null;
  /** Keys of the findings `savingUsd` includes. */
  applied: string[];
  findings: Finding[];
  /** What could not be read, in plain words. Rules that needed it said nothing or only investigate. */
  unreadable: string[];
};

export type CostFee = FeeWhatIf | { kind: 'withheld'; reason: string };

export type CostAgentResultV1 = {
  schemaVersion: typeof COST_AGENT_SCHEMA_VERSION;
  /** Version of each finding's shape (`@stacktape/cost/findings`). */
  findingFormatVersion: number;
  region: string;
  takenAt: string;
  /** The price snapshot every amount comes from, as `stacktape deploy` shows it. */
  prices: NonNullable<DeployPriceV1['prices']>;
  metricReads: { metrics: number; estimatedCostUsd: number };
  stages: CostStageResult[];
  totals: {
    nowUsd: number | null;
    afterUsd: number | null;
    savingUsd: number;
    unknownBecause: string[];
    /** Per-use charges no stage total includes, by stage. */
    notMeasured: string[];
  };
  fee: CostFee;
  /** The meaning of every money field above. */
  moneyFields: Record<string, string>;
  limits: string[];
};

/** Plain words for what decided the stage type, as a phrase that follows the type. */
export const stageTypeDecidedBy = (snapshot: Pick<StageSnapshot, 'stage' | 'stageType'>) => {
  switch (snapshot.stageType.source) {
    case 'explicit':
      return 'set by `stackConfig.stageType` in the deployed config';
    case 'console':
      return 'set in the Stacktape Console';
    case 'name':
      return `from the stage name \`${snapshot.stage}\``;
    case 'unreadable':
      return `${snapshot.stageType.detail ?? 'its stage type could not be read'}, so it counts as production`;
    default:
      return `the stage name \`${snapshot.stage}\` says nothing either way, so it counts as production`;
  }
};

// ---------------------------------------------------------------------------------------------------------------
// Totals and the fee

/** Sums stages unrounded and rounds once, so a band is never crossed by rounding. */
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
  // With any stage unknown or only a lower bound there is no total: a lower bound could sit in another fee band.
  const nowUsd =
    unknownBecause.length || notMeasured.length
      ? null
      : stages.reduce(
          (sum, stage) =>
            sum + (stage.estimate.basis === 'deployed-config' ? (stage.estimate.knownMonthlyUsd ?? 0) : 0),
          0
        );
  return {
    nowUsd: nowUsd === null ? null : toCents(nowUsd),
    afterUsd: nowUsd === null ? null : toCents(nowUsd - savingUsd),
    savingUsd: toCents(savingUsd),
    unknownBecause,
    notMeasured
  };
};

// ---------------------------------------------------------------------------------------------------------------
// The stage estimate

type MeasuredFacts = Pick<StageSnapshot, 'functions' | 'logGroups' | 'natGateways' | 'metrics'>;

const wasRead = (snapshot: MeasuredFacts, subject: string, metric: MetricName) =>
  snapshot.metrics[metricKey(subject, metric)] !== undefined;

const functionUseRead = (snapshot: MeasuredFacts, resourceName: string) =>
  snapshot.functions.some(
    (fn) =>
      fn.resourceName === resourceName &&
      wasRead(snapshot, metricSubjects.function(fn.functionName), 'durationMs') &&
      wasRead(snapshot, metricSubjects.function(fn.functionName), 'invocations')
  );

const logGroupsOf = (snapshot: MeasuredFacts, resourceName: string) =>
  snapshot.logGroups.filter((group) => group.resourceName === resourceName && group.logClass === 'standard');

/**
 * Which per-use charges of the deploy estimate the scan measured, by the estimate's description. A charge not listed
 * here, or of a resource the scan did not read, is not measured, so the stage's amount is only a lower bound.
 */
const MEASURED_USAGE: Array<{
  description: RegExp;
  measured: (snapshot: MeasuredFacts, resourceName: string) => boolean;
}> = [
  { description: /^Lambda (requests|compute|compute \(arm64\))$/, measured: functionUseRead },
  {
    description: /^Log data ingested into CloudWatch$/,
    measured: (snapshot, resourceName) => {
      const groups = logGroupsOf(snapshot, resourceName);
      return (
        groups.length > 0 &&
        groups.every((group) => wasRead(snapshot, metricSubjects.logGroup(group.logGroupName), 'incomingBytes'))
      );
    }
  },
  {
    description: /^Log data stored in CloudWatch$/,
    measured: (snapshot, resourceName) => logGroupsOf(snapshot, resourceName).length > 0
  },
  {
    description: /^Data processed by the NAT Gateways$/,
    measured: (snapshot) =>
      snapshot.natGateways.length > 0 &&
      snapshot.natGateways.every(
        (gateway) =>
          wasRead(snapshot, metricSubjects.natGateway(gateway.natGatewayId), 'bytesFromVpc') &&
          wasRead(snapshot, metricSubjects.natGateway(gateway.natGatewayId), 'bytesFromInternet')
      )
  }
];

/**
 * The stage's monthly estimate: the deploy estimate of its deployed config, plus what the scan measured of what that
 * estimate prices per use (and stored logs, which it does not price). Unknown when a charge that bills whatever the
 * traffic has no price; a lower bound when a per-use charge was not measured.
 */
export const deployedConfigEstimate = ({
  summary,
  exactFixedUsd = summary.fixed.monthlyUsd,
  drifted = new Map(),
  snapshot,
  before
}: {
  summary: PriceSummary;
  /** The fixed amount without rounding (see `./basis`), so stages add up before one rounding. */
  exactFixedUsd?: number;
  /** Resources whose deployed size differs from their config (see `./basis`): their cost is unknown. */
  drifted?: Map<string, string[]>;
  snapshot: MeasuredFacts;
  before: Pick<StageCost, 'lines' | 'missingPrices'>;
}): CostStageEstimate => {
  const observedUsage = before.lines
    .filter((line) => !line.billsWithZeroTraffic || line.productName.startsWith('CloudWatch-logs-'))
    .map((line) => ({ label: line.label, monthlyUsd: line.quantityPerMonth * line.unitPriceUsd }));
  const unknownBecause = [
    ...summary.unpriced
      .filter(({ alwaysBills, fixedCostUnknown }) => alwaysBills || fixedCostUnknown)
      .map(
        ({ resourceName, reason }) =>
          `${displayResourceName(resourceName)} is not priced (${reason.replace(/\.$/, '')})`
      ),
    ...before.missingPrices.map((product) => `no price for ${product}`),
    ...[...drifted].map(
      ([resourceName, products]) =>
        `${displayResourceName(resourceName)} as deployed differs from its config (${products.join(', ')}), for example storage that grew or a size changed outside the config`
    )
  ];
  const unmeasured = new Map<string, string[]>();
  for (const usage of summary.usage) {
    const rule = MEASURED_USAGE.find(({ description }) => description.test(usage.description));
    if (rule?.measured(snapshot, usage.resourceName)) continue;
    unmeasured.set(usage.description, [
      ...(unmeasured.get(usage.description) ?? []),
      displayResourceName(usage.resourceName)
    ]);
  }
  // A per-use charge the estimator has no price for is not zero either: the amount is a lower bound.
  const unpricedUse = summary.unpriced
    .filter(({ alwaysBills, fixedCostUnknown }) => !alwaysBills && !fixedCostUnknown)
    .map(({ resourceName, reason }) => `${displayResourceName(resourceName)}: ${reason.replace(/\.$/, '')}`);
  const notMeasured = [
    ...[...unmeasured].map(([description, resources]) => `${description} (${resources.join(', ')})`),
    ...unpricedUse
  ];
  return {
    basis: 'deployed-config',
    summary,
    observedUsage,
    knownMonthlyUsd: unknownBecause.length
      ? null
      : exactFixedUsd + observedUsage.reduce((sum, usage) => sum + usage.monthlyUsd, 0),
    lowerBound: notMeasured.length > 0,
    unknownBecause,
    notMeasured
  };
};

// ---------------------------------------------------------------------------------------------------------------
// Terminal output

type Style = { bold: (text: string) => string; color: (color: string, text: string) => string };

export const money = (value: number) => {
  const sign = value < 0 ? '−' : '';
  const amount = Math.abs(value);
  return `${sign}$${amount < 100 ? amount.toFixed(2) : Math.round(amount).toLocaleString('en-US')}`;
};

const describeValue = (state: ConfigValueState) =>
  state.state === 'absent' ? '(not set)' : JSON.stringify(state.value);

export const formatPath = (path: Array<string | number>) =>
  path.map((part, index) => (typeof part === 'number' ? `[${part}]` : index === 0 ? part : `.${part}`)).join('');

export const formatEdit = (edit: ConfigEdit) => {
  const from = edit.expect.map(describeValue).join(' or ');
  return `${formatPath(edit.path)}: ${from} → ${describeValue(edit.set)}${edit.stageScoped ? ' (this stage only)' : ''}`;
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
  const saving =
    finding.kind === 'investigate'
      ? null
      : finding.monthlySavingUsd === null
        ? 'saving not estimated'
        : `saves ${money(finding.monthlySavingUsd)} a month`;
  const lines = [
    `  ${index}. ${style.bold(finding.title)}`,
    `     ${saving ? `${style.color('green', saving)} · ` : ''}${RISK_WORDS[finding.risk]}`,
    `     Seen: ${finding.evidence.summary}`
  ];
  for (const warning of finding.warnings) lines.push(`     ${style.color('yellow', 'Note:')} ${warning}`);
  if (finding.kind === 'change') {
    finding.edits.forEach((edit, editIndex) =>
      lines.push(`     ${editIndex === 0 ? 'Change:' : '       '} ${formatEdit(edit)}`)
    );
  }
  return lines;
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
    lines.push(
      `    At the use seen in the last 14 days: ${money(total)} a month (${shortList(
        estimate.observedUsage
          .toSorted((a, b) => b.monthlyUsd - a.monthlyUsd)
          .map((usage) => `${usage.label} ${money(usage.monthlyUsd)}`)
      )})`
    );
  }
  lines.push(
    estimate.knownMonthlyUsd === null
      ? `  Known monthly cost: unknown (${estimate.unknownBecause.join('; ')}).`
      : estimate.lowerBound
        ? toCents(estimate.knownMonthlyUsd) === 0
          ? `  Known monthly cost: unknown; nothing bills whatever the traffic, and these are not measured: ${shortList(estimate.notMeasured)}.`
          : `  Known monthly cost: at least ${money(estimate.knownMonthlyUsd)}, fixed plus the use seen. Not measured: ${shortList(estimate.notMeasured)}.`
        : `  Known monthly cost: ${money(estimate.knownMonthlyUsd)} (fixed plus the use seen).`
  );
  return lines;
};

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
    lines.push(...estimateLines(stage, result.prices));
    if (stage.unreadable.length) lines.push(style.color('yellow', `  Could not read: ${shortList(stage.unreadable)}.`));
    const changes = stage.findings.filter((finding) => finding.kind === 'change');
    const investigations = stage.findings.filter((finding) => finding.kind === 'investigate');
    if (!stage.findings.length)
      lines.push(stage.unreadable.length ? '  Nothing to change in what could be read.' : '  Nothing to change.');
    changes.forEach((finding, index) => lines.push(...findingLines(finding, index + 1, style)));
    if (investigations.length) {
      lines.push(`  ${style.bold('Worth a look')} (no figure: only you can tell whether these are safe):`);
      investigations.forEach((finding, index) =>
        lines.push(...findingLines(finding, changes.length + index + 1, style))
      );
    }
    if (stage.savingUsd !== null) lines.push(`  The priced changes together save ${money(stage.savingUsd)} a month.`);
    lines.push('');
  }

  const { totals, fee } = result;
  lines.push(style.bold('Totals'));
  if (totals.nowUsd === null) {
    lines.push(
      totals.unknownBecause.length
        ? `  No total: ${shortList(totals.unknownBecause)}.`
        : `  No total: per-use charges were not measured (${shortList(totals.notMeasured)}).`
    );
    if (totals.savingUsd > 0) lines.push(`  The priced changes together save ${money(totals.savingUsd)} a month.`);
  } else {
    lines.push(
      `  AWS: ${money(totals.nowUsd)} a month now, ${money(totals.afterUsd!)} with the priced changes applied together (${money(totals.savingUsd)} less).`
    );
  }
  if (fee.kind === 'withheld') {
    lines.push(`  Stacktape fee: not shown, because ${fee.reason}.`);
  } else {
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
 * The fee what-if, only on a total that is known and complete: a total that is unknown or only a lower bound could sit
 * in another fee band, so then there is no fee line at all.
 */
export const costFee = (totals: CostAgentResultV1['totals']): CostFee =>
  totals.unknownBecause.length
    ? { kind: 'withheld', reason: 'the total of the scanned stacks is unknown' }
    : totals.notMeasured.length || totals.nowUsd === null || totals.afterUsd === null
      ? { kind: 'withheld', reason: 'the total leaves out per-use charges the scan does not measure' }
      : feeWhatIf({ awsBeforeUsd: totals.nowUsd, awsAfterUsd: totals.afterUsd });

export const buildCostResult = ({
  region,
  takenAt,
  prices,
  metricReads,
  stages
}: Omit<
  CostAgentResultV1,
  'schemaVersion' | 'findingFormatVersion' | 'totals' | 'limits' | 'moneyFields' | 'fee'
>): CostAgentResultV1 => {
  const totals = buildTotals(stages);
  return {
    schemaVersion: COST_AGENT_SCHEMA_VERSION,
    findingFormatVersion: FINDING_FORMAT_VERSION,
    region,
    takenAt,
    prices,
    metricReads,
    stages,
    totals,
    fee: costFee(totals),
    moneyFields: COST_MONEY_FIELDS,
    limits: COST_LIMITS
  };
};
