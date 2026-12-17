/**
 * What the Review step says about money: the order resources are listed in, what each one's price is made of, and
 * what each option of a setting would cost. Plain functions over the estimate the CLI sends, so the words and the
 * arithmetic are tested without a browser.
 */

import type { ResourceSetting, SettingValue } from '@stacktape/config-inference/compose/resource-settings';
import { generatedSecrets } from '@stacktape/config-inference/compose/required-secrets';
import { workingYamlOf } from '../config-resources';
import type { CostLine, WizardState } from '../session';

type Price = NonNullable<NonNullable<WizardState['composition']>['price']>;

/**
 * An amount of the estimate, the same on every screen: "$14", "$4", "$1,204" in whole dollars, and "$0.40" for what
 * costs under a dollar. An estimate is not exact to the cent, and whole dollars side by side can be compared.
 */
export const money = (amount: number): string => {
  if (Math.abs(amount) >= 0.995) return `$${Math.round(amount).toLocaleString('en-US')}`;
  return amount === 0 ? '$0' : `$${amount.toFixed(2)}`;
};

/**
 * A month's total as Review shows it: "About $32", "From about $6". Its prices are for the region the file starts with,
 * and the region is chosen a step later.
 */
export const roughly = (totalText: string): string =>
  totalText.startsWith('From ') ? totalText.replace('From ', 'From about ') : `About ${totalText}`;

/** A price that is compared in cents: what a million requests cost at each memory size. */
export const exactMoney = (amount: number): string =>
  Math.abs(amount) >= 100 ? `$${Math.round(amount).toLocaleString('en-US')}` : `$${amount.toFixed(2)}`;

/** "+$12/mo", "−$4/mo", or undefined for a difference too small to mention. */
export const monthlyDelta = (delta: number): string | undefined =>
  Math.abs(delta) < 0.5 ? undefined : `${delta > 0 ? '+' : '−'}${money(Math.abs(delta))}/mo`;

/** The amount a row shows for a resource, as a number: what `money` prints, so a sum of rows can be made of it. */
const shownAmount = (amount: number): number => (Math.abs(amount) >= 0.995 ? Math.round(amount) : amount);

/**
 * The month's fixed total as every screen shows it: the sum of the resources' amounts as their rows show them, so a
 * reader who adds up the rows gets the total. Undefined while there is no estimate.
 */
export const monthlyTotal = (price: Price | undefined): number | undefined => {
  if (price?.flatMonthly === undefined) return undefined;
  const amounts = Object.values(price.resourceFlat ?? {});
  return amounts.length === 0 ? price.flatMonthly : amounts.reduce((sum, amount) => sum + shownAmount(amount), 0);
};

/**
 * A resource's fixed lines in whole dollars that add up to the amount its row shows (the largest remainders are
 * rounded up). With a line under a dollar the lines keep their cents instead, as a bill prints them. One text per
 * line, empty for a line billed by use.
 */
export const breakdownAmounts = (lines: readonly CostLine[], rowAmount: number | undefined): string[] => {
  const fixed = lines.map((line) => line.monthly);
  const amounts = fixed.filter((amount): amount is number => amount !== undefined);
  if (rowAmount === undefined || amounts.some((amount) => amount > 0 && amount < 1)) {
    return fixed.map((amount) => (amount === undefined ? '' : `$${amount.toFixed(2)}`));
  }
  const whole = amounts.map((amount) => Math.floor(amount));
  let left = Math.round(rowAmount) - whole.reduce((sum, amount) => sum + amount, 0);
  const byRemainder = amounts
    .map((amount, index) => ({ index, remainder: amount - Math.floor(amount) }))
    .toSorted((a, b) => b.remainder - a.remainder);
  for (const { index } of byRemainder) {
    if (left <= 0) break;
    whole[index] = whole[index]! + 1;
    left -= 1;
  }
  let next = 0;
  return fixed.map((amount) => {
    if (amount === undefined) return '';
    const text = money(whole[next]!);
    next += 1;
    return text;
  });
};

/** A rate as a person reads it: whole cents keep two places ("$0.20"), a third only when it says something ("$0.023"). */
const rateText = (rate: number): string => {
  if (rate >= 1) return `$${rate.toFixed(2).replace(/\.00$/, '')}`;
  if (rate >= 0.01) return `$${rate.toFixed(3).replace(/(\.\d\d)0$/, '$1')}`;
  return `$${Number(rate.toPrecision(3))}`;
};

/** A usage rate in the unit people quote it in: "$0.20 per 1M requests", "$0.023 per GB-month". */
export const usageRate = (line: Pick<CostLine, 'rate' | 'unit'>): string | undefined => {
  if (line.rate === undefined) return undefined;
  const unit = (line.unit ?? '').trim();
  const lower = unit.toLowerCase();
  const scaled = rateText;
  // One request is priced in millionths of a dollar; nobody reads that.
  if (lower === 'requests' || lower === 'request') return `${scaled(line.rate * 1_000_000)} per 1M requests`;
  if (lower === 'gb-mo' || lower === 'gb-month') return `${scaled(line.rate)} per GB-month`;
  if (lower.includes('gb-second')) return `${scaled(line.rate)} per GB-second`;
  if (lower === 'hrs' || lower === 'hours') return `${scaled(line.rate)} per hour`;
  return unit === '' ? scaled(line.rate) : `${scaled(line.rate)} per ${unit}`;
};

const quantityOf = (line: CostLine): number | undefined =>
  line.quantity === undefined || line.quantity === 1 ? undefined : line.quantity;

/**
 * A product of a resource's price in words: "Instance db.t4g.micro", "Storage · 20 GB", "Requests". Unknown products
 * keep the estimator's name with its dashes taken out.
 */
export const costLineLabel = (line: CostLine): string => {
  const { name } = line;
  const quantity = quantityOf(line);
  const rds = /^RDS-instance-(.+)-[a-z0-9-]+$/.exec(name);
  if (rds !== null)
    return `Instance ${rds[1]}${quantity === 2 ? ' + standby' : quantity === undefined ? '' : ` × ${quantity}`}`;
  if (name.startsWith('RDS-gp2-storage') || name.startsWith('RDS-gp3-storage')) {
    return `Storage${line.quantity === undefined ? '' : ` · ${Number(line.quantity.toFixed(1))} GB`}`;
  }
  if (name.startsWith('RDS-serverless')) return 'Serverless capacity';
  if (name === 'EC2-public-ip') return 'Public IPv4 address';
  const ec2 = /^EC2-instance-(.+?)-(Linux|Windows)$/.exec(name);
  if (ec2 !== null) return `Server ${ec2[1]}`;
  if (name.startsWith('ECS-cpu'))
    return `CPU${line.quantity === undefined ? '' : ` · ${Number(line.quantity.toFixed(2))} vCPU`}`;
  if (name.startsWith('ECS-memory')) {
    return `Memory${line.quantity === undefined ? '' : ` · ${Number(line.quantity.toFixed(2))} GB`}`;
  }
  if (name === 'ECS-storage') return 'Temporary disk';
  const cache = /^ElastiCache-instance-(.+)$/.exec(name);
  if (cache !== null) return `Node ${cache[1]}${quantity === undefined ? '' : ` × ${quantity}`}`;
  if (name === 'ElastiCache-serverless') return 'Serverless cache';
  if (name === 'Lambda-execution-time' || name === 'Lambda-edge-execution-time') return 'Compute time';
  if (name === 'Lambda-price-per-request' || name === 'Lambda-edge-price-per-request') return 'Requests';
  if (name === 'Lambda-price-for-storage') return 'Extra temporary disk';
  if (name.startsWith('CloudFront')) return 'CDN requests';
  if (name === 'S3-storage') return 'File storage';
  if (name === 'S3-put-requests') return 'Uploads';
  if (name === 'S3-get-requests') return 'Downloads';
  if (name === 'ApiGateway-http-api-requests') return 'API requests';
  if (name === 'EFS-storage') return 'Disk storage';
  if (name.startsWith('EFS-elastic')) return 'Disk reads and writes';
  if (name === 'VPC-nat-gateway') return 'NAT gateway';
  if (name.startsWith('EC2-load-balancer-lcu')) return 'Load balancer capacity';
  if (name.startsWith('EC2-load-balancer')) return 'Load balancer';
  if (name.startsWith('DynamoDB')) return name.replace(/^DynamoDB-/, 'Table ').replaceAll('-', ' ');
  return name.replaceAll('-', ' ');
};

/**
 * Each line with a key for a list: its product name, numbered when a resource lists one product twice (a read
 * replica's storage beside the primary's).
 */
export const keyedLines = (lines: readonly CostLine[]): Array<{ line: CostLine; key: string }> => {
  const seen = new Map<string, number>();
  return lines.map((line) => {
    const count = seen.get(line.name) ?? 0;
    seen.set(line.name, count + 1);
    return { line, key: count === 0 ? line.name : `${line.name}#${count}` };
  });
};

/** A resource's lines, the fixed ones first, largest first, then what is billed by use. */
export const costLinesOf = (price: Price | undefined, resourceName: string): CostLine[] =>
  [...(price?.lines?.[resourceName] ?? [])].toSorted((a, b) => {
    if ((a.monthly !== undefined) !== (b.monthly !== undefined)) return a.monthly === undefined ? 1 : -1;
    return (b.monthly ?? 0) - (a.monthly ?? 0);
  });

/** Whether any part of the resource is billed by use (requests, storage that grows). */
export const billedByUse = (price: Price | undefined, resourceName: string): boolean =>
  (price?.lines?.[resourceName] ?? []).some((line) => line.priceModel === 'pay-per-use');

/**
 * A resource's price in the words every screen uses: "$28/mo", "Pay per use", "Free"; `usage` when part of it is
 * billed by use on top of the amount. Undefined while there is no estimate, or none for this resource.
 */
export const resourcePrice = (
  price: Price | undefined,
  resourceName: string
): { text: string; amount?: number; usage: boolean } | undefined => {
  const amount = price?.resourceFlat?.[resourceName];
  if (amount === undefined) return undefined;
  const usage = billedByUse(price, resourceName);
  if (amount === 0) return { text: usage ? 'Pay per use' : 'Free', usage: false };
  return { text: `${money(amount)}/mo`, amount, usage };
};

/** What an option of a priced setting costs, as the setting shows it beside the option. */
export type OptionPrice =
  /** A size list shows each size's own monthly amount. */
  | { kind: 'amount'; text: string; amount: number }
  /** Any other choice shows what it changes the stack's total by. */
  | { kind: 'delta'; text: string };

export const optionPrice = (
  price: Price | undefined,
  resourceName: string,
  setting: Pick<ResourceSetting, 'id' | 'control' | 'value'>,
  value: SettingValue
): OptionPrice | undefined => {
  const prices = price?.settings?.[resourceName]?.[setting.id];
  const option = prices?.[String(value)];
  if (option === undefined) return undefined;
  if (setting.control === 'size') {
    return option.resource === undefined
      ? undefined
      : { kind: 'amount', amount: option.resource, text: `${money(option.resource)}/mo` };
  }
  if (value === setting.value) return undefined;
  const current = prices?.[String(setting.value)]?.total ?? price?.flatMonthly;
  if (option.total === undefined || current === undefined) return undefined;
  const text = monthlyDelta(option.total - current);
  return text === undefined ? undefined : { kind: 'delta', text };
};

/**
 * What a million requests to a function-backed resource cost at a given memory, at 100 ms each: the compute rate
 * scaled by memory plus the request rate. Undefined without the two rates.
 */
export const perMillionRequests = (lines: readonly CostLine[], memoryMb: number): number | undefined => {
  const compute = lines.find((line) => line.name.endsWith('execution-time'))?.rate;
  const requests = lines.find((line) => line.name.endsWith('price-per-request'));
  if (compute === undefined || requests?.rate === undefined) return undefined;
  const requestRate = /^1M/i.test(requests.unit ?? '') ? requests.rate : requests.rate * 1_000_000;
  return 1_000_000 * 0.1 * (memoryMb / 1024) * compute + requestRate;
};

/**
 * What the stack would cost a month at a few traffic levels: the fixed amount plus what that many requests are billed
 * at, for every resource priced per request (a function's compute and requests at 100 ms each, a CDN's requests, an
 * API's requests). Undefined when nothing is billed per request. Data transfer is left out, and the page says so.
 */
export const trafficExamples = (
  price: Price | undefined,
  resources: ReadonlyArray<{ name: string; memoryMb?: number }>,
  {
    levels = [100_000, 1_000_000, 10_000_000],
    fixed: stated
  }: {
    levels?: readonly number[];
    /** The fixed amount the page states as its total (with the secrets), so the examples start from that number. */
    fixed?: number | undefined;
  } = {}
): Array<{ requests: number; total: number }> | undefined => {
  if (price?.flatMonthly === undefined) return undefined;
  let perMillion = 0;
  for (const { name, memoryMb } of resources) {
    const lines = price.lines?.[name] ?? [];
    const lambda = perMillionRequests(lines, memoryMb ?? 1024);
    if (lambda !== undefined) perMillion += lambda;
    for (const line of lines) {
      if (line.rate === undefined) continue;
      const unit = (line.unit ?? '').toLowerCase();
      if (/^cloudfront/i.test(line.name))
        perMillion += unit.startsWith('10k') ? line.rate * 100 : line.rate * 1_000_000;
      if (line.name === 'ApiGateway-http-api-requests')
        perMillion += unit.startsWith('1m') ? line.rate : line.rate * 1_000_000;
    }
  }
  if (perMillion === 0) return undefined;
  const fixed = stated ?? monthlyTotal(price) ?? price.flatMonthly;
  return levels.map((requests) => ({ requests, total: fixed + (perMillion * requests) / 1_000_000 }));
};

/** "100K", "1M", "10M". */
export const requestCount = (requests: number): string =>
  requests >= 1_000_000 ? `${requests / 1_000_000}M` : `${requests / 1000}K`;

// ── The estimate as every screen states it ──────────────────────────────────────────────────────

/** What AWS Secrets Manager charges for one stored secret a month. Every `$Secret(...)` in the file is one. */
export const SECRET_MONTHLY = 0.4;

/** The names of the secrets a configuration reads, each once: `$Secret('stripe_key')` and `$Secret("db.password")`. */
export const secretNamesIn = (configText: string | undefined): string[] => [
  ...new Set([...(configText ?? '').matchAll(/\$Secret\(\s*['"]([^'"]+)['"]\s*\)/g)].map((match) => match[1]!))
];

/** The secrets this session's file reads, each stored in AWS once the app is deployed. */
export const storedSecretsOf = (state: WizardState): string[] =>
  secretNamesIn(workingYamlOf(state) ?? state.composition?.configText?.yaml);

/** Under "3 secrets", on Deploy: the ones nobody is asked for. */
export const secretsDetail = ({ count, generated }: { count: number; generated: number }): string => {
  if (generated === 0) return 'AWS Secrets Manager';
  if (generated === 1) return count === 1 ? 'Database password' : 'Includes database password';
  return count === generated ? 'Database passwords' : `Includes ${generated} database passwords`;
};

export type Estimate = {
  /** The fixed monthly amount: the resources' amounts as their rows show them, plus the secrets. */
  total: number;
  /** "$62", or "From $6" when a resource in the file has no price. */
  totalText: string;
  /** Something is billed by use on top. */
  usage: boolean;
  /** "$3": the same total for a month the stage sleeps through. Absent when it could not sleep. */
  asleepText?: string;
  /** Resources the file declares that have no price: the total is then a lower bound. */
  unpriced: string[];
  /** The stored secrets and what they cost together, when the file reads any; `generated`: the database passwords. */
  secrets?: { count: number; generated: number; monthly: number; text: string };
  /** What the total holds that is no resource of the file: parts the whole stack shares. A row each. */
  shared: Array<{ key: string; label: string; detail: string; about: string; text: string }>;
  region: string;
};

/**
 * The month's estimate for this session's file, the one statement of it for Review, the bottom bar, the Deploy
 * summary and Live: the total a reader gets by adding up the rows, the secrets as a row of their own, and whether a
 * resource is missing from it. Undefined while there is no estimate.
 */
/**
 * The estimator's amounts that belong to the stack, not to one resource. They are part of the total, so each is a row
 * of the list: a reader who adds up the rows gets the total.
 */
const SHARED_PARTS: Readonly<Record<string, { label: string; detail: string; about: string }>> = {
  'service discovery': {
    label: 'Service discovery',
    detail: 'AWS Cloud Map',
    about:
      'This lets your services call each other by name in the private network. AWS bills one private DNS zone for the whole stack.'
  },
  'vpc nat': {
    label: 'NAT',
    detail: 'Outbound internet access',
    about: 'This lets resources in the private network reach the internet. You pay for it once per stack.'
  }
};

export const estimateOf = (state: WizardState, resourceNames?: readonly string[]): Estimate | undefined => {
  const price = state.composition?.price;
  const resources = monthlyTotal(price);
  if (price === undefined || resources === undefined) return undefined;
  // Without the caller's list: what the composition has and what the estimator was asked to price (a hand-edited file).
  const names =
    resourceNames ??
    [...new Set([...Object.keys(state.composition?.resources ?? {}), ...Object.keys(price.byResource)])].filter(
      (name) => SHARED_PARTS[name] === undefined
    );
  // The estimator leaves a resource out of `resourceFlat` when it cannot price its fixed part.
  const unpriced = names.filter((name) => price.resourceFlat?.[name] === undefined);
  const secretNames = storedSecretsOf(state);
  const count = secretNames.length;
  const passwords = generatedSecrets(state.composition?.resources ?? {});
  const generated = secretNames.filter((name) => passwords.includes(name.split('.')[0]!)).length;
  const secretsMonthly = count * SECRET_MONTHLY;
  // The secrets' row shows its amount rounded like any other row: the total is made of what the rows show.
  const total = resources + shownAmount(secretsMonthly);
  const asleep = price.sleep && monthlyTotal({ ...price, resourceFlat: price.sleep.resourceFlat });
  const from = unpriced.length > 0 ? 'From ' : '';
  return {
    total,
    totalText: `${from}${money(total)}`,
    ...(asleep === undefined ? {} : { asleepText: `${from}${money(asleep + shownAmount(secretsMonthly))}` }),
    usage: names.some((name) => billedByUse(price, name)),
    unpriced,
    ...(count === 0
      ? {}
      : { secrets: { count, generated, monthly: secretsMonthly, text: `${money(secretsMonthly)}/mo` } }),
    shared: Object.entries(price.resourceFlat ?? {}).flatMap(([key, amount]) => {
      const part = SHARED_PARTS[key];
      return part === undefined || names.includes(key) || amount === 0
        ? []
        : [{ key, ...part, text: `${money(amount)}/mo` }];
    }),
    region: price.region
  };
};

// ── The order of the bill ───────────────────────────────────────────────────────────────────────

/**
 * The resources of the bill in order: dearest first as they were when first priced, and from then on each where it
 * is, so changing a setting never moves the line being changed. A resource added later goes before the first one that
 * costs less. Resources without a price come last, in the order given.
 */
export const billOrder = (
  names: readonly string[],
  priceOf: (name: string) => number | undefined,
  /** The order last returned for resources that had a price. */
  previous: readonly string[]
): { order: string[]; priced: string[] } => {
  const priced = previous.filter((name) => names.includes(name));
  for (const name of names) {
    const cost = priceOf(name);
    if (cost === undefined || priced.includes(name)) continue;
    const before = priced.findIndex((other) => (priceOf(other) ?? 0) < cost);
    priced.splice(before === -1 ? priced.length : before, 0, name);
  }
  return { order: [...priced, ...names.filter((name) => !priced.includes(name))], priced };
};
