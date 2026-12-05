/**
 * Scenes for release posts, recorded by the tapes in apps/website/media/tapes/v4-*.tape. Like `tui-demo.ts`, it drives
 * the CLI's real presentation layer with synthetic data: no AWS calls, no Stacktape account, no config file.
 *
 *   bun scripts/release-demo.ts deploy-no-account [speed]       first deploy of my-app/dev without a Stacktape login
 *   bun scripts/release-demo.ts fast-deploy [speed] [1|2]       the same stage twice: config change, then code only
 *   bun scripts/release-demo.ts release-command-failed [speed]  a deploy whose release command fails
 *   bun scripts/release-demo.ts dev-public [speed]              the dev dashboard with a public URL (`--public all`)
 *
 * What is real and what is synthetic:
 * - The progress view, the completion block, the fatal error box and the dev dashboard are the CLI's own.
 * - The cost estimate is computed by the CLI's estimator from the prices bundled with it, for the configuration below,
 *   and printed by its formatter. The account-free hint, the reason for a CloudFormation deploy, the change summary,
 *   the resource links, the release command runner and the public URL session are the CLI's own code, given fake AWS
 *   clients that answer with fixed data.
 * - Event descriptions and their final messages are the strings the deploy command passes to the progress view; each
 *   is marked with the file that passes it. Durations and counts are synthetic.
 *
 * The demo's clock (`Date.now`) runs faster while the scene waits for AWS, so the durations the progress view prints
 * are in the range of a real run instead of the seconds the recording takes. They are set in `AWS_WAIT_MS`.
 */
import { plugin } from 'bun';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diffTemplate } from '@aws-cdk/cloudformation-diff';
import { stringify } from 'yaml';
import type { StacktapeConfig } from '@stacktape/config';
import { createStacktapeOpenTuiBuildPlugin } from '@scripts/support/opentui-loader';
import { globalStateManager } from '@application-services/global-state-manager';
import type { LoggableEventType } from '@application-services/operation-manager';
import { tuiManager } from '@application-services/tui-manager';
import { devTuiManager } from '@application-services/tui-manager/dev/manager';
import { configManager } from '@domain-services/config-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { packagingManager } from '@domain-services/packaging-manager';
import type { ResolvedReleaseCommand } from '@domain-services/config-manager/utils/release-commands';
import { buildDeploymentChangePlan, formatDeploymentChangePlanSummary } from '@domain-services/deployment-change-plan';
import { computeDeployPrice } from '@domain-services/price-estimate/deploy-price';
import { printStackPrice } from '@domain-services/price-estimate/stack-price';
import { deploySuggestsSleep } from '@domain-services/stacktape-features/stage-power-feature';
import { planReleaseCommands, runReleaseCommandsDirectly } from '@domain-services/release-command';
import { normalizeCliError } from '@application-services/application-manager';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { packagingMessages } from '@stacktape/packaging/runtime-contracts';
import { showConsoleHintsAfterDeploy } from '../src/commands/_utils/console-hints';
import { fastDeploySummary } from '../src/commands/deploy/fast-deploy';
import { resetPublicUrlSession, servePublicUrl, startPublicUrlSession } from '../src/commands/dev/public-urls';
import { describeDevBoxStatus } from '../src/commands/dev/parallel-runner';

plugin(createStacktapeOpenTuiBuildPlugin());

// Nothing in a scene may reach the network. A call that tries fails instead.
globalThis.fetch = (async () => {
  throw new Error('release-demo makes no network requests');
}) as unknown as typeof fetch;

/** Pacing multiplier from argv[3]: `release-demo deploy-no-account 2` runs at half speed. */
const SPEED = Math.max(0.1, Number(process.argv[3]) || 1);

// ---------------------------------------------------------------------------------------------------------------------
// The clock
// ---------------------------------------------------------------------------------------------------------------------

// Monotonic: a wall clock that steps back (WSL corrects its clock while it runs) would be multiplied by the rate.
const realNow = () => performance.timeOrigin + performance.now();
let anchorReal = realNow();
let anchorVirtual = anchorReal;
let clockRate = 1;
const virtualNow = () => anchorVirtual + (realNow() - anchorReal) * clockRate;
Date.now = () => Math.round(virtualNow());

/** From now on, one real second shows as `rate` seconds in the durations the progress view prints. */
const setClockRate = (rate: number) => {
  anchorVirtual = virtualNow();
  anchorReal = realNow();
  clockRate = rate / SPEED;
};

/**
 * How long each kind of AWS work shows in the progress view. The scene spends a few seconds on each; the clock makes up
 * the difference.
 */
const AWS_WAIT_MS = {
  /** A Railpack image build of a small Node.js service. */
  imageBuild: 43_600,
  /** Pushing the image layers that changed. */
  upload: 9_400,
  /** CloudFormation creating a stack with a PostgreSQL instance. */
  createStack: 401_000,
  /** CloudFormation updating a task definition and rolling the service. */
  updateStack: 232_000,
  /** A direct ECS update until the new tasks are registered. */
  ecsRollout: 58_300
};

/** Spends `realMs` of the scene while the progress view counts `showsAsMs`. */
const waitShowing = async (realMs: number, showsAsMs: number) => {
  setClockRate(showsAsMs / realMs);
  await sleep(realMs);
  setClockRate(1);
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms * SPEED));

// ---------------------------------------------------------------------------------------------------------------------
// The project: my-app in eu-west-1, with a web service, a PostgreSQL database and a bucket
// ---------------------------------------------------------------------------------------------------------------------

const PROJECT = 'my-app';
const STAGE = 'dev';
const REGION = 'eu-west-1';
const STACK_NAME = `${PROJECT}-${STAGE}`;
const ACCOUNT_ID = '123456789012';
const API_URL = 'https://abcdefghij.execute-api.eu-west-1.amazonaws.com';
const HEADER = { projectName: PROJECT, stageName: STAGE, region: REGION } as const;

const config = ({ logLevel = 'info' }: { logLevel?: string } = {}) =>
  ({
    resources: {
      api: {
        type: 'web-service',
        properties: {
          packaging: { type: 'buildpack', properties: { sourceDirectoryPath: '.', startCommand: 'npm start' } },
          resources: { cpu: 0.25, memory: 512 },
          scaling: { minInstances: 1, maxInstances: 2 },
          environment: [{ name: 'LOG_LEVEL', value: logLevel }],
          connectTo: ['db', 'uploads'],
          releaseCommand: 'npx prisma migrate deploy'
        }
      },
      db: {
        type: 'relational-database',
        properties: {
          credentials: { masterUserPassword: "$Secret('db-password')" },
          engine: {
            type: 'postgres',
            properties: { version: '17', primaryInstance: { instanceSize: 'db.t4g.micro' } }
          },
          accessibility: { accessibilityMode: 'vpc' }
        }
      },
      uploads: { type: 'bucket', properties: {} }
    }
  }) as unknown as StacktapeConfig;

/** CloudFormation resources of the stack, by their real logical names. */
const API_TASK_DEFINITION = cfLogicalNames.ecsTaskDefinition('api');
const STACK_RESOURCES = [
  cfLogicalNames.vpc(),
  cfLogicalNames.bucket('uploads'),
  cfLogicalNames.dbSubnetGroup('db'),
  cfLogicalNames.dbSecurityGroup('db'),
  cfLogicalNames.ecsCluster('api'),
  cfLogicalNames.ecsTaskRole('api'),
  API_TASK_DEFINITION,
  cfLogicalNames.dbInstance('db'),
  cfLogicalNames.ecsService('api', false),
  cfLogicalNames.releaseCommandCustomResource('api')
];

/** The deploy prints the estimate the CLI computes for the configuration, locally, from its bundled prices. */
const printPrice = async ({
  newConfig,
  deployed
}: {
  newConfig: StacktapeConfig;
  deployed?: { version: string; config: StacktapeConfig };
}) => {
  const price = await computeDeployPrice({
    newConfig,
    region: REGION,
    deployedVersion: deployed?.version,
    readDeployedConfig: async () => (deployed ? stringify(deployed.config) : undefined),
    suggestSleepFor: deploySuggestsSleep({
      sleep: undefined,
      preview: false,
      region: REGION,
      stageName: STAGE,
      explicitStageType: undefined,
      consoleStageType: undefined
    })
      ? STAGE
      : undefined
  });
  printStackPrice(tuiManager, price);
};

/** `Infrastructure changes: …`: the change plan the deploy builds, for the given Stacktape resource changes. */
const printChangePlan = ({
  action,
  changes,
  version,
  previousVersion
}: {
  action: 'create' | 'update';
  changes: { resourceName: string; resourceType: string; action: 'create' | 'update' }[];
  version: string;
  previousVersion?: string;
}) => {
  const template = { Resources: Object.fromEntries(changes.map(({ resourceName }) => [resourceName, {}])) } as never;
  const plan = buildDeploymentChangePlan({
    cliVersion: '4.1.0',
    target: { awsAccountId: ACCOUNT_ID, region: REGION, projectName: PROJECT, stage: STAGE, stackName: STACK_NAME },
    action,
    changeEvidence: 'local-template-diff',
    deploymentVersion: version,
    ...(action === 'update'
      ? {
          stackId: `arn:aws:cloudformation:${REGION}:${ACCOUNT_ID}:stack/${STACK_NAME}/0f1e2d3c`,
          previousDeploymentVersion: previousVersion,
          previousTemplate: { Resources: {} } as never
        }
      : {}),
    template,
    artifacts: [],
    resourceChanges: changes.map((change) => ({
      ...change,
      highlights: [],
      willReplace: [],
      mayReplace: [],
      changedChildCount: 1
    })),
    dangerousResources: []
  });
  tuiManager.info(formatDeploymentChangePlanSummary(plan));
};

/** The first events of every deploy (global-state-manager, config-manager and cloudformation-stack-manager). */
const runInitialize = async ({ firstDeploy, pace = 1 }: { firstDeploy: boolean; pace?: number }) => {
  tuiManager.setPhase('INITIALIZE');
  tuiManager.startEvent({ eventType: 'LOAD_AWS_CREDENTIALS', description: 'Loading AWS credentials' });
  await sleep(250 * pace);
  tuiManager.finishEvent({
    eventType: 'LOAD_AWS_CREDENTIALS',
    finalMessage: `AWS credentials loaded for AWS account ${ACCOUNT_ID} (standard AWS credential chain)`
  });
  tuiManager.startEvent({ eventType: 'LOAD_CONFIG_FILE', description: 'Loading configuration' });
  await sleep(200 * pace);
  tuiManager.finishEvent({ eventType: 'LOAD_CONFIG_FILE' });
  tuiManager.startEvent({ eventType: 'LOAD_METADATA_FROM_AWS', description: 'Loading metadata from AWS' });
  const children: { eventType: LoggableEventType; description: string; instanceId: string }[] = [
    { eventType: 'FETCH_STACK_DATA', description: 'Fetching stack data', instanceId: 'Stack data' },
    { eventType: 'FETCH_BUDGET_INFO', description: 'Fetching budget info', instanceId: 'Cost budgets' },
    { eventType: 'FETCH_DOMAIN_STATUSES', description: 'Fetching domain statuses', instanceId: 'Domain statuses' },
    ...(firstDeploy
      ? []
      : [
          {
            eventType: 'FETCH_PREVIOUS_ARTIFACTS' as const,
            description: 'Fetching previous deployment artifacts',
            instanceId: 'Previous artifacts'
          }
        ])
  ];
  for (const child of children) tuiManager.startEvent({ ...child, parentEventType: 'LOAD_METADATA_FROM_AWS' });
  await sleep(500 * pace);
  for (const { eventType, instanceId } of children) {
    tuiManager.finishEvent({ eventType, instanceId, parentEventType: 'LOAD_METADATA_FROM_AWS' });
  }
  tuiManager.finishEvent({ eventType: 'LOAD_METADATA_FROM_AWS', finalMessage: 'AWS metadata loaded' });
  tuiManager.finishPhase();
  // commands/deploy/index.ts: without an account, error tracking is off.
  tuiManager.info('Error tracking: off (error tracking needs the Stacktape Console).');
};

/** Packaging the web service's image (packaging-manager, packaging/image/railpack.ts). */
const runPackage = async ({
  imageSizeMb,
  buildMs,
  whileBuilding
}: {
  imageSizeMb: number;
  buildMs: number;
  /** Runs once the image build is under way. */
  whileBuilding?: () => void;
}) => {
  tuiManager.startEvent({ eventType: 'PACKAGE_ARTIFACTS', description: 'Packaging workloads' });
  const child = { parentEventType: 'PACKAGE_ARTIFACTS', instanceId: 'api', label: 'api' } as const;
  tuiManager.startEvent({
    ...child,
    eventType: 'BUILD_IMAGE',
    description: 'Detecting the build with Railpack and calculating checksum for caching'
  });
  await waitShowing(buildMs * 0.3, AWS_WAIT_MS.imageBuild * 0.1);
  tuiManager.updateEvent({ ...child, eventType: 'BUILD_IMAGE', description: 'Building docker image with Railpack' });
  whileBuilding?.();
  await waitShowing(buildMs * 0.7, AWS_WAIT_MS.imageBuild * 0.9);
  tuiManager.finishEvent({
    ...child,
    eventType: 'BUILD_IMAGE',
    finalMessage: packagingMessages.containerImage(imageSizeMb)
  });
  tuiManager.finishEvent({ eventType: 'PACKAGE_ARTIFACTS', finalMessage: 'Packaged 1 workload' });
  tuiManager.startEvent({ eventType: 'RESOLVE_CONFIG', description: 'Preparing infrastructure template' });
  await sleep(300);
  tuiManager.finishEvent({
    eventType: 'RESOLVE_CONFIG',
    finalMessage: 'Infrastructure template prepared (38 AWS resources)'
  });
};

const runUpload = async ({ ms }: { ms: number }) => {
  tuiManager.setPhase('UPLOAD');
  tuiManager.startEvent({ eventType: 'UPLOAD_DEPLOYMENT_ARTIFACTS', description: 'Uploading deployment artifacts' });
  await waitShowing(ms, AWS_WAIT_MS.upload);
  tuiManager.finishEvent({ eventType: 'UPLOAD_DEPLOYMENT_ARTIFACTS', finalMessage: 'Deployment artifacts uploaded' });
};

/** CloudFormation progress, in the shape cloudformation-stack-manager reports it. */
const runStackProgress = async ({
  action,
  resources,
  stepMs,
  showsAsMs
}: {
  action: 'create' | 'update';
  resources: string[];
  stepMs: number;
  showsAsMs: number;
}) => {
  tuiManager.setPhase('DEPLOY');
  tuiManager.startEvent({ eventType: 'UPDATE_STACK', description: 'Deploying infrastructure resources' });
  setClockRate(showsAsMs / (stepMs * (resources.length + 1)));
  const counts =
    action === 'create'
      ? { created: resources.length, updated: 0, deleted: 0 }
      : { created: 0, updated: resources.length, deleted: 0 };
  for (let completed = 0; completed <= resources.length; completed++) {
    const inProgress = resources.slice(completed, completed + 2);
    tuiManager.updateEvent({
      eventType: 'UPDATE_STACK',
      additionalMessage: `Progress: ${completed}/${resources.length}`,
      detail: {
        kind: 'cloudformation-progress',
        stackAction: action,
        status: 'active',
        completedCount: completed,
        totalPlanned: resources.length,
        inProgressCount: inProgress.length,
        inProgressResources: inProgress,
        inProgressDetails: inProgress.map((name) => ({ name, action: action === 'create' ? 'CREATE' : 'UPDATE' })),
        recentlyCompleted:
          completed > 0 ? [{ name: resources[completed - 1], action: action === 'create' ? 'CREATE' : 'UPDATE' }] : [],
        waitingResources: resources.slice(completed + 2, completed + 5),
        changeCounts: counts
      } as never
    });
    await sleep(stepMs);
  }
  setClockRate(1);
  tuiManager.finishEvent({ eventType: 'UPDATE_STACK', finalMessage: 'Deployment successful.' });
  tuiManager.finishPhase();
};

const runPostDeploy = async () => {
  tuiManager.setPhase('POST_DEPLOY');
  tuiManager.startEvent({ eventType: 'REFETCH_STACK_DATA', description: 'Fetching stack data' });
  await sleep(400);
  tuiManager.finishEvent({ eventType: 'REFETCH_STACK_DATA', finalMessage: 'Stack data refreshed' });
  tuiManager.finishPhase();
};

/** The stack as the deployed-stack overview knows it: the web service and its HTTP API URL. */
const useDeployedStack = () => {
  Object.assign(deployedStackOverviewManager, {
    stackInfoMap: {
      resources: {
        api: {
          resourceType: 'web-service',
          referencableParams: { url: { value: API_URL } },
          cloudformationChildResources: {},
          _nestedResources: {
            containerWorkload: {
              resourceType: 'multi-container-workload',
              referencableParams: {},
              cloudformationChildResources: { [API_TASK_DEFINITION]: {} }
            }
          }
        },
        db: { resourceType: 'relational-database', referencableParams: {}, cloudformationChildResources: {} },
        uploads: { resourceType: 'bucket', referencableParams: {}, cloudformationChildResources: {} }
      },
      metadata: {}
    }
  });
};

/** What a successful deploy ends with (commands/deploy/index.ts): the result, then the final actions. */
const finishDeploy = async ({ consoleHint }: { consoleHint: boolean }) => {
  tuiManager.setPendingCompletion({
    success: true,
    message: 'DEPLOYMENT SUCCESSFUL',
    links: deployedStackOverviewManager.getResourceLinks()
  });
  tuiManager.commitPendingCompletion();
  await tuiManager.stop();
  if (consoleHint) await showConsoleHintsAfterDeploy({ projectName: PROJECT });
};

const useAccountFreeSession = () => {
  // The hint is shown once per project, as recorded in ~/.stacktape; a fresh home makes this the first time.
  process.env.HOME = mkdtempSync(join(tmpdir(), 'stp-release-demo-'));
  Object.assign(globalStateManager, {
    rawCommands: ['deploy'],
    rawArgs: { projectName: PROJECT, stage: STAGE, region: REGION }
  });
};

// ---------------------------------------------------------------------------------------------------------------------
// Scenes
// ---------------------------------------------------------------------------------------------------------------------

/** `stacktape deploy --project my-app --stage dev --region eu-west-1`, first deploy, no Stacktape login. */
const runDeployNoAccount = async () => {
  useAccountFreeSession();
  useDeployedStack();
  tuiManager.showCommandHeader({ ...HEADER, action: 'DEPLOYING' });
  tuiManager.start({ phases: 'deploy' });

  await runInitialize({ firstDeploy: true });
  // commands/deploy/index.ts creates a new stack's bucket and repository while the workloads build.
  tuiManager.setPhase('BUILD_AND_PACKAGE');
  tuiManager.startEvent({
    eventType: 'CREATE_RESOURCES_FOR_ARTIFACTS',
    description: 'Creating the deployment bucket and image repository'
  });
  await runPackage({
    imageSizeMb: 187.4,
    buildMs: 2000,
    whileBuilding: () => tuiManager.finishEvent({ eventType: 'CREATE_RESOURCES_FOR_ARTIFACTS' })
  });
  await printPrice({ newConfig: config() });
  printChangePlan({
    action: 'create',
    changes: [
      { resourceName: 'api', resourceType: 'web-service', action: 'create' },
      { resourceName: 'db', resourceType: 'relational-database', action: 'create' },
      { resourceName: 'uploads', resourceType: 'bucket', action: 'create' }
    ],
    version: 'v000001'
  });
  tuiManager.finishPhase();
  // Time to read the estimate.
  await sleep(4000);
  await runUpload({ ms: 600 });
  await runStackProgress({
    action: 'create',
    resources: STACK_RESOURCES,
    stepMs: 380,
    showsAsMs: AWS_WAIT_MS.createStack
  });
  await runPostDeploy();
  await finishDeploy({ consoleHint: true });
};

/** The template of the web service's task definition, with the environment the configuration gives it. */
const apiTemplate = ({ logLevel, imageTag }: { logLevel: string; imageTag: string }) => ({
  [API_TASK_DEFINITION]: {
    Type: 'AWS::ECS::TaskDefinition',
    Properties: {
      ContainerDefinitions: [
        {
          Name: 'service-container',
          Image: `${ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com/${STACK_NAME}-repo:api-${imageTag}`,
          Environment: [{ Name: 'LOG_LEVEL', Value: logLevel }]
        }
      ]
    }
  }
});
const IMAGE_REPOSITORY = `${ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com/${STACK_NAME}-repo`;

/** Why the deploy goes through CloudFormation: the CLI's own check of the template diff. */
const printFullDeployReason = (previous: Record<string, unknown>, next: Record<string, unknown>) => {
  const reason = deployedStackOverviewManager.findReasonForFullDeployment({
    cfTemplateDiff: diffTemplate({ Resources: previous }, { Resources: next }),
    builtImageRepositoryUrl: IMAGE_REPOSITORY
  });
  if (reason) tuiManager.info(`Deploying through CloudFormation: ${reason}.`);
  return reason;
};

/** The direct update of the web service (commands/deploy/fast-deploy.ts, commands/_utils/cw-deployment.ts). */
const runFastUpdate = async ({ ms }: { ms: number }) => {
  tuiManager.setPhase('DEPLOY');
  tuiManager.startEvent({ eventType: 'HOTSWAP_UPDATE', description: 'Updating code directly' });
  const child = { parentEventType: 'HOTSWAP_UPDATE', instanceId: 'api', label: 'api' } as const;
  tuiManager.startEvent({
    ...child,
    eventType: 'REGISTER_ECS_TASK_DEFINITION',
    description: 'Registering new task definition'
  });
  await sleep(500);
  tuiManager.finishEvent({
    ...child,
    eventType: 'REGISTER_ECS_TASK_DEFINITION',
    finalMessage: 'New task definition registered'
  });
  tuiManager.startEvent({ ...child, eventType: 'UPDATE_ECS_SERVICE', description: 'Updating ECS service' });
  await waitShowing(ms, AWS_WAIT_MS.ecsRollout);
  tuiManager.finishEvent({ ...child, eventType: 'UPDATE_ECS_SERVICE' });
  tuiManager.finishEvent({ eventType: 'HOTSWAP_UPDATE', finalMessage: fastDeploySummary(1) });
  tuiManager.finishPhase();
};

const runDeployCommandOnce = async (run: () => Promise<void>) => {
  tuiManager.showCommandHeader({ ...HEADER, action: 'DEPLOYING' });
  tuiManager.start({ phases: 'deploy' });
  await run();
};

/**
 * Run 1 changes `LOG_LEVEL`: the task definition changes beyond its image, so the deploy goes through CloudFormation
 * and says why. Run 2 changes only code: the deploy updates the service directly. The tape types the second command
 * after the first ends.
 */
const runFastDeploy = async () => {
  useDeployedStack();
  const before = config({ logLevel: 'info' });
  const after = config({ logLevel: 'debug' });
  const run = process.argv[4] === '2' ? 2 : 1;

  await runDeployCommandOnce(async () => {
    await runInitialize({ firstDeploy: false, pace: 0.1 });
    tuiManager.setPhase('BUILD_AND_PACKAGE');
    if (run === 1) {
      await runPackage({ imageSizeMb: 187.4, buildMs: 500 });
      printFullDeployReason(
        apiTemplate({ logLevel: 'info', imageTag: '7f3a91c2' }),
        apiTemplate({ logLevel: 'debug', imageTag: '7f3a91c2' })
      );
      // Paced for the recording: the estimate that follows is taller than the rest of a 28-row terminal and pushes the
      // reason out of view. In a real run it prints right after the reason.
      await sleep(1500);
      await printPrice({ newConfig: after, deployed: { version: 'v000004', config: before } });
      printChangePlan({
        action: 'update',
        changes: [{ resourceName: 'api', resourceType: 'web-service', action: 'update' }],
        version: 'v000005',
        previousVersion: 'v000004'
      });
      tuiManager.finishPhase();
      await sleep(300);
      await runUpload({ ms: 300 });
      await runStackProgress({
        action: 'update',
        resources: [API_TASK_DEFINITION, cfLogicalNames.ecsService('api', false)],
        stepMs: 450,
        showsAsMs: AWS_WAIT_MS.updateStack
      });
    } else {
      await runPackage({ imageSizeMb: 187.5, buildMs: 600 });
      // No reason: the only change is the image Stacktape built, so the deploy takes the fast path.
      const reason = printFullDeployReason(
        apiTemplate({ logLevel: 'debug', imageTag: '7f3a91c2' }),
        apiTemplate({ logLevel: 'debug', imageTag: 'c04be7d9' })
      );
      if (reason) throw new Error(`A code-only change should not need CloudFormation, but: ${reason}`);
      await printPrice({ newConfig: after, deployed: { version: 'v000005', config: after } });
      tuiManager.finishPhase();
      await sleep(400);
      await runUpload({ ms: 400 });
      await runFastUpdate({ ms: 900 });
    }
    await runPostDeploy();
    await finishDeploy({ consoleHint: false });
  });
};

/** Prisma's output for a migration that cannot be applied, as the task's CloudWatch log returns it. */
const MIGRATION_LOG = [
  'Prisma schema loaded from prisma/schema.prisma',
  'Datasource "db": PostgreSQL database "app", schema "public" at "my-app-dev-db.abcdefghij.eu-west-1.rds.amazonaws.com:5432"',
  '3 migrations found in prisma/migrations',
  'Applying migration `20261208094512_invoice_status_required`',
  'Error: P3018',
  'A migration failed to apply. New migrations cannot be applied before the error is recovered from.',
  'Migration name: 20261208094512_invoice_status_required',
  'Database error code: 23502',
  'ERROR: column "status" of relation "Invoice" contains null values'
];

/**
 * Fake ECS and CloudWatch Logs that run one release task: it starts, prints the migration log over a few seconds and
 * exits with code 1. The release command code polls them exactly as it polls AWS.
 */
const useFakeReleaseTask = ({ exitAfterMs }: { exitAfterMs: number }) => {
  const taskArn = `arn:aws:ecs:${REGION}:${ACCOUNT_ID}:task/${STACK_NAME}-cluster/0f1e2d3c4b5a69788796a5b4c3d2e1f0`;
  let startedAt: number | undefined;
  const elapsed = () => (startedAt === undefined ? 0 : realNow() - startedAt);
  const ecs = {
    send: async (command: { constructor: { name: string } }) => {
      switch (command.constructor.name) {
        case 'ListTasksCommand':
          return { taskArns: [] };
        case 'RunTaskCommand':
          startedAt = realNow();
          return { tasks: [{ taskArn }], failures: [] };
        case 'DescribeTasksCommand': {
          const exited = elapsed() >= exitAfterMs * SPEED;
          return {
            tasks: [
              {
                taskArn,
                lastStatus: 'RUNNING',
                containers: [{ name: 'service-container', lastStatus: 'RUNNING', ...(exited ? { exitCode: 1 } : {}) }]
              }
            ]
          };
        }
        default:
          throw new Error(`The fake ECS client does not answer ${command.constructor.name}.`);
      }
    }
  };
  const logStart = realNow();
  Object.defineProperty(awsSdkManager, 'ecs', { value: { client: () => ecs }, configurable: true });
  Object.defineProperty(awsSdkManager, 's3', {
    // The command last ran for an earlier image, so this deploy runs it.
    value: { getObjectIfExists: async () => ({ body: JSON.stringify({ key: 'earlier-image' }) }) },
    configurable: true
  });
  Object.defineProperty(awsSdkManager, 'observability', {
    value: {
      filterLogEventsPage: async () => {
        if (startedAt === undefined) return { events: [] };
        // The lines arrive spread over the task's run, the error lines when it exits.
        const shown = Math.min(
          MIGRATION_LOG.length,
          Math.floor((elapsed() / (exitAfterMs * SPEED)) * 4) +
            (elapsed() >= exitAfterMs * SPEED ? MIGRATION_LOG.length : 0)
        );
        return {
          events: MIGRATION_LOG.slice(0, shown).map((message, index) => ({
            eventId: `${logStart}-${index}`,
            message
          }))
        };
      }
    },
    configurable: true
  });
};

/** The web service's release command, as the config manager resolves it. */
const releaseCommandOfApi = (): ResolvedReleaseCommand =>
  ({
    workload: {
      name: 'api',
      nameChain: ['api'],
      configParentResourceType: 'web-service',
      containers: [{ name: 'service-container', essential: true, packaging: { type: 'buildpack', properties: {} } }]
    },
    command: 'npx prisma migrate deploy',
    runWhenChanged: [],
    timeoutSeconds: 3300,
    containerName: 'service-container'
  }) as unknown as ResolvedReleaseCommand;

/**
 * A code change with a new migration: a fast deploy, which runs the release command from this machine before it changes
 * any workload (`runReleaseCommandsDirectly`). The command fails, and the deploy stops with the CLI's own error.
 */
const runReleaseCommandFailed = async () => {
  useDeployedStack();
  Object.assign(globalStateManager, {
    rawCommands: ['deploy'],
    rawArgs: { projectName: PROJECT, stage: STAGE, region: REGION },
    invocationId: 'release-demo-0001'
  });
  Object.defineProperty(globalStateManager, 'targetStack', {
    value: { projectName: PROJECT, stage: STAGE, stackName: STACK_NAME },
    configurable: true
  });
  Object.defineProperty(configManager, 'releaseCommands', { get: () => [releaseCommandOfApi()], configurable: true });
  Object.assign(packagingManager, { getPackagingOutputForJob: () => ({ digest: 'sha256:c04be7d9' }) });
  useFakeReleaseTask({ exitAfterMs: 3600 });

  try {
    await runDeployCommandOnce(async () => {
      await runInitialize({ firstDeploy: false, pace: 0.3 });
      tuiManager.setPhase('BUILD_AND_PACKAGE');
      await runPackage({ imageSizeMb: 187.6, buildMs: 1400 });
      await planReleaseCommands({ skip: false, stackExists: true, bucketName: `${STACK_NAME}-deployment-bucket` });
      const after = config({ logLevel: 'debug' });
      await printPrice({ newConfig: after, deployed: { version: 'v000006', config: after } });
      tuiManager.finishPhase();
      await sleep(1500);
      await runUpload({ ms: 600 });
      tuiManager.setPhase('DEPLOY');
      await runReleaseCommandsDirectly({
        registerTaskDefinition: async () => ({
          taskDefinitionArn: `arn:aws:ecs:${REGION}:${ACCOUNT_ID}:task-definition/${STACK_NAME}-api-release:7`,
          cluster: `${STACK_NAME}-cluster`
        })
      });
    });
  } catch (error) {
    // Mirrors applicationManager.gracefullyHandleError: capture, stop, display.
    const stacktapeError = normalizeCliError(error);
    tuiManager.setFatalError(stacktapeError);
    await tuiManager.stop();
    tuiManager.error(stacktapeError);
    process.exitCode = 1;
  }
};

/**
 * `stacktape dev --stage dev --region eu-west-1 --resources all --public all`: the web service runs in a local
 * container, the database in a local PostgreSQL container, and the `webhooks` function in the dev stack in AWS. The
 * public URL session is the CLI's own, with a fake tunnel client.
 */
const runDevPublic = async () => {
  Object.assign(globalStateManager, { rawCommands: ['dev'], rawArgs: {} });
  const publicUrl = 'https://abcdefghijklmnopqrstuvwxyz234567.lambda-url.eu-west-1.on.aws';
  await startPublicUrlSession(
    {
      workloads: [
        {
          name: 'api',
          resourceType: 'web-service',
          endpoint: {
            transport: 'serverless',
            resourceName: 'api',
            url: publicUrl,
            queueUrl: `https://sqs.${REGION}.amazonaws.com/${ACCOUNT_ID}/stp-dev-tunnel-api`,
            tableName: 'stp-dev-tunnel-api',
            functionName: `${STACK_NAME}-api-public`
          }
        }
      ],
      takeOver: false
    },
    {
      startClient: (async (options: { identity: object }) => ({
        started: true,
        client: {
          lease: { ...options.identity, since: realNow(), expiresAt: realNow() + 45_000 },
          ended: new Promise(() => {}),
          stop: async () => {},
          stats: () => ({ inFlight: 0, pollers: 1 })
        }
      })) as never,
      startRelayClient: (async () => {
        throw new Error('not used');
      }) as never,
      createClients: () => ({ sqs: {} as never, dynamo: {} as never, clock: { now: realNow } as never }),
      label: () => 'you (laptop, ~/my-app)'
    } as never
  );

  devTuiManager.start({ projectName: PROJECT, stageName: STAGE });
  devTuiManager.setRebuildHandler(async () => {});
  devTuiManager.addLocalResource({ name: 'db', type: 'postgres' });
  devTuiManager.addSetupStep('dev-box', 'Dev box');
  devTuiManager.addSetupStep('tunnels', 'Relay tunnels');
  devTuiManager.addSetupStep('env-inject', 'Injecting environment');
  devTuiManager.addWorkload({ name: 'api', type: 'container', publicUrl });
  devTuiManager.addWorkload({ name: 'webhooks', type: 'function' });
  devTuiManager.startRenderer();

  devTuiManager.setLocalResourceStatus('db', 'starting');
  devTuiManager.setSetupStepStatus('dev-box', 'running', 'Connecting to the dev box…');
  devTuiManager.setWorkloadStatus('webhooks', 'starting', { statusMessage: 'Deploying...' });
  await sleep(1300);
  devTuiManager.setLocalResourceStatus('db', 'running', { port: 5432 });
  devTuiManager.setSetupStepStatus(
    'dev-box',
    'done',
    describeDevBoxStatus({
      phase: 'ready',
      relay: { controlHost: '127.0.0.1', controlPort: 0, relayHost: '10.42.0.17' }
    })
  );
  await sleep(500);
  devTuiManager.setSetupStepStatus('tunnels', 'done', '1 of 1 tunnel(s)');
  devTuiManager.setSetupStepStatus('env-inject', 'running');
  await sleep(500);
  devTuiManager.setSetupStepStatus('env-inject', 'done');
  devTuiManager.setWorkloadStatus('api', 'starting', { statusMessage: 'Building image...' });
  await sleep(1600);
  devTuiManager.setWorkloadStatus('webhooks', 'running', {
    url: `${API_URL}/webhooks`,
    size: '1.4 MB zipped'
  });
  devTuiManager.log('webhooks', 'Function deployed');
  await sleep(1200);
  devTuiManager.setWorkloadStatus('api', 'running', { port: 3000, url: 'http://localhost:3000', size: '187.4 MB' });
  servePublicUrl('api', { host: '127.0.0.1', port: 3000 } as never);
  devTuiManager.log('api', 'Container started');
  devTuiManager.transitionToRunning();

  const requests = [
    { source: 'api', message: 'GET / 200 14ms' },
    { source: 'api', message: 'POST /api/webhooks/stripe 200 61ms' },
    { source: 'webhooks', message: 'invoked handleStripeEvent (212ms, 128MB)' },
    { source: 'db', message: 'checkpoint complete: wrote 42 buffers' },
    { source: 'api', message: 'GET /api/invoices 200 38ms' }
  ];
  let tick = 0;
  const interval = setInterval(() => {
    const entry = requests[tick % requests.length];
    devTuiManager.log(entry.source, entry.message);
    tick++;
  }, 1100 * SPEED);
  interval.unref();
  // Runs until Ctrl+C.
  await new Promise(() => {});
};

const scenes: Record<string, () => Promise<void>> = {
  'deploy-no-account': runDeployNoAccount,
  'fast-deploy': runFastDeploy,
  'release-command-failed': runReleaseCommandFailed,
  'dev-public': runDevPublic
};

const main = async () => {
  const run = scenes[process.argv[2]];
  if (!run) {
    console.info(`Usage: bun scripts/release-demo.ts <${Object.keys(scenes).join('|')}> [speed-multiplier] [run]`);
    process.exitCode = 1;
    return;
  }
  process.on('SIGINT', () => {
    resetPublicUrlSession();
    process.exit(130);
  });
  tuiManager.init();
  await run();
};

void main();
