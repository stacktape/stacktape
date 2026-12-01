import { FINDING_FORMAT_VERSION, type ConfigEdit, type ConfigValueState, type Finding } from '@stacktape/cost/findings';
import type { PriceSummary } from '@stacktape/pricing/summary';
import type { StageSnapshot } from '@stacktape/cost/snapshot';
import { formatDeployPrice } from '../price-estimate/format';
import type { DeployPriceV1 } from '../price-estimate/deploy-price';
import { toCents, type FeeWhatIf } from './fee';

export const COST_AGENT_SCHEMA_VERSION = 'stacktape.cost.v1' as const;

/** What every amount leaves out. Printed with the totals and returned to agents. */
export const COST_LIMITS = [
  'Amounts are AWS list prices for the scanned stacks in this region, from what is deployed and the use seen in the last 14 days.',
  'They do not include credits, savings plans, reserved capacity, other regions or other accounts.',
  'Findings are not added up: the total applies the priced changes together and prices the stage once.'
];

/** The meaning of every money field in the agent result. */
export const COST_MONEY_FIELDS: Record<string, string> = {
  'stages[].estimate.summary':
    "The stage's monthly estimate from its deployed config, as `stacktape deploy` and `diff` show it: fixed cost, per-use rates, third-party charges, what is not priced.",
  'stages[].estimate.observedUsage[].monthlyUsd':
    'What the deployed config cannot price, from the last 14 days: NAT data, function time and requests, incoming and stored logs, projected over a month at list price.',
  'stages[].estimate.knownMonthlyUsd':
    'Fixed cost plus observed use. Null when a charge that bills whatever the traffic is not priced, or a price is missing: the cost is then unknown, not lower.',
  'stages[].savingUsd':
    "The stage's priced changes applied together and priced once, per month. Null when no change is priced.",
  'findings[].monthlySavingUsd':
    'One change applied alone, per month at list price. Never add these up. Null when it cannot be priced; always null for an investigation.',
  'totals.nowUsd': 'Sum of the stages’ known monthly cost. Null when any stage’s cost is unknown.',
  'totals.afterUsd': '`nowUsd` minus `savingUsd`. Null when `nowUsd` is.',
  'totals.savingUsd': 'Sum of the stages’ `savingUsd`: priced changes only.',
  fee: 'A what-if (`kind: "what-if"`) on `totals.nowUsd` and `totals.afterUsd`, or withheld (`kind: "withheld"`) when the total is unknown. See `fee.label`.'
};

export type CostStageEstimate =
  | {
      basis: 'deployed-config';
      summary: PriceSummary;
      observedUsage: Array<{ label: string; monthlyUsd: number }>;
      knownMonthlyUsd: number | null;
      /** Why the known monthly cost is null, in plain words. */
      unknownBecause: string[];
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
  totals: { nowUsd: number | null; afterUsd: number | null; savingUsd: number; unknownBecause: string[] };
  fee: CostFee;
  /** The meaning of every money field above. */
  moneyFields: Record<string, string>;
  limits: string[];
};

/** Plain words for who decided the stage type. */
export const stageTypeDecidedBy = (snapshot: Pick<StageSnapshot, 'stage' | 'stageType'>) => {
  switch (snapshot.stageType.source) {
    case 'explicit':
      return '`stackConfig.stageType` in the deployed config';
    case 'console':
      return 'the type chosen in the Stacktape Console';
    case 'name':
      return `the stage name \`${snapshot.stage}\``;
    case 'unreadable':
      return `${snapshot.stageType.detail ?? 'its stage type could not be read'}, so it counts as production`;
    default:
      return `the stage name \`${snapshot.stage}\` says nothing, so it counts as production`;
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
  const nowUsd = unknownBecause.length
    ? null
    : stages.reduce(
        (sum, stage) => sum + (stage.estimate.basis === 'deployed-config' ? (stage.estimate.knownMonthlyUsd ?? 0) : 0),
        0
      );
  return {
    nowUsd: nowUsd === null ? null : toCents(nowUsd),
    afterUsd: nowUsd === null ? null : toCents(nowUsd - savingUsd),
    savingUsd: toCents(savingUsd),
    unknownBecause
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
      `    At the use seen in the last 14 days: ${money(total)} a month (${estimate.observedUsage
        .map((usage) => `${usage.label} ${money(usage.monthlyUsd)}`)
        .join(', ')})`
    );
  }
  lines.push(
    estimate.knownMonthlyUsd === null
      ? `  Known monthly cost: unknown (${estimate.unknownBecause.join('; ')}).`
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
        style.color('gray', ` (decided by ${stage.stageType.decidedBy})`)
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
    lines.push(`  The total is unknown: ${shortList(totals.unknownBecause)}.`);
    if (totals.savingUsd > 0) lines.push(`  The priced changes together save ${money(totals.savingUsd)} a month.`);
  } else {
    lines.push(
      `  AWS: ${money(totals.nowUsd)} a month known now, ${money(totals.afterUsd!)} with the priced changes applied together (${money(totals.savingUsd)} less).`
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

export const buildCostResult = ({
  region,
  takenAt,
  prices,
  metricReads,
  stages,
  fee
}: Omit<CostAgentResultV1, 'schemaVersion' | 'findingFormatVersion' | 'totals' | 'limits' | 'moneyFields' | 'fee'> & {
  fee: (totals: CostAgentResultV1['totals']) => CostFee;
}): CostAgentResultV1 => {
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
    fee: fee(totals),
    moneyFields: COST_MONEY_FIELDS,
    limits: COST_LIMITS
  };
};
