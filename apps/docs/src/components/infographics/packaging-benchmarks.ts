/*
 * The results the docs draw from the public packaging benchmark (github.com/stacktape/packaging-benchmark), the same
 * numbers as `apps/website/src/data/packaging-benchmark.json`: change them together when the benchmark runs again.
 */
const MB = 1024 * 1024;

/**
 * One Express API with Prisma as a container image: what the registry holds, what it receives after one changed line of
 * code and after one changed dependency, and how long those two rebuilds take. One run each.
 */
export const containerBuilds = {
  jsBundle: { imageMb: 73153476 / MB, codePushMb: 8674628 / MB, dependencyPushMb: 8674627 / MB },
  dockerfile: {
    imageMb: 618577385 / MB,
    codePushMb: 20238 / MB,
    dependencyPushMb: 208810522 / MB,
    codeSeconds: 0.881,
    dependencySeconds: 20.827
  }
};

/** Seconds to package the same generated API from nothing, by its number of Lambda functions. */
export const functionBuilds: Array<{ functions: number; stacktape: number; cdk: number; serverless: number }> = [
  { functions: 1, stacktape: 0.278, cdk: 2.056, serverless: 3.483 },
  { functions: 5, stacktape: 0.297, cdk: 2.629, serverless: 3.678 },
  { functions: 10, stacktape: 0.317, cdk: 3.499, serverless: 3.958 },
  { functions: 25, stacktape: 0.366, cdk: 6.132, serverless: 4.117 },
  { functions: 50, stacktape: 0.44, cdk: 9.955, serverless: 4.693 }
];

export const PACKAGING_SOURCE = 'github.com/stacktape/packaging-benchmark, September 2026.';
