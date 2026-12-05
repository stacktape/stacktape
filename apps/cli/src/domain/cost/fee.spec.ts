import { describe, expect, test } from 'bun:test';
import type { OrganizationFeePlanResponse } from '@stacktape/console-api/api-key';
import { FEE_WHAT_IF_LABEL, feeFromPlan, feeWhatIf, whatIfFeeUsd } from './fee';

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
    // $300 is billed 29% on Flexible; $180 fits the Free plan.
    expect(feeWhatIf({ awsBeforeUsd: 300, awsAfterUsd: 180 })).toMatchObject({
      feeBeforeUsd: 87,
      feeAfterUsd: 0,
      netSavingIfPayingUsd: 207,
      netSavingIfStartingUsd: 120
    });
  });

  test('a lower bill can fall into a band with a higher rate, and both sides show it', () => {
    // $2,050 is billed 27% ($553.50); $1,990 is billed 28% ($557.20).
    const fee = feeWhatIf({ awsBeforeUsd: 2050, awsAfterUsd: 1990 });
    expect(fee).toMatchObject({
      feeBeforeUsd: 553.5,
      feeAfterUsd: 557.2,
      feePercentageBefore: 27,
      feePercentageAfter: 28
    });
    expect(fee.netSavingIfPayingUsd).toBe(56.3);
    // Someone not paying yet would pay the whole new fee: more than the AWS saving.
    expect(fee.netSavingIfStartingUsd).toBe(-497.2);
  });

  test('the fee comes from the published helpers, not a copy', () => {
    expect(whatIfFeeUsd(200)).toBe(0);
    expect(whatIfFeeUsd(200.01)).toBe(58);
    expect(whatIfFeeUsd(30_000)).toBe(5700);
  });

  test('amounts are whole cents before the band is chosen, so float noise never leaves the Free plan', () => {
    // 119.01 + 17.03 + 63.96 is 200.00000000000003 in floating point.
    const fee = feeWhatIf({ awsBeforeUsd: 119.01 + 17.03 + 63.96, awsAfterUsd: 150 });
    expect(fee).toMatchObject({ awsBeforeUsd: 200, feeBeforeUsd: 0, feePercentageBefore: 0 });
  });

  test('a saving that lands in a band with a higher rate is a negative net saving, not a smaller positive one', () => {
    // $2,001 is billed 27% ($540.27); $2,000 is billed 28% ($560): $1 less on AWS is $18.73 more in total.
    const fee = feeWhatIf({ awsBeforeUsd: 2001, awsAfterUsd: 2000 });
    expect(fee.netSavingIfPayingUsd).toBe(-18.73);
    expect(fee.netSavingIfStartingUsd).toBe(-559);
  });

  test('the result says it is a what-if and what it assumes', () => {
    const fee = feeWhatIf({ awsBeforeUsd: 300, awsAfterUsd: 180 });
    expect(fee.kind).toBe('what-if');
    expect(fee.label).toBe(FEE_WHAT_IF_LABEL);
    expect(FEE_WHAT_IF_LABEL).toContain('does not know your plan');
  });
});

describe('feeFromPlan', () => {
  const plan = (overrides: Partial<OrganizationFeePlanResponse> = {}): OrganizationFeePlanResponse => ({
    organizationId: 'org-1',
    plan: 'FLEXIBLE',
    feeRule: 'published-bands',
    customTerms: false,
    currencyCode: 'USD',
    freePlanMonthlyLimitUsd: 200,
    scannedAccount: 'connected',
    estimate: {
      month: '2026-11',
      reportedSpendUsd: 2050,
      feeUsd: 553.5,
      withSaving: { reportedSpendUsd: 1990, feeUsd: 557.2 }
    },
    ...overrides
  });

  test('an estimate on the reported spend, never called a charge, in the label and the field names (review P0-1)', () => {
    const outcome = feeFromPlan(plan(), '111111111111');
    expect(outcome.kind).toBe('estimate');
    if (outcome.kind !== 'estimate') return;
    expect(outcome.fee).toMatchObject({
      kind: 'plan-estimate',
      month: '2026-11',
      reportedSpendUsd: 2050,
      reportedSpendAfterUsd: 1990,
      estimatedFeeUsd: 553.5,
      estimatedFeeAfterUsd: 557.2,
      // $60 less AWS, $3.70 more fee: $56.30 less in total.
      estimatedNetSavingUsd: 56.3
    });
    expect(outcome.fee.label).toStartWith('Estimate, not a charge');
    expect(JSON.stringify(outcome.fee)).not.toMatch(/charged/i);
  });

  test('a scan of an account the organization does not have changes nothing of its fee (review P0-2)', () => {
    // Signed into A ($1,000 reported), scanning a local profile B with $100 of priced changes.
    expect(feeFromPlan(plan({ scannedAccount: 'not-connected', estimate: null }), '222222222222')).toEqual({
      kind: 'what-if',
      note: 'AWS account 222222222222 is not connected to your Stacktape organization, so its plan does not apply to this scan.'
    });
  });

  test('custom terms say whose rule they follow; Enterprise gets no amount', () => {
    const custom = feeFromPlan(plan({ feeRule: 'custom-terms', customTerms: true }), '111111111111');
    expect(custom.kind === 'estimate' && custom.fee.label).toContain("the fee follows your organization's agreement");
    expect(
      feeFromPlan(plan({ plan: 'ORGANIZATION', feeRule: 'billed-separately', estimate: null }), '111111111111')
    ).toEqual({
      kind: 'withheld',
      reason: "your organization's plan is billed under its own agreement"
    });
    // Re-check: Enterprise gets no amount even for an account it has not connected, so not the published what-if.
    expect(
      feeFromPlan(
        plan({ plan: 'ORGANIZATION', feeRule: 'billed-separately', scannedAccount: 'not-connected', estimate: null }),
        '222222222222'
      ).kind
    ).toBe('withheld');
  });

  test('a fee that rises on a lower bill says why next to the numbers (re-check)', () => {
    // $2,000.004 is charged 27% ($540); $1,950.004 falls into the 28% band ($546).
    const outcome = feeFromPlan(
      plan({
        estimate: {
          month: '2026-11',
          reportedSpendUsd: 2000.004,
          feeUsd: 540,
          withSaving: { reportedSpendUsd: 1950.004, feeUsd: 546 }
        }
      }),
      '111111111111'
    );
    expect(outcome.kind === 'estimate' && outcome.fee.feeRise).toBe(
      'The estimated fee rises from $540 to $546 because spend of $2,000 or less a month has a rate of 28% instead of 27%, on the whole month.'
    );
    expect(outcome.kind === 'estimate' && outcome.fee.estimatedNetSavingUsd).toBe(44);
    // No rise, no sentence.
    const lower = feeFromPlan(plan(), '111111111111');
    expect(lower.kind === 'estimate' && 'feeRise' in lower.fee && lower.fee.feeRise).toBe(
      'The estimated fee rises from $553.50 to $557.20 because spend of $2,000 or less a month has a rate of 28% instead of 27%, on the whole month.'
    );
    expect(feeWhatIf({ awsBeforeUsd: 3000, awsAfterUsd: 2900 }).feeRise).toBeUndefined();
    expect(feeWhatIf({ awsBeforeUsd: 2050, awsAfterUsd: 1990 }).feeRise).toBe(
      'The fee rises from $553.50 to $557.20 because spend of $2,000 or less a month has a rate of 28% instead of 27%, on the whole month.'
    );
  });

  test('without a reported month in USD the what-if stays, and says why', () => {
    expect(feeFromPlan(plan({ estimate: null }), '111111111111').kind).toBe('what-if');
    expect(
      feeFromPlan(
        plan({ estimate: { month: '2026-11', reportedSpendUsd: null, feeUsd: null, withSaving: null } }),
        '111111111111'
      ).kind
    ).toBe('what-if');
  });
});
