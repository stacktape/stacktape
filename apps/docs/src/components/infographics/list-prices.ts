/*
 * The AWS list prices the cost charts count with, in dollars: eu-west-1, from AWS's price files on 1 December 2026, as
 * `packages/cost/src/__fixtures__/snapshot.ts` records them. The load balancer's capacity units and the HTTP API's
 * requests are not in that file; they are from the same price files (`AWSELB`, `AmazonApiGateway`), read on
 * 15 December 2026. A month is 30 days, as in the docs' monthly prices.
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
  t4gNanoHour: 0.0046,
  logIngestionGb: 0.57
};

/** One Fargate task that runs all month, with its public address. */
export const fargateTaskMonth = ({ cpu, memoryGb }: { cpu: number; memoryGb: number }) =>
  (cpu * PRICES.fargateCpuHour + memoryGb * PRICES.fargateGbHour + PRICES.publicIpHour) * HOURS_A_MONTH;

/** An application load balancer without traffic: its hours and a public address in each of its two zones. */
export const loadBalancerMonth = (PRICES.loadBalancerHour + 2 * PRICES.publicIpHour) * HOURS_A_MONTH;

export const dollars = (amount: number) => `$${Math.round(amount)}`;

export const PRICE_SOURCE = 'AWS list prices in eu-west-1, December 2026.';
