import type { Bar } from './kit/charts/Bars';

/*
 * The results the docs draw from the public deploy benchmarks (github.com/stacktape/deploy-benchmarks, 22 October 2026):
 * seconds from starting the deploy until the changed code answers, as median, fastest and slowest of 10 runs. The same
 * numbers as `apps/website/src/data/deploy-benchmarks.json`: change them together when the benchmarks run again.
 */
type Result = [tool: string, median: number, fastest: number, slowest: number, how?: string];

const bars = (results: Result[]): Bar[] =>
  results.map(([label, value, fastest, slowest, detail]) => ({
    label,
    detail,
    value,
    range: [fastest, slowest],
    on: label === 'Stacktape'
  }));

export const BENCHMARK_SOURCE =
  'Median of 10 deploys to AWS, 22 October 2026. Thin lines run from the fastest to the slowest.';

/** A code change to one Node.js container service. */
export const containerDeploy = bars([
  ['Stacktape', 4.1, 4, 4.1, 'with codeSwap: true'],
  ['Heroku', 26.6, 25, 28.1],
  ['AWS CDK hotswap', 44.5, 36, 56],
  ['SST', 54.5, 42, 65.1],
  ['AWS CDK', 63, 60, 92.1]
]);

/** A change to the code of one Lambda function. */
export const oneFunctionDeploy = bars([
  ['Stacktape', 10.7, 10.4, 11.6],
  ['AWS CDK hotswap', 13.2, 12.8, 15.6],
  ['SST', 15.4, 14.7, 18.7],
  ['Serverless Framework', 21.8, 21, 24.5],
  ['AWS CDK', 22.2, 21.9, 25]
]);

/** A change to the code of each of 25 Lambda functions. */
export const manyFunctionsDeploy = bars([
  ['Stacktape', 14.5, 12.9, 19.7],
  ['SST', 35, 34.2, 44.9],
  ['AWS CDK hotswap', 36.9, 33.9, 39.5],
  ['Serverless Framework', 56.7, 53.7, 61.8],
  ['AWS CDK', 71.8, 46.5, 75.7]
]);
