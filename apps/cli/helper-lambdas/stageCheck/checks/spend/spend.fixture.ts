import type { SpendUnitPrices } from '../../../spendStop/contract';

/** eu-west-1 list prices of 25 Nov 2026, for tests. */
export const testPrices: SpendUnitPrices = {
  asOf: '2026-11-25',
  source: 'snapshot',
  lambdaGbSecond: { x86: 0.0000166667, arm: 0.0000133334 },
  lambdaRequest: 0.0000002,
  fargateVcpuHour: { x86: 0.04048, arm: 0.03238 },
  fargateGbHour: { x86: 0.004445, arm: 0.00356 },
  auroraAcuHour: 0.14,
  dynamoDbWriteRequestUnit: 0.000000705,
  dynamoDbReadRequestUnit: 0.0000001415,
  httpApiRequest: 0.00000111,
  logIngestionGb: 0.57,
  natGatewayGb: 0.048,
  internetEgressGb: 0.09,
  cdnGb: 0.085
};
