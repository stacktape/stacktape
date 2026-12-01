import type { OrganizationFeePlanResponse } from '@stacktape/console-api/api-key';
import { FREE_PLAN_MONTHLY_LIMIT_USD, feeBandFor, flexibleFeeUsd } from '@stacktape/console-api/billing';

/**
 * The fee with the organization's real plan, for a signed-in user: what monthly billing charged on last month's managed
 * AWS spend, and what it would charge on that spend lowered by the scan's priced saving. Both fees are computed by the
 * Console with billing's own functions (`organizationFeePlan`); nothing here recomputes them.
 */
export type FeeFromPlan = {
  kind: 'organization-plan';
  /** What the numbers are, in plain words. */
  label: string;
  plan: OrganizationFeePlanResponse['plan'];
  feeRule: OrganizationFeePlanResponse['feeRule'];
  customTerms: boolean;
  currencyCode: 'USD';
  /** The month billing charged, `2026-11`. */
  month: string;
  /** Last month's managed AWS spend that billing charged the fee on. */
  awsBeforeUsd: number;
  /** `awsBeforeUsd` lowered by the scan's priced saving. */
  awsAfterUsd: number;
  /** The fee billing charged for that month. */
  feeBeforeUsd: number;
  /** The fee billing would charge on `awsAfterUsd`. */
  feeAfterUsd: number;
  /** AWS plus fee before, minus AWS plus fee after. Negative means the organization would pay more. */
  netSavingUsd: number;
};

const PLAN_NAMES: Record<OrganizationFeePlanResponse['plan'], string> = {
  FREE: 'Free',
  FLEXIBLE: 'Flexible',
  ORGANIZATION: 'Enterprise'
};

const FEE_RULE_WORDS: Record<OrganizationFeePlanResponse['feeRule'], string> = {
  'none-free-plan': 'no fee on Free',
  'none-waived': 'the fee is waived',
  'custom-terms': "the fee follows your organization's agreement",
  'published-bands': 'the published Flexible rates'
};

/** The real fee, or null when the Console has no billed month in USD to compute it on (the what-if is shown then). */
export const feeFromPlan = (plan: OrganizationFeePlanResponse): FeeFromPlan | null => {
  const month = plan.lastMonth;
  if (!month || month.feeBasisUsd === null || month.feeUsd === null) return null;
  const after = month.withSaving;
  if (!after || after.feeUsd === null) return null;
  const feeAfterUsd = after.feeUsd;
  return {
    kind: 'organization-plan',
    label: `Your organization's plan (${PLAN_NAMES[plan.plan]}, ${FEE_RULE_WORDS[plan.feeRule]}), on the managed AWS spend billing charged for ${month.month}, lowered by the priced changes. Stacktape billing computed both fees.`,
    plan: plan.plan,
    feeRule: plan.feeRule,
    customTerms: plan.customTerms,
    currencyCode: plan.currencyCode,
    month: month.month,
    awsBeforeUsd: toCents(month.feeBasisUsd),
    awsAfterUsd: toCents(after.feeBasisUsd),
    feeBeforeUsd: month.feeUsd,
    feeAfterUsd,
    netSavingUsd: toCents(month.feeBasisUsd + month.feeUsd - (after.feeBasisUsd + feeAfterUsd))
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
    netSavingIfStartingUsd: toCents(before - (after + feeAfterUsd))
  };
};
