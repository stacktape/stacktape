import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { feeBandFor, flexibleFeeUsd } from './billing.js';

describe('Flexible fee bands', () => {
  test('one rate, chosen by the whole month, with each upper bound inside its band', () => {
    const cases = [
      [0, 29],
      [1_000, 29],
      [1_000.01, 28],
      [2_000, 28],
      [2_000.01, 27],
      [3_000, 27],
      [3_000.01, 26],
      [4_000, 26],
      [4_000.01, 25],
      [5_000, 25],
      [5_000.01, 24],
      [7_500, 24],
      [7_500.01, 23],
      [10_000, 23],
      [10_000.01, 22],
      [15_000, 22],
      [15_000.01, 21],
      [20_000, 21],
      [20_000.01, 20],
      [25_000, 20],
      [25_000.01, 19],
      [1_000_000, 19]
    ] as const;
    for (const [spend, percentage] of cases) assert.equal(feeBandFor(spend).percentage, percentage, `$${spend}`);
  });

  test('the rate applies to the whole spend, as the plans page examples say', () => {
    assert.equal(flexibleFeeUsd(1_000), 290);
    assert.equal(flexibleFeeUsd(3_000), 810);
    assert.equal(flexibleFeeUsd(8_000), 1_840);
    assert.equal(flexibleFeeUsd(15_000), 3_300);
    assert.equal(flexibleFeeUsd(40_000), 7_600);
    assert.equal(flexibleFeeUsd(212.34), 61.58);
  });
});
