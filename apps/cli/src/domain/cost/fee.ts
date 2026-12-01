import { FREE_PLAN_MONTHLY_LIMIT_USD, feeBandFor, flexibleFeeUsd } from '@stacktape/console-api/billing';

/**
 * The Stacktape fee for a month's managed AWS spend on the cheapest plan that allows it: nothing on Free up to
 * `FREE_PLAN_MONTHLY_LIMIT_USD`, the published Flexible fee above it. The CLI does not know the organization's plan,
 * other accounts, waivers or custom terms, so this is always a labelled what-if.
 */
export const whatIfFeeUsd = (monthlyAwsUsd: number) =>
  monthlyAwsUsd <= FREE_PLAN_MONTHLY_LIMIT_USD ? 0 : flexibleFeeUsd(monthlyAwsUsd);

const feePercentage = (monthlyAwsUsd: number) =>
  monthlyAwsUsd <= FREE_PLAN_MONTHLY_LIMIT_USD ? 0 : feeBandFor(monthlyAwsUsd).percentage;

export type FeeWhatIf = {
  /** What-if: these stacks are all the AWS spend Stacktape manages. */
  awsBeforeUsd: number;
  awsAfterUsd: number;
  feeBeforeUsd: number;
  feeAfterUsd: number;
  feePercentageBefore: number;
  feePercentageAfter: number;
  freePlanLimitUsd: number;
  /** For someone already paying the fee: AWS plus fee now, minus AWS plus fee after. Can be smaller than the AWS saving. */
  netSavingIfPayingUsd: number;
  /** For someone not paying Stacktape yet: AWS now, minus AWS plus the whole new fee after. Negative means they would pay more. */
  netSavingIfStartingUsd: number;
};

/**
 * Both sides with the real fee helpers. The rate applies to the whole month's spend, so a lower bill can fall into a
 * band with a higher rate; computing each side on its own amount shows that.
 */
export const feeWhatIf = ({ awsBeforeUsd, awsAfterUsd }: { awsBeforeUsd: number; awsAfterUsd: number }): FeeWhatIf => {
  const feeBeforeUsd = whatIfFeeUsd(awsBeforeUsd);
  const feeAfterUsd = whatIfFeeUsd(awsAfterUsd);
  const cents = (value: number) => Math.round(value * 100) / 100;
  return {
    awsBeforeUsd: cents(awsBeforeUsd),
    awsAfterUsd: cents(awsAfterUsd),
    feeBeforeUsd,
    feeAfterUsd,
    feePercentageBefore: feePercentage(awsBeforeUsd),
    feePercentageAfter: feePercentage(awsAfterUsd),
    freePlanLimitUsd: FREE_PLAN_MONTHLY_LIMIT_USD,
    netSavingIfPayingUsd: cents(awsBeforeUsd + feeBeforeUsd - (awsAfterUsd + feeAfterUsd)),
    netSavingIfStartingUsd: cents(awsBeforeUsd - (awsAfterUsd + feeAfterUsd))
  };
};
