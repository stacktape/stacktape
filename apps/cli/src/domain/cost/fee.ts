import type { OrganizationFeePlanResponse } from '@stacktape/console-api/api-key';
import { FEE_BANDS, FREE_PLAN_MONTHLY_LIMIT_USD, feeBandFor, flexibleFeeUsd } from '@stacktape/console-api/billing';

/**
 * The fee on the organization's real plan, for a signed-in user whose scanned AWS account is connected to that
 * organization. It is an estimate, never a charge: the Console applies billing's fee rules to last month's reported
 * managed AWS spend as it stands now, and to that spend lowered by the scan's priced saving. Monthly billing charges
 * later and may charge another amount.
 */
export type FeeEstimateFromPlan = {
  kind: 'plan-estimate';
  /** What the numbers are, in plain words; it starts with "Estimate, not a charge". */
  label: string;
  plan: OrganizationFeePlanResponse['plan'];
  feeRule: OrganizationFeePlanResponse['feeRule'];
  customTerms: boolean;
  currencyCode: 'USD';
  /** The month whose reported spend the estimate uses, `2026-11`. */
  month: string;
  /** The organization's managed AWS spend reported for `month`. */
  reportedSpendUsd: number;
  /** `reportedSpendUsd` lowered by the scan's priced saving. */
  reportedSpendAfterUsd: number;
  /** The fee billing's rules give on `reportedSpendUsd`: an estimate, not a charge. */
  estimatedFeeUsd: number;
  /** The fee billing's rules give on `reportedSpendAfterUsd`. */
  estimatedFeeAfterUsd: number;
  /** AWS plus fee before, minus AWS plus fee after, per month. Negative means the organization would pay more. */
  estimatedNetSavingUsd: number;
  /** Why the estimated fee rises although AWS costs less, in one plain sentence; absent when it does not rise. */
  feeRise?: string;
};

/** A dollar amount for a sentence: cents only when there are any. */
const dollars = (value: number) =>
  Number.isInteger(value) ? `$${value.toLocaleString('en-US')}` : `$${value.toFixed(2)}`;

/**
 * Why a lower AWS bill gives a higher fee: the Flexible rate applies to the whole month's spend, and a lower spend can
 * fall into a band with a higher rate. Undefined when the fee does not rise.
 */
export const feeRiseReason = ({
  label,
  spendAfterUsd,
  feeBeforeUsd,
  feeAfterUsd,
  rule
}: {
  /** `fee` or `estimated fee`. */
  label: string;
  spendAfterUsd: number;
  feeBeforeUsd: number;
  feeAfterUsd: number;
  rule: 'published-bands' | 'custom-terms';
}): string | undefined => {
  if (feeAfterUsd <= feeBeforeUsd) return undefined;
  const rise = `The ${label} rises from ${dollars(feeBeforeUsd)} to ${dollars(feeAfterUsd)}`;
  if (rule === 'custom-terms')
    return `${rise} because your organization's agreement charges a higher rate at that spend.`;
  const band = feeBandFor(spendAfterUsd);
  const next = FEE_BANDS[FEE_BANDS.indexOf(band) + 1];
  return `${rise} because spend of ${dollars(band.upToUsd)} or less a month has a rate of ${band.percentage}%${
    next ? ` instead of ${next.percentage}%` : ''
  }, on the whole month.`;
};

/** The `feeRise` field, only when there is one (the agent result omits it otherwise). */
const withFeeRise = (feeRise: string | undefined) => (feeRise ? { feeRise } : {});

const PLAN_NAMES: Record<OrganizationFeePlanResponse['plan'], string> = {
  FREE: 'Free',
  FLEXIBLE: 'Flexible',
  ORGANIZATION: 'Enterprise'
};

const FEE_RULE_WORDS: Record<OrganizationFeePlanResponse['feeRule'], string> = {
  'none-free-plan': 'no fee on Free',
  'none-waived': 'the fee is waived',
  'custom-terms': "the fee follows your organization's agreement",
  'published-bands': 'the published Flexible rates',
  'billed-separately': 'billed under its own agreement'
};

/** What the CLI shows for the fee once the Console answered with the organization's plan. */
export type PlanFeeOutcome =
  | { kind: 'estimate'; fee: FeeEstimateFromPlan }
  /** Show the what-if, with this note. */
  | { kind: 'what-if'; note: string }
  /** Show no fee, with this reason. */
  | { kind: 'withheld'; reason: string };

/**
 * The fee to show for the organization's answer. The saving of an account that is not connected to the organization
 * never changes its fee; an Enterprise plan gets no amount; without a reported month in USD the what-if stays.
 */
export const feeFromPlan = (plan: OrganizationFeePlanResponse, awsAccountId: string): PlanFeeOutcome => {
  // Enterprise is billed under its own agreement: no amount at all, not even the published what-if.
  if (plan.feeRule === 'billed-separately') {
    return { kind: 'withheld', reason: "your organization's plan is billed under its own agreement" };
  }
  if (plan.scannedAccount !== 'connected') {
    return {
      kind: 'what-if',
      note: `AWS account ${awsAccountId} is not connected to your Stacktape organization, so its plan does not apply to this scan.`
    };
  }
  const estimate = plan.estimate;
  const after = estimate?.withSaving;
  if (!estimate || estimate.reportedSpendUsd === null || estimate.feeUsd === null || !after || after.feeUsd === null) {
    return {
      kind: 'what-if',
      note: 'The Console has no reported spend in USD for last month to estimate your fee on.'
    };
  }
  return {
    kind: 'estimate',
    fee: {
      kind: 'plan-estimate',
      label: `Estimate, not a charge: billing's fee rules for your plan (${PLAN_NAMES[plan.plan]}, ${FEE_RULE_WORDS[plan.feeRule]}) on the managed AWS spend reported for ${estimate.month} as it stands now, and on that spend lowered by the priced changes. Monthly billing charges later and may charge another amount.`,
      plan: plan.plan,
      feeRule: plan.feeRule,
      customTerms: plan.customTerms,
      currencyCode: plan.currencyCode,
      month: estimate.month,
      reportedSpendUsd: toCents(estimate.reportedSpendUsd),
      reportedSpendAfterUsd: toCents(after.reportedSpendUsd),
      estimatedFeeUsd: estimate.feeUsd,
      estimatedFeeAfterUsd: after.feeUsd,
      estimatedNetSavingUsd: toCents(
        estimate.reportedSpendUsd + estimate.feeUsd - (after.reportedSpendUsd + after.feeUsd)
      ),
      ...withFeeRise(
        feeRiseReason({
          label: 'estimated fee',
          spendAfterUsd: after.reportedSpendUsd,
          feeBeforeUsd: estimate.feeUsd,
          feeAfterUsd: after.feeUsd,
          rule: plan.feeRule === 'custom-terms' ? 'custom-terms' : 'published-bands'
        })
      )
    }
  };
};

/** An amount in whole cents, the way billing counts it: 200.00000000000003 is $200.00. */
export const toCents = (usd: number) => Math.round(usd * 100) / 100;

/**
 * The Stacktape fee for a month's managed AWS spend on the cheapest plan that allows it: nothing on Free up to
 * `FREE_PLAN_MONTHLY_LIMIT_USD`, the published Flexible fee above it. Pass whole cents (see `toCents`).
 */
export const whatIfFeeUsd = (monthlyAwsUsd: number) =>
  monthlyAwsUsd <= FREE_PLAN_MONTHLY_LIMIT_USD ? 0 : flexibleFeeUsd(monthlyAwsUsd);

const feePercentage = (monthlyAwsUsd: number) =>
  monthlyAwsUsd <= FREE_PLAN_MONTHLY_LIMIT_USD ? 0 : feeBandFor(monthlyAwsUsd).percentage;

export type FeeWhatIf = {
  kind: 'what-if';
  /** What the numbers assume, in plain words. */
  label: string;
  /** Why the organization's plan was not used, when someone is signed in. */
  note?: string;
  /** Why the fee rises although AWS costs less, in one plain sentence; absent when it does not rise. */
  feeRise?: string;
  /** The AWS amounts the fee is computed on: the known monthly cost of the scanned stages, now and with the changes. */
  awsBeforeUsd: number;
  awsAfterUsd: number;
  feeBeforeUsd: number;
  feeAfterUsd: number;
  /** The Flexible rate of each side's band; 0 on Free. */
  feePercentageBefore: number;
  feePercentageAfter: number;
  freePlanLimitUsd: number;
  /** For someone already paying: AWS plus fee now, minus AWS plus fee after. Negative means they would pay more. */
  netSavingIfPayingUsd: number;
  /** For someone not paying Stacktape yet: AWS now, minus AWS plus the whole new fee after. Negative means more. */
  netSavingIfStartingUsd: number;
};

export const FEE_WHAT_IF_LABEL =
  'What-if: these stacks are all the AWS spend Stacktape manages for you, on the published Free and Flexible plans. The CLI does not know your plan, your other accounts, waivers or custom terms.';

/**
 * Both sides with the real fee helpers. The rate applies to the whole month's spend, so a lower bill can fall into a
 * band with a higher rate; each side is computed on its own amount, in whole cents.
 */
export const feeWhatIf = ({ awsBeforeUsd, awsAfterUsd }: { awsBeforeUsd: number; awsAfterUsd: number }): FeeWhatIf => {
  const before = toCents(awsBeforeUsd);
  const after = toCents(awsAfterUsd);
  const feeBeforeUsd = whatIfFeeUsd(before);
  const feeAfterUsd = whatIfFeeUsd(after);
  return {
    kind: 'what-if',
    label: FEE_WHAT_IF_LABEL,
    awsBeforeUsd: before,
    awsAfterUsd: after,
    feeBeforeUsd,
    feeAfterUsd,
    feePercentageBefore: feePercentage(before),
    feePercentageAfter: feePercentage(after),
    freePlanLimitUsd: FREE_PLAN_MONTHLY_LIMIT_USD,
    netSavingIfPayingUsd: toCents(before + feeBeforeUsd - (after + feeAfterUsd)),
    netSavingIfStartingUsd: toCents(before - (after + feeAfterUsd)),
    ...withFeeRise(
      feeRiseReason({ label: 'fee', spendAfterUsd: after, feeBeforeUsd, feeAfterUsd, rule: 'published-bands' })
    )
  };
};
