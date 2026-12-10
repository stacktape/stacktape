import {
  REAL_PROJECT_APPLICATION_STRESS_CASES,
  REAL_PROJECT_CORPUS,
  REAL_PROJECT_PLATFORM_STRESS_CASES,
  type RealProjectCorpusCase
} from '../init-real-project-corpus-cases';
import type { QualificationCaseManifest } from './contracts';

export const SMOKE_CASE_IDS = [
  'serverless-node-dynamodb-rest',
  'heroku-node-getting-started',
  'docker-fastapi',
  'railway-go-mux',
  // A real Node application with a worker and Redis that packages end to end; the Next.js SaaS starters cannot
  // (their builds push a schema or validate the runtime environment), so they stay in the release set as import-only.
  'railway-fastify-bullmq'
] as const;

export type AwsQualificationScenario = {
  id: string;
  runner:
    | 'packaging'
    | 'init'
    | 'alias-publication'
    | 'nat-instance'
    | 'nat-switch'
    | 'nat-single'
    | 'dev-mode'
    | 'container-fast-deploy'
    | 'release-command'
    | 'database-resize'
    | 'scoped-access'
    | 'alarm-notifications'
    | 'static-site'
    | 'batch-job'
    | 'durable-workflows'
    | 'fargate-spot'
    | 'tunnel'
    | 'tunnel-websockets'
    | 'dev-public'
    | 'dev-public-websockets'
    | 'v3-upgrade';
  fixture?: 'express-basic' | 'express-postgres-migration' | 'vite-static' | 'fastapi-basic';
  policy: 'routine' | 'periodic' | 'deep';
  costClass: 'negligible' | 'low' | 'medium' | 'high';
  coverage: readonly string[];
  reason: string;
};

export const AWS_QUALIFICATION_SCENARIOS: readonly AwsQualificationScenario[] = [
  {
    id: 'lambda-packaging-update',
    runner: 'packaging',
    policy: 'routine',
    costClass: 'negligible',
    coverage: ['lambda', 'function-url', 'shared-layer', 'no-op-update', 'environment-update', 'cleanup'],
    reason:
      'The existing packaging canary proves artifact identity, live invocation, no-op redeploy, update, and cleanup.'
  },
  {
    id: 'lambda-alias-configuration-update',
    runner: 'alias-publication',
    policy: 'routine',
    costClass: 'negligible',
    coverage: ['lambda', 'codedeploy-alias', 'version-publication', 'environment-update', 'no-op-update', 'cleanup'],
    reason:
      'A configuration-only change must publish a version the alias serves, and an unchanged redeploy must publish none.'
  },
  {
    id: 'durable-workflows',
    runner: 'durable-workflows',
    policy: 'routine',
    costClass: 'negligible',
    coverage: [
      'lambda',
      'durable-functions',
      'version-publication',
      'fast-deploy',
      'alarms',
      'delete-guard',
      'cleanup'
    ],
    reason:
      'A run must keep the code it started on across a fast deploy, a failed run must raise the built-in alarm, and deleting a workflow with runs in progress must need confirmation.'
  },
  {
    id: 'nat-instance-failover',
    runner: 'nat-instance',
    policy: 'periodic',
    costClass: 'low',
    coverage: ['vpc', 'nat-instance', 'lambda-vpc-egress', 'failover', 'rolling-update', 'no-op-update', 'cleanup'],
    reason:
      "NAT instances must forward a VPC function's traffic, fail over to the other zone when one dies, come back, and survive a rolling replacement."
  },
  {
    id: 'nat-kind-switch',
    runner: 'nat-switch',
    policy: 'periodic',
    costClass: 'low',
    coverage: ['vpc', 'nat-gateway', 'nat-instance', 'nat-kind-switch', 'probe-failover', 'cleanup'],
    reason:
      'Switching an existing stack between NAT gateways, two instances and one instance must keep the VPC and subnets, and a broken instance must be rerouted around and replaced.'
  },
  {
    id: 'nat-single-default',
    runner: 'nat-single',
    policy: 'periodic',
    costClass: 'low',
    coverage: ['vpc', 'nat-instance', 'lambda-vpc-egress', 'default-instance-size', 'instance-replacement', 'cleanup'],
    reason:
      "A single NAT instance of the default size must boot, forward a VPC function's traffic, and do the same again after it is replaced, as it does on every wake of a sleeping stage."
  },
  {
    id: 'fargate-spot-switch',
    runner: 'fargate-spot',
    policy: 'periodic',
    costClass: 'low',
    coverage: ['container', 'web-service', 'http-api-gateway', 'fargate-spot', 'capacity-provider-switch', 'cleanup'],
    reason:
      'Turning `useSpotInstances` on, to an on-demand base and off again must keep the same ECS service serving, with its tasks on the expected capacity.'
  },
  {
    id: 'container-fast-deploy-serving',
    runner: 'container-fast-deploy',
    policy: 'periodic',
    costClass: 'low',
    coverage: ['container', 'web-service', 'load-balancer', 'http-api-gateway', 'fast-deploy', 'timing', 'cleanup'],
    reason:
      'A code-only container deploy must finish once the new release serves through the load balancer and API Gateway, without failed requests, and report how long each phase took.'
  },
  {
    id: 'release-command-serving',
    runner: 'release-command',
    policy: 'periodic',
    costClass: 'medium',
    coverage: ['container', 'web-service', 'worker-service', 'relational-database', 'fast-deploy', 'cleanup'],
    reason:
      'A release command must run once in the deployed image inside the VPC before workloads get the new code, stop the deploy when it fails with the old code serving, and not rerun on a rollback.'
  },
  {
    id: 'database-resize-short-pause',
    runner: 'database-resize',
    policy: 'deep',
    costClass: 'medium',
    coverage: ['relational-database', 'aurora', 'rds', 'blue-green', 'resize', 'interrupted-operation', 'cleanup'],
    reason:
      'A database must change size with a pause of seconds, keep every acknowledged write and stay recoverable to a time before the switch when the CLI is killed after any step, and the following deploy must not touch it.'
  },
  {
    id: 'dev-mode-local-loop',
    runner: 'dev-mode',
    policy: 'routine',
    costClass: 'negligible',
    coverage: [
      'dev',
      'dev-stack',
      'local-container',
      'local-postgres',
      'local-redis',
      'dev-server',
      'agent-mode',
      'pty',
      'cleanup'
    ],
    reason:
      'dev starts, rebuilds and stops a container, a local database and a dev server against a real dev stack, leaving nothing running.'
  },
  {
    id: 'lambda-http-api-scoped-access',
    runner: 'scoped-access',
    policy: 'routine',
    costClass: 'negligible',
    coverage: [
      'lambda',
      'http-api',
      'default-domain',
      'connect-to-iam',
      'iam-revocation',
      'secret-dynamic-reference',
      'cleanup'
    ],
    reason: 'Only real IAM shows that connectTo grants exactly its targets and that an update revokes a removed target.'
  },
  {
    id: 'alarm-inline-channels-in-account',
    runner: 'alarm-notifications',
    policy: 'routine',
    costClass: 'negligible',
    coverage: [
      'lambda',
      'cloudwatch-alarm',
      'eventbridge',
      'service-lambda',
      'notification-delivery',
      'secret-dynamic-reference',
      'console-report',
      'cleanup'
    ],
    reason:
      'Only a real alarm, EventBridge rule and service Lambda role show that inline channels are delivered from the account once per event and that the Console report carries no channel credentials.'
  },
  {
    id: 'hosting-bucket-cdn-update',
    runner: 'static-site',
    policy: 'routine',
    costClass: 'negligible',
    coverage: ['hosting-bucket', 'cloudfront', 'cdn-invalidation', 'content-update', 'edge-functions', 'cleanup'],
    reason:
      'Only a real distribution shows that a redeploy invalidates cached pages and that deletion removes edge functions.'
  },
  {
    id: 'batch-job-sqs-run',
    runner: 'batch-job',
    policy: 'routine',
    costClass: 'low',
    coverage: ['batch-job', 'compute-environment', 'sqs-trigger', 'pre-deployment-validation', 'cleanup'],
    reason:
      'Only AWS Batch shows which compute environment images it still accepts; it refused Amazon Linux 2 with no change on our side.'
  },
  {
    id: 'tunnel-public-endpoint',
    runner: 'tunnel',
    policy: 'routine',
    costClass: 'negligible',
    coverage: ['tunnel', 'function-url-streaming', 'sqs', 'dynamodb', 'in-place-update', 'cleanup'],
    reason:
      'Only a real function URL shows that a streamed response reaches a visitor as it is written, and only real SQS and DynamoDB give the latency and the request counts the tunnel price rests on.'
  },
  {
    id: 'tunnel-websockets',
    runner: 'tunnel-websockets',
    policy: 'routine',
    costClass: 'low',
    coverage: ['tunnel', 'cloudfront', 'vpc-origin', 'websockets', 'dev-network', 'cleanup'],
    reason:
      'Only a real CloudFront VPC origin shows that WebSockets and streamed bodies reach the dev box, that a stopped box gets the offline page within seconds, and that the VPC origin and the network delete cleanly.'
  },
  {
    id: 'dev-public-urls',
    runner: 'dev-public',
    policy: 'routine',
    costClass: 'negligible',
    coverage: ['dev-mode', 'tunnel', 'function-url-streaming', 'web-service', 'hosting-bucket', 'cleanup'],
    reason:
      'Only a real dev stack shows that a deployed function reaches a container on the developer machine at its public URL, and that the address survives restarts with and without --public.'
  },
  {
    id: 'dev-public-websockets',
    runner: 'dev-public-websockets',
    policy: 'routine',
    costClass: 'low',
    coverage: ['dev-mode', 'tunnel', 'cloudfront', 'vpc-origin', 'websockets', 'dev-network', 'web-service', 'cleanup'],
    reason:
      'Only a real CloudFront distribution in a dev stack shows that WebSockets reach a container on the developer machine, that the address survives restarts and a stopped box, and that changing its kind replaces it only after confirmation.'
  },
  {
    id: 'v3-upgrade-customer-shapes',
    runner: 'v3-upgrade',
    policy: 'deep',
    costClass: 'medium',
    coverage: [
      'v3-upgrade',
      'web-service',
      'multi-container-workload',
      'relational-database',
      'raw-cloudformation',
      'cdn',
      'edge-functions',
      'batch-job',
      'alarms',
      'fast-deploy',
      'cleanup'
    ],
    reason:
      'Only a real update of stacks that the released 3.x CLIs created shows what the first v4 deploy replaces and whether the applications and their data survive it.'
  },
  {
    id: 'init-static-site',
    runner: 'init',
    fixture: 'vite-static',
    policy: 'routine',
    costClass: 'low',
    coverage: ['init', 'vite', 'hosting-bucket', 'cloudfront', 'https-health', 'cleanup'],
    reason: 'A static site is inexpensive and exercises the complete init-to-CDN path.'
  },
  {
    id: 'init-node-container',
    runner: 'init',
    fixture: 'express-basic',
    policy: 'periodic',
    costClass: 'medium',
    coverage: ['init', 'node', 'container', 'web-service', 'load-balancer', 'https-health', 'cleanup'],
    reason: 'This proves the common container web-service path without provisioning a database.'
  },
  {
    id: 'init-python-container',
    runner: 'init',
    fixture: 'fastapi-basic',
    policy: 'periodic',
    costClass: 'medium',
    coverage: ['init', 'python', 'container', 'web-service', 'load-balancer', 'https-health', 'cleanup'],
    reason: 'This catches non-Node buildpack and container-runtime regressions.'
  },
  {
    id: 'init-postgres-migration',
    runner: 'init',
    fixture: 'express-postgres-migration',
    policy: 'deep',
    costClass: 'high',
    coverage: ['init', 'container', 'postgres', 'secret', 'vpc', 'migration', 'https-health', 'cleanup'],
    reason:
      'The slowest lane is reserved for release candidates because relational infrastructure dominates time and cost.'
  }
];

const stressCases = [...REAL_PROJECT_PLATFORM_STRESS_CASES, ...REAL_PROJECT_APPLICATION_STRESS_CASES];
const importOnlyCaseIds = new Set([
  // This pinned Vercel starter uses Next 14. OpenNext used to refuse it as past the Next.js support policy; packaging now
  // passes OpenNext's unsupported-version flag and prints a warning instead. The case stays import-only until a package
  // lane run proves that this starter builds.
  'vercel-next-postgres-auth',
  // Nine Aspire services share Directory.Packages.props and project references at the solution root, which the
  // buildpack's single-project .NET build cannot see (documented; a Dockerfile is the supported path). The import
  // lane still proves the nine-service detection.
  'dotnet-eshop',
  // Both validate their environment inside `next build` (Umami's next.config, Formbricks' t3-env schema), so the
  // build needs the real DATABASE_URL and friends before the stack that provides them exists.
  'real-umami',
  'real-formbricks',
  // Its Containerfile's base image pins Debian 11 packages the security archive no longer serves, and its
  // .tool-versions lists conda tools mise cannot install; the web, worker and release detection is the value.
  'real-forem',
  // Its build script is `prisma generate && prisma db push && next build`: the build pushes the schema to a live
  // database, which packaging cannot provide.
  'real-boxyhq-saas-starter'
]);

const fromBuiltInCase = (entry: RealProjectCorpusCase): QualificationCaseManifest => ({
  id: entry.id,
  title: entry.id,
  why: `Pinned ${entry.source} covering ${entry.exercises.join(', ')}.`,
  source: {
    kind: 'git',
    repository: entry.repository,
    commit: entry.commit,
    ...(entry.subdirectory === undefined ? {} : { subdirectory: entry.subdirectory }),
    // Built-in cases are cloned only for qualification and are never redistributed. New external
    // manifests must provide their project's actual license explicitly.
    license: 'upstream-project-license'
  },
  origin: entry.source,
  tags: [...entry.exercises],
  lanes: importOnlyCaseIds.has(entry.id) ? ['import'] : ['import', 'package'],
  expect: {
    resourceTypes: { ...entry.expect.resourceTypes },
    ...(entry.expect.dependencyKinds === undefined ? {} : { dependencyKinds: { ...entry.expect.dependencyKinds } }),
    serviceCount: entry.expect.serviceCount,
    httpServiceCount: entry.expect.httpServiceCount,
    ...(entry.expect.existingDeployments === undefined
      ? {}
      : { existingDeployments: [...entry.expect.existingDeployments] }),
    ...(entry.expect.requiredConfig === undefined ? {} : { requiredConfig: [...entry.expect.requiredConfig] }),
    ...(entry.expect.forbiddenConfig === undefined ? {} : { forbiddenConfig: [...entry.expect.forbiddenConfig] }),
    ...(entry.expect.requiredGapPatterns === undefined
      ? {}
      : { requiredGapPatterns: [...entry.expect.requiredGapPatterns] }),
    ...(entry.expect.forbiddenGapPatterns === undefined
      ? {}
      : { forbiddenGapPatterns: [...entry.expect.forbiddenGapPatterns] }),
    ...(entry.expect.forbidCurrentlyHostedDependencies === undefined
      ? {}
      : { forbidCurrentlyHostedDependencies: entry.expect.forbidCurrentlyHostedDependencies })
  },
  deployment: {
    policy: 'never',
    costClass: 'high',
    reason: 'Real projects are packaged in full; AWS behavior is sampled through the explicit archetype scenarios.'
  }
});

export const BUILT_IN_RELEASE_CASES: readonly QualificationCaseManifest[] = REAL_PROJECT_CORPUS.map(fromBuiltInCase);
export const BUILT_IN_STRESS_CASES: readonly QualificationCaseManifest[] = stressCases.map(fromBuiltInCase);
export const BUILT_IN_CASES: readonly QualificationCaseManifest[] = [
  ...BUILT_IN_RELEASE_CASES,
  ...BUILT_IN_STRESS_CASES
];

export const casesForPreset = (preset: 'smoke' | 'release' | 'stress' | 'all'): QualificationCaseManifest[] => {
  if (preset === 'release') return [...BUILT_IN_RELEASE_CASES];
  if (preset === 'stress') return [...BUILT_IN_STRESS_CASES];
  if (preset === 'all') return [...BUILT_IN_CASES];
  return SMOKE_CASE_IDS.map((id) => {
    const entry = BUILT_IN_CASES.find((candidate) => candidate.id === id);
    if (entry === undefined) throw new Error(`Smoke qualification case ${id} is missing from the built-in corpus.`);
    return entry;
  });
};
