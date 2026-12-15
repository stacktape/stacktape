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
  postgresT4gMediumHour: 0.069,
  postgresGp3GbMonth: 0.127,
  natInstanceNanoHour: 0.0046,
  natGatewayHour: 0.048,
  natGatewayGb: 0.048,
  diskGp3GbMonth: 0.088,
  auroraAcuHour: 0.14
};

/**
 * The instance sizes of a build runner, in dollars an hour on demand: us-east-1, from the AWS price list the CLI
 * estimates costs with (`apps/cli/@generated/aws-price`), on 15 December 2026.
 */
export const RUNNER_HOUR = {
  'm6a.large': { hour: 0.0864, vcpu: 2 },
  'm6a.xlarge': { hour: 0.1728, vcpu: 4 },
  'c7a.xlarge': { hour: 0.20528, vcpu: 4 },
  'c7a.2xlarge': { hour: 0.41056, vcpu: 8 },
  'c7a.4xlarge': { hour: 0.82112, vcpu: 16 },
  'c7a.8xlarge': { hour: 1.64224, vcpu: 32 }
};

export const RUNNER_PRICE_SOURCE = 'AWS list prices in us-east-1, December 2026.';

/** One Fargate task that runs all month, with its public address. */
export const fargateTaskMonth = ({ cpu, memoryGb }: { cpu: number; memoryGb: number }) =>
  (cpu * PRICES.fargateCpuHour + memoryGb * PRICES.fargateGbHour + PRICES.publicIpHour) * HOURS_A_MONTH;

export const dollars = (amount: number) => `$${Math.round(amount)}`;

export const PRICE_SOURCE = 'AWS list prices in eu-west-1, December 2026.';
