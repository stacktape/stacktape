import type { ChangeFinding, CostLine, Finding } from '@stacktape/cost/findings';
import type { StackPricingEstimate } from '@stacktape/pricing/estimator';

/**
 * One basis for every amount of a stage. The stage's cost now is the deploy estimate of its deployed config; a saving
 * is computed on the scan's cost lines of what is deployed. The two agree only when what is deployed matches the config
 * (the same task size and count, instance class, storage) and both use the same month. This module checks that per
 * resource, and every finding goes through `alignFindings` before it is shown or added up.
 */

/** The estimator's key for the stack's NAT, which the scan's NAT lines belong to. */
const NAT_KEY = 'vpc nat';
/** Products whose amount the config fixes and a deployed resource can drift from: sizes, counts, classes, storage. */
const SIZED_PRODUCT = /^(ECS-cpu-|ECS-memory-|EC2-instance-|RDS-|VPC-nat-gateway$)/;
/** Amounts closer than this are the same: both sides price the same quantities with the same snapshot. */
const toleranceFor = (amount: number) => 0.01 + amount * 0.001;

const lineCostUsd = (line: CostLine) => line.quantityPerMonth * line.unitPriceUsd;

/** The deploy estimate's resource a scan line belongs to. */
export const estimateKeyOf = (line: CostLine) =>
  line.resourceName ?? (line.id.startsWith('nat') ? NAT_KEY : `(${line.label})`);

/** The deploy estimate's fixed monthly amounts, unrounded, per resource and price product. */
export type EstimateBasis = Map<string, Map<string, number>>;

/** Fixed products (flat, with a monthly price), as the price summary counts them, but without rounding. */
export const estimateBasis = (estimate: StackPricingEstimate): EstimateBasis => {
  const basis: EstimateBasis = new Map();
  for (const [resourceName, resource] of Object.entries(estimate.resourcesBreakdown)) {
    const products = new Map<string, number>();
    for (const product of resource.priceInfo.costBreakdown) {
      if (product.unsupportedProduct || product.priceModel !== 'flat' || typeof product.pricePerMonth !== 'number')
        continue;
      products.set(product.name, (products.get(product.name) ?? 0) + product.pricePerMonth);
    }
    basis.set(resourceName, products);
  }
  return basis;
};

const sum = (values: Iterable<number>) => [...values].reduce((total, value) => total + value, 0);

/** The stage's fixed monthly amount from the deploy estimate, unrounded, so stages add up before one rounding. */
export const exactFixedMonthlyUsd = (basis: EstimateBasis) =>
  sum([...basis.values()].map((products) => sum(products.values())));

/**
 * Resources whose deployed size differs from what their config prices, with the products that differ: storage that
 * grew, a class or a task count changed outside the config. Their estimate is unknown, and no saving on them is shown.
 */
export const driftedResources = (lines: CostLine[], basis: EstimateBasis): Map<string, string[]> => {
  const deployed = new Map<string, Map<string, number>>();
  for (const line of lines) {
    if (!line.billsWithZeroTraffic || !SIZED_PRODUCT.test(line.productName)) continue;
    const key = estimateKeyOf(line);
    const products = deployed.get(key) ?? new Map<string, number>();
    products.set(line.productName, (products.get(line.productName) ?? 0) + lineCostUsd(line));
    deployed.set(key, products);
  }
  const drifted = new Map<string, string[]>();
  for (const [key, products] of deployed) {
    const estimated = basis.get(key);
    const differing = [...products].filter(([product, amount]) => {
      const configured = estimated?.get(product) ?? 0;
      return Math.abs(amount - configured) > toleranceFor(Math.max(amount, configured));
    });
    if (differing.length)
      drifted.set(
        key,
        differing.map(([product]) => product)
      );
  }
  return drifted;
};

const withheld = (finding: ChangeFinding, reason: string): ChangeFinding => ({
  ...finding,
  monthlySavingUsd: null,
  effects: [],
  warnings: [...finding.warnings, reason]
});

/**
 * Every finding, with its saving kept only when it is on the same basis as the cost now and no larger than what it
 * changes costs now. With no deploy estimate (`basis` null) the cost now is the scan's own pricing of what is deployed.
 */
export const alignFindings = ({
  findings,
  lines,
  basis,
  drifted
}: {
  findings: Finding[];
  lines: CostLine[];
  basis: EstimateBasis | null;
  drifted: Map<string, string[]>;
}): Finding[] => {
  const costNow = (key: string) => {
    const usage = sum(
      lines.filter((line) => estimateKeyOf(line) === key && !line.billsWithZeroTraffic).map(lineCostUsd)
    );
    if (!basis) return sum(lines.filter((line) => estimateKeyOf(line) === key).map(lineCostUsd));
    return sum(basis.get(key)?.values() ?? []) + usage;
  };
  return findings.map((finding) => {
    if (finding.kind !== 'change' || finding.monthlySavingUsd === null) return finding;
    const touched = new Set(
      finding.effects.flatMap((effect) => {
        if (effect.kind === 'add-line') return [];
        const line = lines.find((candidate) => candidate.id === effect.lineId);
        return line ? [estimateKeyOf(line)] : [];
      })
    );
    const differing = [...touched].filter((key) => drifted.has(key));
    if (differing.length) {
      return withheld(
        finding,
        `No saving is shown: ${differing.join(', ')} as deployed differs from its config, so what it costs now is not known.`
      );
    }
    const now = sum([...touched].map(costNow));
    if (finding.monthlySavingUsd > now + toleranceFor(now)) {
      return withheld(finding, 'No saving is shown: it would be more than what the change affects costs now.');
    }
    return finding;
  });
};
