import {
  displayResourceName,
  formatMonthlyDeltaUsd,
  formatMonthlyUsd,
  formatPricesDate,
  type PriceSummary
} from '@stacktape/pricing/summary';
import type { DeployPriceV1 } from './deploy-price';

const MAX_LISTED = 4;

const listed = (items: string[]) =>
  items.length > MAX_LISTED
    ? `${items.slice(0, MAX_LISTED).join(', ')} and ${items.length - MAX_LISTED} more`
    : items.join(', ');

const UNIT_NAMES: Record<string, string> = {
  'gb-mo': 'GB-month',
  gigabytesmonth: 'GB-month',
  gigabytes: 'GB',
  'lambda-gb-second': 'GB-second',
  'gb-seconds': 'GB-second',
  'acu-hr': 'ACU-hour',
  'lcu-hrs': 'LCU-hour',
  'nlcu-hrs': 'NLCU-hour',
  hr: 'hour',
  hrs: 'hour',
  hours: 'hour',
  request: 'request',
  requests: 'request',
  durableoperations: 'operation',
  writerequestunits: 'write request unit',
  readrequestunits: 'read request unit',
  alarms: 'alarm',
  '1 mau': 'monthly active user'
};

/** `0.40`, `0.023`, `1.11`, `0.0000167`: three significant digits, and cents shown as cents. */
const formatAmount = (value: number) => {
  const rounded = Number(value.toPrecision(3));
  // Never `3.4e-8`: write the zeros out.
  const text = rounded.toString().includes('e') ? rounded.toFixed(12).replace(/0+$/, '') : rounded.toString();
  return /^\d+\.\d$/.test(text) ? `${text}0` : text;
};

/** `$0.20 per 1M requests`, `$0.023 per GB-month`, `$0.0000167 per GB-second`. */
export const formatUnitPrice = ({ pricePerUnit, unit }: { pricePerUnit?: number; unit?: string }) => {
  if (pricePerUnit === undefined || !unit) return undefined;
  const name = UNIT_NAMES[unit.toLowerCase()] ?? unit;
  if (pricePerUnit > 0 && pricePerUnit < 0.001 && /request|operation|unit/.test(name)) {
    return `$${formatAmount(pricePerUnit * 1_000_000)} per 1M ${name}s`;
  }
  return `$${formatAmount(pricePerUnit)} per ${name}`;
};

const usageLine = (summary: PriceSummary) => {
  const byDescription = new Map<string, { resources: Set<string>; price?: string }>();
  for (const item of summary.usage) {
    const entry = byDescription.get(item.description) ?? { resources: new Set(), price: formatUnitPrice(item) };
    entry.resources.add(displayResourceName(item.resourceName));
    byDescription.set(item.description, entry);
  }
  return listed(
    [...byDescription.entries()].map(([description, { resources, price }]) =>
      price
        ? `${description} ${price} (${listed([...resources])})`
        : `${[...resources].join(', ')} (${description.replace(/\.$/, '').replace(/^./, (first) => first.toLowerCase())})`
    )
  );
};

/** The lines a deploy or `diff` prints. Four parts, never one bare total, and the age of the prices. */
export const formatDeployPrice = (price: DeployPriceV1): string[] => {
  if (!price.estimate || !price.prices) {
    return [`Cost estimate unavailable: ${price.problem ?? 'unknown problem'}.`];
  }
  const { estimate, prices, comparison } = price;
  const age = prices.ageDays > 7 ? `, ${prices.ageDays} days old` : '';
  const source =
    prices.source === 'bundled'
      ? `, bundled with this CLI${prices.downloadProblem ? ' because newer prices could not be downloaded' : ''}`
      : '';
  const lines = [
    `Monthly cost estimate at AWS list prices in ${estimate.region} as of ${formatPricesDate(prices.asOf)}${age}${source}:`
  ];
  const fixedResources = estimate.fixed.resources.map(
    ({ resourceName, monthlyUsd, upToMonthlyUsd }) =>
      `${displayResourceName(resourceName)} ${formatMonthlyUsd(monthlyUsd)}${upToMonthlyUsd ? ` (up to ${formatMonthlyUsd(upToMonthlyUsd)} at its configured maximum)` : ''}`
  );
  lines.push(
    `  Fixed: ${formatMonthlyUsd(estimate.fixed.monthlyUsd)}${fixedResources.length ? ` · ${listed(fixedResources)}` : ''}`
  );
  if (comparison) {
    const { change, deployedVersion } = comparison;
    const changes = change.changedResources.map(
      ({ resourceName, beforeUsd, afterUsd }) =>
        `${displayResourceName(resourceName)} ${formatMonthlyUsd(beforeUsd)} → ${formatMonthlyUsd(afterUsd)}`
    );
    const usageChanges = [
      ...change.usageAdded.map(({ resourceName }) => `${displayResourceName(resourceName)} adds usage charges`),
      ...change.usageRemoved.map(
        ({ resourceName }) => `${displayResourceName(resourceName)} no longer has usage charges`
      )
    ];
    const uniqueUsageChanges = [...new Set(usageChanges)];
    lines.push(
      `  Change from the deployed version ${deployedVersion}: ${formatMonthlyDeltaUsd(change.fixedDeltaUsd)} fixed${
        changes.length || uniqueUsageChanges.length ? ` · ${listed([...changes, ...uniqueUsageChanges])}` : ''
      }${change.notCompared.length ? ` (not compared: ${change.notCompared.map(displayResourceName).join(', ')})` : ''}`
    );
  } else if (price.noComparisonReason) {
    lines.push(`  No comparison with the deployed version: ${price.noComparisonReason}`);
  }
  if (estimate.usage.length) lines.push(`  Billed per use: ${usageLine(estimate)}`);
  if (estimate.thirdParty.length) {
    lines.push(
      `  Billed by others: ${listed(
        estimate.thirdParty.map(
          ({ resourceName, vendor, monthlyUsd, pricePerUnit, unit }) =>
            `${resourceName} (${vendor}, ${monthlyUsd !== undefined ? formatMonthlyUsd(monthlyUsd) : (formatUnitPrice({ pricePerUnit, unit }) ?? 'usage-based')})`
        )
      )}`
    );
  }
  if (estimate.unpriced.length) {
    lines.push(
      `  Not priced: ${listed(estimate.unpriced.map(({ resourceName, reason }) => `${displayResourceName(resourceName)} (${reason.replace(/\.$/, '')})`))}`
    );
  }
  return lines;
};
