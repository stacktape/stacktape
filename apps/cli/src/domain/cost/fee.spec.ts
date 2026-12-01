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
    lastMonth: {
      month: '2026-11',
      feeBasisUsd: 2100,
      feeUsd: 483,
      withSaving: { feeBasisUsd: 1990, feeUsd: 497.5 }
    },
    ...overrides
  });

  test("shows billing's own fees on last month's spend, labelled with the plan, and says when the total is more", () => {
    expect(feeFromPlan(plan())).toEqual({
      kind: 'organization-plan',
      label:
        "Your organization's plan (Flexible, the published Flexible rates), on the managed AWS spend billing charged for 2026-11, lowered by the priced changes. Stacktape billing computed both fees.",
      plan: 'FLEXIBLE',
      feeRule: 'published-bands',
      customTerms: false,
      currencyCode: 'USD',
      month: '2026-11',
      awsBeforeUsd: 2100,
      awsAfterUsd: 1990,
      feeBeforeUsd: 483,
      feeAfterUsd: 497.5,
      // $110 less AWS, $14.50 more fee: $95.50 less in total.
      netSavingUsd: 95.5
    });
  });

  test('custom terms keep billing’s numbers and say whose rule they follow', () => {
    expect(feeFromPlan(plan({ feeRule: 'custom-terms', customTerms: true }))?.label).toContain(
      "the fee follows your organization's agreement"
    );
  });

  test('without a billed month in USD there is no real fee, so the what-if is shown', () => {
    expect(feeFromPlan(plan({ lastMonth: null }))).toBeNull();
    expect(
      feeFromPlan(plan({ lastMonth: { month: '2026-11', feeBasisUsd: null, feeUsd: null, withSaving: null } }))
    ).toBeNull();
  });
});
