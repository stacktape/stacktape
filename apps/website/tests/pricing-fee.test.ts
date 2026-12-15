import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FEE_BANDS, flexibleFeeUsd, FREE_PLAN_MONTHLY_LIMIT_USD } from '../../../packages/console-api/src/billing.ts';
import { crossover, feeLine } from '../src/compare/chart.ts';
import { flightcontrol } from '../src/compare/data/flightcontrol.ts';
import { ravion } from '../src/compare/data/ravion.ts';
import { billFor, dollars, FLEXIBLE_BANDS, flexibleFee, FREE_LIMIT } from '../src/pricing/fee.ts';

test('the pricing page shows the bands and the Free limit that billing charges by', () => {
  assert.deepEqual(
    FLEXIBLE_BANDS.map(({ upTo, rate }) => [upTo, rate]),
    FEE_BANDS.map(({ upToUsd, percentage }) => [upToUsd, percentage])
  );
  assert.equal(FREE_LIMIT, FREE_PLAN_MONTHLY_LIMIT_USD);
});

test('each band includes its upper bound, and the next cent falls in the next band', () => {
  for (const [index, band] of FLEXIBLE_BANDS.entries()) {
    if (!Number.isFinite(band.upTo)) continue;
    assert.equal(billFor(band.upTo).rate, band.rate, `${band.upTo}`);
    assert.equal(billFor(band.upTo + 0.01).rate, FLEXIBLE_BANDS[index + 1]!.rate, `${band.upTo} + 1 cent`);
    assert.equal(flexibleFee(band.upTo), flexibleFeeUsd(band.upTo));
    assert.equal(flexibleFee(band.upTo + 0.01), flexibleFeeUsd(band.upTo + 0.01));
  }
  assert.equal(billFor(1_000_000).rate, 19);
});

test('the fee is one rate on the whole month, as in the worked examples', () => {
  const examples = [
    [500, 145],
    [1_000, 290],
    [1_000.01, 280],
    [3_000, 810],
    [8_000, 1_840],
    [15_000, 3_300],
    [40_000, 7_600]
  ] as const;
  for (const [spend, fee] of examples) assert.equal(flexibleFee(spend), fee, `${spend}`);
  assert.deepEqual(billFor(3_000), { plan: 'Flexible', band: 2, spend: 3_000, rate: 27, fee: 810, total: 3_810 });
});

test('a month within the Free limit has no fee, and the first cent over it is charged at the first rate', () => {
  assert.deepEqual(billFor(0), { plan: 'Free', band: -1, spend: 0, rate: 0, fee: 0, total: 0 });
  assert.deepEqual(billFor(200), { plan: 'Free', band: -1, spend: 200, rate: 0, fee: 0, total: 200 });
  assert.deepEqual(billFor(200.01), { plan: 'Flexible', band: 0, spend: 200.01, rate: 29, fee: 58, total: 258.01 });
});

test('amounts show cents only where there are any', () => {
  assert.equal(dollars(810), '$810');
  assert.equal(dollars(72.5), '$72.50');
  assert.equal(dollars(40_000), '$40,000');
});

test('a comparison meets a flat fee where the Flexible fee reaches it', () => {
  // Ravion's $135 is 29% of $465.52, and Flightcontrol's $157 with $73 more on AWS is 29% of $793.10: below that bill
  // the Console costs less.
  assert.equal(Math.round(crossover(135, 2000)! * 100) / 100, 465.52);
  assert.equal(Math.round(crossover(157 + 73, 2000)! * 100) / 100, 793.1);
  assert.equal(crossover(1000, 2000), null);
  const corners = feeLine(2000);
  assert.deepEqual(corners.at(-1), { spend: 2000, fee: 560 });
  assert.deepEqual(corners.slice(0, 3), [
    { spend: 0, fee: 0 },
    { spend: 200, fee: 0 },
    { spend: 200, fee: 58 }
  ]);
});

const wholeDollars = (amount: number) => `$${Math.floor(amount)}`;

test("a comparison's copy states the numbers its chart draws", () => {
  for (const { slug, names, hero, cost, faq } of [flightcontrol, ravion]) {
    const { sizes, table, chart } = cost;
    for (const [index, { name, own, rival }] of sizes.entries()) {
      const row = table.rows[index]!;
      assert.equal(row.label, name);
      for (const [cell, { aws, fee }] of [
        [row.own, own],
        [row.rival, rival]
      ] as const) {
        assert.equal(cell.text, dollars(aws + fee), `${slug} ${name}`);
        assert.equal(cell.detail, `${dollars(aws)} + ${dollars(fee)}`, `${slug} ${name}`);
      }
    }
    const [small, medium, large] = sizes.map(({ own, rival }) => rival.aws + rival.fee - own.aws - own.fee);
    const [first] = sizes;
    const { own, rival } = first!;
    assert.ok(
      hero.numbers.some(
        ({ value }) => value === `${wholeDollars(own.aws + own.fee)} vs ${wholeDollars(rival.aws + rival.fee)}`
      ),
      `${slug}: the hero's monthly cost`
    );
    const cheaper = faq.items.find(({ q }) => q.includes('cheaper'))?.a ?? '';
    for (const difference of [small!, medium!, -large!])
      assert.ok(cheaper.includes(dollars(Math.round(difference * 100) / 100)), `${slug}: ${difference} in the answer`);
    // The competitor's total is lower from the bill at which the Console's fee reaches its fee and its extra AWS cost.
    const spend = wholeDollars(crossover(rival.fee + rival.aws - own.aws, 2000)!);
    assert.ok(chart.takeaway.includes(spend), `${slug}: the takeaway names ${spend}`);
    assert.ok(chart.takeaway.includes(names.rival), slug);
  }
});
