import { describe, expect, test } from 'bun:test';
import { feeWhatIf, whatIfFeeUsd } from './fee';

describe('feeWhatIf', () => {
  test('under the Free limit there is no fee on either side', () => {
    expect(feeWhatIf({ awsBeforeUsd: 150, awsAfterUsd: 120 })).toMatchObject({
      feeBeforeUsd: 0,
      feeAfterUsd: 0,
      netSavingIfPayingUsd: 30,
      netSavingIfStartingUsd: 30
    });
  });

  test('a saving that crosses the Free limit drops the whole fee', () => {
    // $300 is billed 25% on Flexible; $180 fits the Free plan.
    expect(feeWhatIf({ awsBeforeUsd: 300, awsAfterUsd: 180 })).toMatchObject({
      feeBeforeUsd: 75,
      feeAfterUsd: 0,
      netSavingIfPayingUsd: 195,
      netSavingIfStartingUsd: 120
    });
  });

  test('a lower bill can fall into a band with a higher rate, and both sides show it', () => {
    // $2,100 is billed 23% ($483); $1,990 is billed 25% ($497.50).
    const fee = feeWhatIf({ awsBeforeUsd: 2100, awsAfterUsd: 1990 });
    expect(fee).toMatchObject({
      feeBeforeUsd: 483,
      feeAfterUsd: 497.5,
      feePercentageBefore: 23,
      feePercentageAfter: 25
    });
    expect(fee.netSavingIfPayingUsd).toBe(95.5);
    // Someone not paying yet would pay the whole new fee: more than the AWS saving.
    expect(fee.netSavingIfStartingUsd).toBe(-387.5);
  });

  test('the fee comes from the published helpers, not a copy', () => {
    expect(whatIfFeeUsd(200)).toBe(0);
    expect(whatIfFeeUsd(200.01)).toBe(50);
    expect(whatIfFeeUsd(30_000)).toBe(5700);
  });
});
