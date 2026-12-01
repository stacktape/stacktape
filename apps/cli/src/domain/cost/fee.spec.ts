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

  test('amounts are whole cents before the band is chosen, so float noise never leaves the Free plan', () => {
    // 119.01 + 17.03 + 63.96 is 200.00000000000003 in floating point.
    const fee = feeWhatIf({ awsBeforeUsd: 119.01 + 17.03 + 63.96, awsAfterUsd: 150 });
    expect(fee).toMatchObject({ awsBeforeUsd: 200, feeBeforeUsd: 0, feePercentageBefore: 0 });
  });

  test('a saving that lands in a band with a higher rate is a negative net saving, not a smaller positive one', () => {
    // $2,001 is billed 23% ($460.23); $2,000 is billed 25% ($500): $1 less on AWS is $38.77 more in total.
    const fee = feeWhatIf({ awsBeforeUsd: 2001, awsAfterUsd: 2000 });
    expect(fee.netSavingIfPayingUsd).toBe(-38.77);
    expect(fee.netSavingIfStartingUsd).toBe(-499);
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
      reportedSpendUsd: 2100,
      feeUsd: 483,
      withSaving: { reportedSpendUsd: 1990, feeUsd: 497.5 }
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
      reportedSpendUsd: 2100,
      reportedSpendAfterUsd: 1990,
      estimatedFeeUsd: 483,
      estimatedFeeAfterUsd: 497.5,
      // $110 less AWS, $14.50 more fee: $95.50 less in total.
      estimatedNetSavingUsd: 95.5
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
    // $2,000.004 is charged 23% ($460); $1,900.004 falls into the 25% band ($475).
    const outcome = feeFromPlan(
      plan({
        estimate: {
          month: '2026-11',
          reportedSpendUsd: 2000.004,
          feeUsd: 460,
          withSaving: { reportedSpendUsd: 1900.004, feeUsd: 475 }
        }
      }),
      '111111111111'
    );
    expect(outcome.kind === 'estimate' && outcome.fee.feeRise).toBe(
      'The estimated fee rises from $460 to $475 because spend of $2,000 or less a month has a rate of 25% instead of 23%, on the whole month.'
    );
    expect(outcome.kind === 'estimate' && outcome.fee.estimatedNetSavingUsd).toBe(85);
    // No rise, no sentence.
    const lower = feeFromPlan(plan(), '111111111111');
    expect(lower.kind === 'estimate' && 'feeRise' in lower.fee && lower.fee.feeRise).toBe(
      'The estimated fee rises from $483 to $497.50 because spend of $2,000 or less a month has a rate of 25% instead of 23%, on the whole month.'
    );
    expect(feeWhatIf({ awsBeforeUsd: 3000, awsAfterUsd: 2900 }).feeRise).toBeUndefined();
    expect(feeWhatIf({ awsBeforeUsd: 2100, awsAfterUsd: 1990 }).feeRise).toBe(
      'The fee rises from $483 to $497.50 because spend of $2,000 or less a month has a rate of 25% instead of 23%, on the whole month.'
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
