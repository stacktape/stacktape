import { FINDING_FORMAT_VERSION, type ConfigEdit, type ConfigValueState, type Finding } from '@stacktape/cost/findings';
import type { StageCost, StageScenario } from '@stacktape/cost/scenario';
import type { StageSnapshot } from '@stacktape/cost/snapshot';
import type { FeeWhatIf } from './fee';

export const COST_AGENT_SCHEMA_VERSION = 'stacktape.cost.v1' as const;

/** What every amount leaves out. Printed with the totals and returned to agents. */
export const COST_LIMITS = [
  'Amounts are AWS list prices for the scanned stacks in this region, from their shapes and observed hours.',
  'They do not include credits, savings plans, reserved capacity, other regions or other accounts.',
  'Findings are not added up: the total applies the compatible ones together and prices the stage once.'
];

export type CostStageResult = {
  stackName: string;
  projectName: string;
  stage: string;
  stageType: { type: 'production' | 'non-production'; decidedBy: string };
  estimate: Pick<StageCost, 'totalUsd' | 'zeroTrafficUsd' | 'dependsOnUseUsd' | 'notPriced' | 'missingPrices'>;
  afterUsd: number;
  /** Keys of the findings the "after" amount includes. */
  applied: string[];
  findings: Finding[];
  /** What could not be read, in plain words. Rules that needed it said nothing. */
  unreadable: string[];
};

export type CostAgentResultV1 = {
  schemaVersion: typeof COST_AGENT_SCHEMA_VERSION;
  /** Version of each finding's shape (`@stacktape/cost/findings`). */
  findingFormatVersion: number;
  region: string;
  takenAt: string;
  prices: { origin: string; asOf: string | null; problem: string | null };
  metricReads: { metrics: number; estimatedCostUsd: number };
  stages: CostStageResult[];
  totals: { beforeUsd: number; afterUsd: number; savingUsd: number };
  /** A what-if: the CLI does not know the organization's plan, other accounts or terms. */
  fee: FeeWhatIf;
  limits: string[];
};

const cents = (value: number) => Math.round(value * 100) / 100;

/** Plain words for who decided the stage type. */
export const stageTypeDecidedBy = (snapshot: Pick<StageSnapshot, 'stage' | 'stageType'>) => {
  switch (snapshot.stageType.source) {
    case 'explicit':
      return '`stackConfig.stageType` in the deployed config';
    case 'console':
      return 'the type chosen in the Stacktape Console';
    case 'name':
      return `the stage name \`${snapshot.stage}\``;
    default:
      return `the stage name \`${snapshot.stage}\` says nothing, so it counts as production`;
  }
};

export const stageResult = ({
  snapshot,
  findings,
  scenario
}: {
  snapshot: StageSnapshot;
  findings: Finding[];
  scenario: StageScenario;
}): CostStageResult => ({
  stackName: snapshot.stackName,
  projectName: snapshot.projectName,
  stage: snapshot.stage,
  stageType: { type: snapshot.stageType.type, decidedBy: stageTypeDecidedBy(snapshot) },
  estimate: {
    totalUsd: cents(scenario.before.totalUsd),
    zeroTrafficUsd: cents(scenario.before.zeroTrafficUsd),
    dependsOnUseUsd: cents(scenario.before.dependsOnUseUsd),
    notPriced: scenario.before.notPriced,
    missingPrices: scenario.before.missingPrices
  },
  afterUsd: cents(scenario.after.totalUsd),
  applied: scenario.applied,
  findings,
  unreadable: snapshot.unreadable
});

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
  const edits = finding.kind === 'change' ? finding.edits : (finding.edits ?? []);
  edits.forEach((edit, editIndex) =>
    lines.push(
      `     ${editIndex === 0 ? (finding.kind === 'change' ? 'Change:' : 'If safe:') : '       '} ${formatEdit(edit)}`
    )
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
    lines.push(
      stage.estimate.totalUsd > 0
        ? `  ${money(stage.estimate.totalUsd)} a month: ${money(stage.estimate.zeroTrafficUsd)} bills with zero traffic, ${money(stage.estimate.dependsOnUseUsd)} depends on use.`
        : '  None of what runs here is priced by this scan, so there is no estimate.'
    );
    if (stage.estimate.notPriced.length)
      lines.push(style.color('gray', `  Not priced: ${shortList(stage.estimate.notPriced)}.`));
    if (stage.estimate.missingPrices.length)
      lines.push(style.color('yellow', `  No price found for: ${shortList(stage.estimate.missingPrices)}.`));
    if (stage.unreadable.length) lines.push(style.color('yellow', `  Could not read: ${stage.unreadable.join('; ')}.`));
    const changes = stage.findings.filter((finding) => finding.kind === 'change');
    const investigations = stage.findings.filter((finding) => finding.kind === 'investigate');
    if (!stage.findings.length) lines.push('  Nothing to change.');
    changes.forEach((finding, index) => lines.push(...findingLines(finding, index + 1, style)));
    if (investigations.length) {
      lines.push(`  ${style.bold('Worth a look')} (only you can tell whether these are safe):`);
      investigations.forEach((finding, index) =>
        lines.push(...findingLines(finding, changes.length + index + 1, style))
      );
    }
    if (stage.applied.length)
      lines.push(
        `  With the changes above: ${money(stage.afterUsd)} a month instead of ${money(stage.estimate.totalUsd)}.`
      );
    lines.push('');
  }

  const { totals, fee } = result;
  lines.push(style.bold('Totals'));
  lines.push(
    `  AWS: ${money(totals.beforeUsd)} a month now, ${money(totals.afterUsd)} with the changes applied together (${money(totals.savingUsd)} less).`
  );
  const band = (percentage: number) =>
    percentage ? `Flexible, ${percentage}%` : `Free, up to ${money(fee.freePlanLimitUsd)} a month`;
  lines.push(
    `  Stacktape fee, if these stacks were all the AWS spend Stacktape manages for you: ${money(fee.feeBeforeUsd)} now (${band(fee.feePercentageBefore)}), ${money(fee.feeAfterUsd)} after (${band(fee.feePercentageAfter)}).`
  );
  lines.push(`  Already paying that fee: you would pay ${money(fee.netSavingIfPayingUsd)} a month less in total.`);
  if (fee.netSavingIfStartingUsd >= 0) {
    lines.push(
      `  Not paying Stacktape yet: after the new fee, you would pay ${money(fee.netSavingIfStartingUsd)} a month less.`
    );
  } else {
    lines.push(
      `  Not paying Stacktape yet: the fee would be ${money(-fee.netSavingIfStartingUsd)} a month more than the AWS saving. You can apply these changes yourself with the open-source CLI for free.`
    );
  }
  lines.push('');
  const age = result.prices.asOf
    ? `, published ${result.prices.asOf.slice(0, 10)} (${priceAgeDays(result.prices.asOf, result.takenAt)})`
    : ', publication date unknown';
  lines.push(
    style.color(
      'gray',
      `Prices: ${result.prices.origin}${age}.${result.prices.problem ? ` ${result.prices.problem}` : ''}`
    )
  );
  for (const limit of result.limits) lines.push(style.color('gray', limit));
  return lines;
};

const priceAgeDays = (asOf: string, takenAt: string) => {
  // Calendar days in UTC: prices published yesterday evening are a day old this morning.
  const days = Math.max(0, Math.round((Date.parse(takenAt.slice(0, 10)) - Date.parse(asOf.slice(0, 10))) / 86_400_000));
  return days === 0 ? 'today' : days === 1 ? '1 day old' : `${days} days old`;
};

export const buildCostResult = ({
  region,
  takenAt,
  prices,
  metricReads,
  stages,
  fee
}: Omit<CostAgentResultV1, 'schemaVersion' | 'findingFormatVersion' | 'totals' | 'limits'>): CostAgentResultV1 => {
  const beforeUsd = cents(stages.reduce((sum, stage) => sum + stage.estimate.totalUsd, 0));
  const afterUsd = cents(stages.reduce((sum, stage) => sum + stage.afterUsd, 0));
  return {
    schemaVersion: COST_AGENT_SCHEMA_VERSION,
    findingFormatVersion: FINDING_FORMAT_VERSION,
    region,
    takenAt,
    prices,
    metricReads,
    stages,
    totals: { beforeUsd, afterUsd, savingUsd: cents(beforeUsd - afterUsd) },
    fee,
    limits: COST_LIMITS
  };
};
