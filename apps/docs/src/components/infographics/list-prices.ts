/*
 * The AWS list prices the cost charts count with, in dollars: eu-west-1, from AWS's price files in December 2026, as
 * `packages/cost/src/__fixtures__/snapshot.ts` and the catalog the CLI ships (`@stacktape/pricing/bundled`) record them.
 * A month is 30 days, as in the docs' monthly prices.
 */
export const HOURS_A_MONTH = 720;

export const PRICES = {
  fargateCpuHour: 0.04048,
  fargateGbHour: 0.004445,
  fargateArmCpuHour: 0.03238,
  fargateArmGbHour: 0.00356,
  publicIpHour: 0.005,
  loadBalancerHour: 0.0252,
  loadBalancerCapacityHour: 0.008,
  httpApiRequest: 0.00000111,
  lambdaGbSecond: 0.0000166667,
  lambdaRequest: 0.0000002,
  postgresT4gMicroHour: 0.017,
  postgresT4gSmallHour: 0.035,
  postgresT4gMediumHour: 0.069,
  postgresGp3GbMonth: 0.127,
  auroraAcuHour: 0.14,
  natGatewayHour: 0.048,
  natGatewayGb: 0.048,
  t4gNanoHour: 0.0046,
  diskGp3GbMonth: 0.088,
  logIngestionGb: 0.57,
  logStorageGbMonth: 0.03,
  dynamoWrite: 0.000000705,
  dynamoWriteUnitHour: 0.000735,
  valkeyServerlessGbHour: 0.094,
  valkeyT4gMicroHour: 0.0136,
  valkeyT4gSmallHour: 0.0272,
  upstashCommand: 0.000002,
  /** From `packages/config/src/synthetic-tests.ts`. The first `SYNTHETICS_FREE_RUNS` of a month are free. */
  syntheticsRun: 0.0012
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

export const SYNTHETICS_FREE_RUNS = 100;

/** One Fargate task that runs all month, with its public address. */
export const fargateTaskMonth = ({ cpu, memoryGb }: { cpu: number; memoryGb: number }) =>
  (cpu * PRICES.fargateCpuHour + memoryGb * PRICES.fargateGbHour + PRICES.publicIpHour) * HOURS_A_MONTH;

/**
 * An application load balancer without traffic: its hours and a public address in each of its three zones
 * (`LOAD_BALANCER_ZONES` in `packages/pricing/src/internal/estimate.ts`).
 */
export const loadBalancerMonth = (PRICES.loadBalancerHour + 3 * PRICES.publicIpHour) * HOURS_A_MONTH;

export const dollars = (amount: number) => `$${Math.round(amount)}`;

export const PRICE_SOURCE = 'AWS list prices in eu-west-1, December 2026.';
