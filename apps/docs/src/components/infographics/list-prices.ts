/*
 * The AWS list prices the cost charts count with, in dollars: eu-west-1, from AWS's price files on 1 December 2026, as
 * `packages/cost/src/__fixtures__/snapshot.ts` records them. A month is 30 days, as in the docs' monthly prices.
 */
export const HOURS_A_MONTH = 720;

export const PRICES = {
  fargateCpuHour: 0.04048,
  fargateGbHour: 0.004445,
  publicIpHour: 0.005,
  lambdaGbSecond: 0.0000166667,
  lambdaRequest: 0.0000002,
  postgresT4gMicroHour: 0.017,
  postgresT4gSmallHour: 0.035,
  postgresGp3GbMonth: 0.127,
  auroraAcuHour: 0.14,
  logsIngestedGb: 0.57,
  logsStoredGbMonth: 0.03,
  /** From `packages/config/src/synthetic-tests.ts`. The first `SYNTHETICS_FREE_RUNS` of a month are free. */
  syntheticsRun: 0.0012
};

export const SYNTHETICS_FREE_RUNS = 100;

/** One Fargate task that runs all month, with its public address. */
export const fargateTaskMonth = ({ cpu, memoryGb }: { cpu: number; memoryGb: number }) =>
  (cpu * PRICES.fargateCpuHour + memoryGb * PRICES.fargateGbHour + PRICES.publicIpHour) * HOURS_A_MONTH;

export const dollars = (amount: number) => `$${Math.round(amount)}`;

export const PRICE_SOURCE = 'AWS list prices in eu-west-1, December 2026.';
