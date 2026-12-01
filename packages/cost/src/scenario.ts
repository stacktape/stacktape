import { lineCostUsd, stageCostLines } from './cost-lines';
import type { ChangeFinding, CostEffect, CostLine, Finding } from './findings';
import type { StageSnapshot } from './snapshot';

export type StageCost = {
  /**
   * Everything priced, per month at list prices. A subtotal: what the scan does not price is in `notPriced`, and while
   * `complete` is false a priced resource is missing too.
   */
  totalUsd: number;
  /** Every resource the scan prices had a price. False means the stage's cost is unknown, not lower. */
  complete: boolean;
  /** Running capacity and stored data: what bills with zero traffic. */
  zeroTrafficUsd: number;
  /** Observed usage projected over a month. */
  dependsOnUseUsd: number;
  lines: CostLine[];
  /** What could not be priced, in plain words. None of it is in the totals. */
  notPriced: string[];
  /** Price products the snapshot had no price for. */
  missingPrices: string[];
};

/** What repricing reads of a finding. */
export type ScenarioFinding =
  | Pick<ChangeFinding, 'kind' | 'key' | 'monthlySavingUsd' | 'effects' | 'alternativeGroup'>
  | (Pick<Finding, 'kind' | 'key'> & { kind: 'investigate' });

export type StageScenario = {
  before: StageCost;
  after: StageCost;
  /** Keys of the findings the "after" includes, largest saving first. */
  applied: string[];
  /** Findings left out, with the reason. */
  skipped: Array<{ key: string; reason: 'alternative' | 'conflict' | 'no-saving' | 'investigation' }>;
};

const summarize = (
  lines: CostLine[],
  { notPriced, missingPrices }: Pick<StageCost, 'notPriced' | 'missingPrices'>
): StageCost => {
  let zeroTrafficUsd = 0;
  let dependsOnUseUsd = 0;
  for (const line of lines) {
    if (line.billsWithZeroTraffic) zeroTrafficUsd += lineCostUsd(line);
    else dependsOnUseUsd += lineCostUsd(line);
  }
  return {
    totalUsd: zeroTrafficUsd + dependsOnUseUsd,
    complete: missingPrices.length === 0,
    zeroTrafficUsd,
    dependsOnUseUsd,
    lines,
    notPriced,
    missingPrices
  };
};

/** The stage's monthly estimate at the snapshot's list prices. */
export const stageCost = (snapshot: StageSnapshot): StageCost => {
  const { lines, ...unpriced } = stageCostLines(snapshot);
  return summarize(lines, unpriced);
};

/**
 * Applies the effects of change findings to cost lines. Quantity factors multiply, so findings that cut the same
 * hours (sleep, a smaller size, Spot) compose instead of adding up. A removed line stays removed.
 */
export const applyEffects = (lines: CostLine[], findings: Array<Pick<ChangeFinding, 'effects'>>): CostLine[] => {
  const removed = new Set<string>();
  const factors = new Map<string, number>();
  const prices = new Map<string, { unitPriceUsd: number; productName: string }>();
  const added: CostLine[] = [];
  for (const finding of findings) {
    for (const effect of finding.effects) {
      if (effect.kind === 'remove-line') removed.add(effect.lineId);
      else if (effect.kind === 'scale-quantity')
        factors.set(effect.lineId, (factors.get(effect.lineId) ?? 1) * effect.factor);
      else if (effect.kind === 'set-unit-price')
        prices.set(effect.lineId, { unitPriceUsd: effect.unitPriceUsd, productName: effect.productName });
      else added.push(effect.line);
    }
  }
  return [...lines, ...added]
    .filter((line) => !removed.has(line.id))
    .map((line) =>
      Object.assign({}, line, prices.get(line.id), {
        quantityPerMonth: line.quantityPerMonth * (factors.get(line.id) ?? 1)
      })
    );
};

/** The lines a finding's effects of these kinds touch. */
const touchedLines = (finding: Pick<ChangeFinding, 'effects'>, kinds: ReadonlySet<CostEffect['kind']>) =>
  new Set(finding.effects.flatMap((effect) => (kinds.has(effect.kind) && 'lineId' in effect ? [effect.lineId] : [])));

const overlap = (x: Set<string>, y: Set<string>) => [...x].some((id) => y.has(id));

const PRICE: ReadonlySet<CostEffect['kind']> = new Set(['set-unit-price']);
const REMOVE: ReadonlySet<CostEffect['kind']> = new Set(['remove-line']);
const CHANGE: ReadonlySet<CostEffect['kind']> = new Set(['set-unit-price', 'scale-quantity', 'remove-line']);

/** Two findings conflict when both set the price of the same line, or one removes a line the other changes. */
const conflicts = (a: Pick<ChangeFinding, 'effects'>, b: Pick<ChangeFinding, 'effects'>) =>
  overlap(touchedLines(a, PRICE), touchedLines(b, PRICE)) ||
  overlap(touchedLines(a, REMOVE), touchedLines(b, CHANGE)) ||
  overlap(touchedLines(b, REMOVE), touchedLines(a, CHANGE));

/**
 * The stage before and after applying its findings together, priced once. Investigations and unpriced changes are
 * left out. Of alternatives (same `alternativeGroup`) only the largest saving counts, and a finding that conflicts
 * with a larger one is left out instead of being counted twice.
 */
export const stageScenario = (snapshot: StageSnapshot, findings: Finding[]): StageScenario =>
  pricedScenario(stageCostLines(snapshot), findings);

/**
 * `stageScenario` on cost lines priced earlier, for a caller that stored a scan's lines and reprices later with a
 * different set of findings (the Console leaves out the ones someone chose never to see again).
 */
export const pricedScenario = (
  { lines, ...unpriced }: Pick<StageCost, 'lines' | 'notPriced' | 'missingPrices'>,
  findings: ScenarioFinding[]
): StageScenario => {
  const skipped: StageScenario['skipped'] = [];
  const candidates: Extract<ScenarioFinding, { kind: 'change' }>[] = [];
  for (const finding of findings) {
    if (finding.kind === 'investigate') skipped.push({ key: finding.key, reason: 'investigation' });
    else if (!finding.monthlySavingUsd || finding.monthlySavingUsd <= 0 || !finding.effects.length)
      skipped.push({ key: finding.key, reason: 'no-saving' });
    else candidates.push(finding);
  }
  const ordered = candidates.toSorted(
    (a, b) => (b.monthlySavingUsd ?? 0) - (a.monthlySavingUsd ?? 0) || a.key.localeCompare(b.key)
  );

  const chosen: Extract<ScenarioFinding, { kind: 'change' }>[] = [];
  const groups = new Set<string>();
  for (const finding of ordered) {
    if (finding.alternativeGroup && groups.has(finding.alternativeGroup)) {
      skipped.push({ key: finding.key, reason: 'alternative' });
      continue;
    }
    if (chosen.some((other) => conflicts(other, finding))) {
      skipped.push({ key: finding.key, reason: 'conflict' });
      continue;
    }
    if (finding.alternativeGroup) groups.add(finding.alternativeGroup);
    chosen.push(finding);
  }

  return {
    before: summarize(lines, unpriced),
    after: summarize(applyEffects(lines, chosen), unpriced),
    applied: chosen.map((finding) => finding.key),
    skipped
  };
};

/** The saving of one finding applied alone, as rules report it. */
export const savingAloneUsd = (lines: CostLine[], finding: Pick<ChangeFinding, 'effects'>): number => {
  const before = lines.reduce((sum, line) => sum + lineCostUsd(line), 0);
  const after = applyEffects(lines, [finding as ChangeFinding]).reduce((sum, line) => sum + lineCostUsd(line), 0);
  return before - after;
};
