import {
  describeUsageChanges,
  displayResourceName,
  formatFixedTotal,
  formatMonthlyDeltaUsd,
  formatMonthlyUsd,
  formatPricesDate,
  type PriceComparison,
  type PriceSummary
} from '@stacktape/pricing/summary';
import type { DeployPriceV1 } from './deploy-price';
import { SUGGESTED_AWAKE_HOURS } from './estimate';

const UNIT_NAMES: Record<string, string> = {
  'gb-mo': 'GB-month',
  gigabytesmonth: 'GB-month',
  gigabytes: 'GB',
  'gb-hours': 'GB-hour',
  'lambda-gb-second': 'GB-second',
  'gb-seconds': 'GB-second',
  'acu-hr': 'ACU-hour',
  'lcu-hrs': 'LCU-hour',
  'nlcu-hrs': 'NLCU-hour',
  'mibps-mo': 'MiB/s-month',
  'piops-mo': 'IOPS-month',
  hr: 'hour',
  hrs: 'hour',
  hours: 'hour',
  month: 'month',
  request: 'request',
  requests: 'request',
  ios: 'I/O request',
  durableoperations: 'operation',
  elasticacheprocessingunit: 'processing unit',
  '64k-chunks': 'event (64 KB)',
  writerequestunits: 'write request unit',
  readrequestunits: 'read request unit',
  readcapacityunit: 'read capacity unit',
  alarms: 'alarm metric'
};

/** `0.40`, `0.023`, `1.11`, `5.00`, `0.0000167`: three significant digits, whole cents, never `3.4e-8`. */
const formatAmount = (value: number) => {
  const rounded = Number(value.toPrecision(3));
  const text = rounded.toString().includes('e') ? rounded.toFixed(12).replace(/0+$/, '') : rounded.toString();
  return /^\d+$/.test(text) ? `${text}.00` : /^\d+\.\d$/.test(text) ? `${text}0` : text;
};

/** `$0.20 per 1M requests`, `$0.023 per GB-month`, `$0.0000167 per GB-second`. */
export const formatUnitPrice = ({ pricePerUnit, unit }: { pricePerUnit?: number; unit?: string }) => {
  if (pricePerUnit === undefined || !unit) return undefined;
  const name = UNIT_NAMES[unit.toLowerCase()] ?? unit;
  // Counted things with tiny rates read better per million; data and time units keep their own unit.
  if (pricePerUnit > 0 && pricePerUnit < 0.001 && !/gb|second|hour|month/i.test(name)) {
    const plural = name.endsWith(')') ? name.replace(/^(\S+)/, '$1s') : `${name}s`;
    return `$${formatAmount(pricePerUnit * 1_000_000)} per 1M ${plural}`;
  }
  return `$${formatAmount(pricePerUnit)} per ${name}`;
};

const names = (resourceNames: Iterable<string>) => [...new Set(resourceNames)].map(displayResourceName).join(', ');

/** One line per meter: the same description, rate and unit across resources is listed once with every resource. */
const usageLines = (usage: PriceSummary['usage']) => {
  const groups = new Map<string, { description: string; price?: string; resources: string[] }>();
  for (const line of usage) {
    const price = formatUnitPrice(line);
    const key = [line.description, line.pricePerUnit ?? '', line.unit ?? ''].join('\u0000');
    const group = groups.get(key) ?? { description: line.description, price, resources: [] };
    group.resources.push(line.resourceName);
    groups.set(key, group);
  }
  return [...groups.values()].map(
    ({ description, price, resources }) => `    ${description}${price ? `: ${price}` : ''} (${names(resources)})`
  );
};

const changeLines = (change: PriceComparison) => [
  ...change.changedResources.map(({ resourceName, beforeUsd, afterUsd, beforeUpToUsd, afterUpToUsd }) => {
    // Only for a resource with a scaling maximum on either side; otherwise the maximum is the fixed amount.
    const scaling =
      (beforeUpToUsd !== undefined || afterUpToUsd !== undefined) &&
      (beforeUpToUsd ?? beforeUsd) !== (afterUpToUsd ?? afterUsd)
        ? `, at the configured maximum ${formatMonthlyUsd(beforeUpToUsd ?? beforeUsd)} → ${formatMonthlyUsd(afterUpToUsd ?? afterUsd)}`
        : '';
    return `    ${displayResourceName(resourceName)} ${formatMonthlyUsd(beforeUsd)} → ${formatMonthlyUsd(afterUsd)}${scaling}`;
  }),
  ...change.usageAdded.map(
    (line) =>
      `    ${displayResourceName(line.resourceName)} now billed per use: ${line.description}${formatUnitPrice(line) ? ` ${formatUnitPrice(line)}` : ''}`
  ),
  ...change.usageRemoved.map(
    (line) => `    ${displayResourceName(line.resourceName)} no longer billed per use: ${line.description}`
  ),
  ...describeUsageChanges(change).map((sentence) => `    ${sentence}`),
  ...change.thirdPartyAdded.map(
    ({ resourceName, vendor }) => `    ${displayResourceName(resourceName)} is now billed by ${vendor}`
  ),
  ...change.thirdPartyRemoved.map(
    ({ resourceName, vendor }) => `    ${displayResourceName(resourceName)} is no longer billed by ${vendor}`
  ),
  ...(change.notCompared.length ? [`    Not compared (no fixed price): ${names(change.notCompared)}`] : [])
];

export const SLEEPING_STAGES_DOCS_URL = 'https://docs.stacktape.com/managing-costs/sleeping-stages/';

/** The tip under a deploy's estimate for a non-production stage that runs all day. */
export const formatSleepSuggestion = ({
  stage,
  alwaysAwakeMonthlyUsd,
  asleepMonthlyUsd
}: NonNullable<DeployPriceV1['sleepSuggestion']>) =>
  `Tip: ${stage} runs all day. If it slept outside Mon–Fri ${SUGGESTED_AWAKE_HOURS.from}–${SUGGESTED_AWAKE_HOURS.to} ${SUGGESTED_AWAKE_HOURS.timezone}, its fixed cost would be about ${formatMonthlyUsd(asleepMonthlyUsd)} instead of ${formatMonthlyUsd(alwaysAwakeMonthlyUsd)}. See ${SLEEPING_STAGES_DOCS_URL}. To hide this tip, set \`stackConfig.sleep: false\`.`;

/** The lines a deploy or `diff` prints. Four parts, never one bare total, and the age of the prices. */
export const formatDeployPrice = (price: DeployPriceV1): string[] => {
  if (!price.estimate || !price.prices) {
    return [`Could not estimate the price: ${(price.problem ?? 'unknown problem').replace(/\.$/, '')}.`];
  }
  const { estimate, prices, comparison } = price;
  const age = prices.ageDays > 7 ? `, ${prices.ageDays} days old` : '';
  const source =
    prices.source === 'bundled'
      ? `, bundled with this CLI${prices.downloadProblem ? ' because newer prices could not be downloaded' : ''}`
      : '';
  const lines = [
    `Monthly cost estimate at AWS list prices in ${estimate.region} as of ${formatPricesDate(prices.asOf)}${age}${source}:`,
    `  Fixed: ${formatFixedTotal(estimate)}`,
    ...estimate.fixed.resources.map(
      ({ resourceName, monthlyUsd, upToMonthlyUsd }) =>
        `    ${displayResourceName(resourceName)} ${formatMonthlyUsd(monthlyUsd)}${upToMonthlyUsd ? ` (up to ${formatMonthlyUsd(upToMonthlyUsd)} at its configured maximum)` : ''}`
    )
  ];
  if (comparison) {
    lines.push(
      `  Change from the deployed version ${comparison.deployedVersion}: ${formatMonthlyDeltaUsd(comparison.change.fixedDeltaUsd)} fixed`,
      ...changeLines(comparison.change)
    );
  } else if (price.noComparisonReason) {
    lines.push(`  No comparison with the deployed version: ${price.noComparisonReason}`);
  }
  if (estimate.usage.length) lines.push('  Billed per use:', ...usageLines(estimate.usage));
  if (estimate.thirdParty.length) {
    lines.push(
      '  Billed by others (not priced; see their pricing):',
      ...estimate.thirdParty.map(
        ({ resourceName, vendor, description }) => `    ${displayResourceName(resourceName)}: ${vendor}, ${description}`
      )
    );
  }
  if (estimate.unpriced.length) {
    lines.push(
      '  Not priced:',
      ...estimate.unpriced.map(
        ({ resourceName, reason }) => `    ${displayResourceName(resourceName)}: ${reason.replace(/\.$/, '')}`
      )
    );
  }
  if (estimate.notes.length) {
    lines.push(
      '  Notes:',
      ...estimate.notes.map(({ resourceName, note }) => `    ${displayResourceName(resourceName)}: ${note}`)
    );
  }
  if (price.sleepSuggestion) lines.push(formatSleepSuggestion(price.sleepSuggestion));
  return lines;
};
