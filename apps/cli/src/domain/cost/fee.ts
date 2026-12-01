import { FREE_PLAN_MONTHLY_LIMIT_USD, feeBandFor, flexibleFeeUsd } from '@stacktape/console-api/billing';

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
