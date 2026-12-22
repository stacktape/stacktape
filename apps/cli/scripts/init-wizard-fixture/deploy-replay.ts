/**
 * The fixture's deploy: the JSONL stream `stacktape deploy --agent` writes, for the composed configuration.
 *
 * The records are those of the real stream (`tui-manager/output/jsonl-types.ts`), modelled on captures of real
 * deploys: `phase` records around each phase, `plan` records for the builds and uploads before any starts, `event`
 * records with their `id`, `parentId` and `subject`, the build output of each activity, a `stack` record that plans
 * every AWS resource of the template (from `stack-resources.json`, recorded from real synthesis) with its owner and the
 * CLI's usual time, and a `resource` record for each change CloudFormation reports, in the order and roughly the time
 * AWS takes: the network and roles first, a database last and longest. Times run faster than AWS: `paced` plays a
 * first deploy in about half a minute, `instant` as fast as the page can take it.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Emit = (event: Record<string, unknown>) => void;

/** Where a deploy can wait, by what it is doing then. */
export type DeployHoldPoint = 'starting' | 'preparing' | 'building' | 'uploading' | 'stack' | 'creating' | 'finishing';

export type DeployReplayOptions = {
  /** The configuration's resources, by name. */
  resources: Array<[name: string, type: string]>;
  accountId: string;
  /** Signed out, the deploy reads the machine's AWS profile; signed in, the account connected to Stacktape. */
  accountFree: boolean;
  pace: 'paced' | 'instant';
  /** `held` waits for `release` before the slowest resource finishes; `fail` stops with the app's crash. */
  outcome: 'succeed' | 'fail' | 'held';
  /** The resource whose start fails, for `fail`. */
  failedResource: string;
  failureMessage: { log: string; result: string };
  release: () => Promise<void>;
  /** Waits at each of these for `release`, then goes on. */
  holds?: readonly DeployHoldPoint[];
  /** A `fail` outcome stops while building, before anything is created. */
  failsWhileBuilding?: boolean;
  /** It fails in the hook that runs after the deploy, with everything on AWS in place. */
  failsAfterDeploy?: boolean;
  /** The stack is already there: CloudFormation updates it. */
  updates?: boolean;
  /** Logs a few warnings on the way. */
  warnings?: boolean;
  emit: Emit;
};

type Catalog = {
  shared: Array<[string, string]>;
  sharedFor: Record<string, Array<[string, string]>>;
  types: Record<string, Array<[string, string]>>;
};

const catalog = JSON.parse(readFileSync(join(import.meta.dir, 'stack-resources.json'), 'utf8')) as Catalog;

/**
 * When CloudFormation can start a resource and roughly how long AWS takes, in seconds. A resource waits for the lower
 * waves of its own part of the app and of the stack's shared resources.
 */
const TIMING: Readonly<Record<string, readonly [wave: number, seconds: number]>> = {
  'AWS::EC2::VPC': [0, 14],
  'AWS::EC2::InternetGateway': [0, 16],
  'AWS::Logs::LogGroup': [0, 2],
  'AWS::IAM::Role': [0, 17],
  'AWS::CloudFront::CachePolicy': [0, 3],
  'AWS::CloudFront::OriginRequestPolicy': [0, 3],
  'AWS::CloudFront::CloudFrontOriginAccessIdentity': [0, 4],
  'AWS::CloudFront::Function': [0, 7],
  'AWS::RDS::DBParameterGroup': [0, 5],
  'AWS::SSM::Document': [0, 3],
  'AWS::ECS::Cluster': [0, 7],
  'AWS::S3::Bucket': [0, 23],
  'AWS::SQS::Queue': [0, 12],
  'AWS::DynamoDB::GlobalTable': [0, 48],
  'AWS::ApiGatewayV2::Api': [0, 4],
  'AWS::EFS::FileSystem': [0, 11],
  'AWS::Events::Rule': [0, 34],
  'AWS::EC2::VPCGatewayAttachment': [1, 17],
  'AWS::EC2::Subnet': [1, 5],
  'AWS::EC2::RouteTable': [1, 3],
  'AWS::EC2::SecurityGroup': [1, 6],
  'AWS::Lambda::Function': [1, 9],
  'AWS::IAM::Policy': [1, 16],
  'AWS::S3::BucketPolicy': [1, 2],
  'AWS::EC2::LaunchTemplate': [1, 4],
  'AWS::ECS::TaskDefinition': [1, 3],
  'AWS::ApiGatewayV2::Stage': [1, 3],
  'AWS::ServiceDiscovery::PrivateDnsNamespace': [1, 48],
  'AWS::EC2::Route': [2, 3],
  'AWS::EC2::SubnetRouteTableAssociation': [2, 2],
  'AWS::RDS::DBSubnetGroup': [2, 3],
  'AWS::Lambda::Url': [2, 2],
  'AWS::Lambda::Permission': [2, 3],
  'AWS::Lambda::EventSourceMapping': [2, 14],
  'AWS::CloudFormation::CustomResource': [2, 9],
  'AWS::EFS::MountTarget': [2, 85],
  'AWS::ApiGatewayV2::VpcLink': [2, 120],
  'AWS::ApiGatewayV2::DomainName': [2, 8],
  'AWS::ServiceDiscovery::Service': [2, 3],
  'AWS::ApiGatewayV2::Integration': [3, 2],
  'AWS::ApiGatewayV2::ApiMapping': [3, 2],
  'AWS::SSM::Association': [3, 5],
  'AWS::EFS::AccessPoint': [3, 4],
  'AWS::RDS::DBInstance': [3, 470],
  'AWS::CloudFront::Distribution': [3, 215],
  'AWS::ECS::Service': [3, 110],
  'AWS::ElastiCache::SubnetGroup': [1, 3],
  'AWS::ElastiCache::ReplicationGroup': [3, 380],
  'AWS::AutoScaling::AutoScalingGroup': [3, 95],
  'AWS::ApiGatewayV2::Route': [4, 2],
  'AWS::ApplicationAutoScaling::ScalableTarget': [4, 5],
  'AWS::CloudWatch::Alarm': [4, 2],
  'AWS::ApplicationAutoScaling::ScalingPolicy': [5, 3]
};

/** Resources that wait for the slow one of their part: an alarm on the database waits for the database. */
const timingOf = (id: string, type: string): readonly [number, number] => {
  if (/DefaultDomainCustomResource$/.test(id)) return [4, 35];
  if (/DeletionProtectionCustomResource$/.test(id)) return [4, 6];
  if (/NotificationRule$/.test(id)) return [5, 30];
  return TIMING[type] ?? [2, 5];
};

/** A stable spread, so resources of one kind do not all finish on the same tick. */
const jitter = (id: string) => {
  let hash = 0;
  for (const character of id) hash = (hash * 31 + character.charCodeAt(0)) % 1000;
  return 0.8 + (hash % 40) / 100;
};

const pascal = (name: string) => `${name.charAt(0).toUpperCase()}${name.slice(1)}`;

/**
 * The CLI's usual times (`duration-estimation.ts`) for the slow types, for a small first deploy. The CLI gives no time
 * for the quick ones.
 */
const EXPECTED_SECONDS: Readonly<Record<string, number>> = {
  'AWS::RDS::DBInstance': 960,
  'AWS::CloudFront::Distribution': 900,
  'AWS::ECS::Service': 300,
  'AWS::EFS::FileSystem': 300,
  'AWS::EFS::MountTarget': 120,
  'AWS::Lambda::Function': 60,
  'AWS::AutoScaling::AutoScalingGroup': 240,
  'AWS::ElastiCache::ReplicationGroup': 780
};

/**
 * The resource types `stack-resources.json` has no recording for, in the shape of a real stack: the worker as a real
 * deploy of one created it, Redis as its synthesis names it.
 */
const UNRECORDED: Readonly<Record<string, Array<[string, string]>>> = {
  'worker-service': [
    ['{Name}Role', 'AWS::IAM::Role'],
    ['{Name}Cluster', 'AWS::ECS::Cluster'],
    ['{Name}SecurityGroup', 'AWS::EC2::SecurityGroup'],
    ['{Name}ServiceContainerLogGroup', 'AWS::Logs::LogGroup'],
    ['{Name}TaskDefinition', 'AWS::ECS::TaskDefinition'],
    ['{Name}Service', 'AWS::ECS::Service'],
    ['{Name}ScalableTarget', 'AWS::ApplicationAutoScaling::ScalableTarget']
  ],
  redis: [
    ['{Name}SecurityGroup', 'AWS::EC2::SecurityGroup'],
    ['{Name}SubnetGroup', 'AWS::ElastiCache::SubnetGroup'],
    ['{Name}ReplicationGroup', 'AWS::ElastiCache::ReplicationGroup']
  ]
};

/** What an update changes when only the code changed: the code itself, and what runs it. */
const CODE_TYPES = new Set(['AWS::Lambda::Function', 'AWS::ECS::TaskDefinition', 'AWS::ECS::Service']);

type Planned = { id: string; type: string; group: string; start: number; end: number };

/** The template's resources for this configuration, with when each starts and ends, in seconds from the stack's start. */
export const planStack = (resources: Array<[string, string]>): Planned[] => {
  const types = new Set(resources.map(([, type]) => type));
  const entries: Array<{ id: string; type: string; group: string }> = [
    ...catalog.shared.map(([id, type]) => ({ id, type, group: '' })),
    ...[...types].flatMap((type) =>
      (catalog.sharedFor[type] ?? []).map(([id, cfType]) => ({ id, type: cfType, group: '' }))
    ),
    ...resources.flatMap(([name, type]) =>
      (catalog.types[type] ?? UNRECORDED[type] ?? []).map(([pattern, cfType]) => ({
        id: pattern.replaceAll('{Name}', pascal(name)).replaceAll('{Port}', '3000'),
        type: cfType,
        group: name
      }))
    )
  ];
  const timed = entries.map((entry) => {
    const [wave, seconds] = timingOf(entry.id, entry.type);
    return { ...entry, wave, seconds: Math.max(1, Math.round(seconds * jitter(entry.id))) };
  });
  const planned = new Map<string, Planned & { wave: number }>();
  for (const entry of timed.toSorted((left, right) => left.wave - right.wave)) {
    const start = Math.max(
      0,
      ...[...planned.values()]
        .filter((other) => other.wave < entry.wave && (other.group === '' || other.group === entry.group))
        .map((other) => other.end)
    );
    planned.set(entry.id, {
      id: entry.id,
      type: entry.type,
      group: entry.group,
      wave: entry.wave,
      start,
      end: start + entry.seconds
    });
  }
  return [...planned.values()].map(({ wave: _wave, ...rest }) => rest);
};

/** What `next build` prints, roughly, for the build log. */
const NEXT_BUILD_OUTPUT = [
  '▲ Next.js 15.3.2',
  'Creating an optimized production build ...',
  '✓ Compiled successfully in 18.4s',
  'Linting and checking validity of types ...',
  'Collecting page data ...',
  '✓ Generating static pages (14/14)',
  'Finalizing page optimization ...',
  'Route (app)                     Size  First Load JS',
  '┌ ○ /                          5.1 kB         118 kB',
  '├ ƒ /api/stripe/webhook          167 B         102 kB',
  '├ ƒ /dashboard                  4.2 kB         131 kB',
  '└ ○ /pricing                    1.9 kB         115 kB'
];

const DOCKER_BUILD_OUTPUT = (name: string) => [
  `$ docker build -t ${name} .`,
  '#1 [internal] load build definition from Dockerfile',
  '#5 [2/6] COPY package.json pnpm-lock.yaml ./',
  '#6 [3/6] RUN pnpm install --frozen-lockfile',
  '#8 [5/6] RUN pnpm run build',
  '#10 exporting to image',
  `#10 naming to docker.io/library/${name}:latest`
];

const VITE_BUILD_OUTPUT = [
  'vite v6.3.5 building for production...',
  '✓ 412 modules transformed.',
  'dist/index.html                   0.46 kB │ gzip:  0.30 kB',
  'dist/assets/index-B1x9fZ2q.css   18.20 kB │ gzip:  4.31 kB',
  'dist/assets/index-Cq2mZ7Xa.js   214.87 kB │ gzip: 68.90 kB',
  '✓ built in 6.81s'
];

export const replayDeploy = async (
  options: DeployReplayOptions
): Promise<{ ok: boolean; code: string; message: string }> => {
  const { emit, resources, accountId } = options;
  const at = () => new Date().toISOString();
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, options.pace === 'instant' ? 0 : ms));
  const operation = `operation-${Date.now()}-2`;
  let activities = 0;
  const nextId = () => `${operation}:activity:${(activities += 1)}`;
  type Activity = {
    id: string;
    phase: string;
    eventType: string;
    parentId?: string;
    parentEventType?: string;
    instanceId?: string;
    subject?: { resource: string; part?: string };
  };
  const fields = (activity: Activity) => ({
    phase: activity.phase,
    eventType: activity.eventType,
    ...(activity.instanceId === undefined ? {} : { instanceId: activity.instanceId }),
    ...(activity.parentEventType === undefined ? {} : { parentEventType: activity.parentEventType }),
    id: activity.id,
    ...(activity.parentId === undefined ? {} : { parentId: activity.parentId }),
    ...(activity.subject === undefined ? {} : { subject: activity.subject })
  });
  const phase = (name: string, status: 'running' | 'success' | 'error') =>
    emit({ type: 'phase', ts: at(), phase: name, status });
  /** A step the CLI reports as it starts. */
  const start = (activity: Omit<Activity, 'id'>, message: string): Activity => {
    const started = { ...activity, id: nextId() };
    emit({ type: 'event', ts: at(), ...fields(started), status: 'started', message });
    return started;
  };
  /** A planned step starting, under the ID its plan gave it. */
  const begin = (activity: Activity, message: string) =>
    emit({ type: 'event', ts: at(), ...fields(activity), status: 'started', message });
  const running = (activity: Activity, message: string, extra: Record<string, unknown>) =>
    emit({ type: 'event', ts: at(), ...fields(activity), status: 'running', message, ...extra });
  const complete = (
    activity: Activity,
    message: string,
    extra: { result?: 'success' | 'error' | 'skipped'; outcome?: Record<string, unknown>; error?: string } = {}
  ) =>
    emit({ type: 'event', ts: at(), ...fields(activity), status: 'completed', message, result: 'success', ...extra });
  /** Work the CLI plans before it starts: listed at once, then ended with a result. */
  const plan = (activity: Omit<Activity, 'id'>, title: string, group = false): Activity => {
    const planned = { ...activity, id: nextId() };
    emit({ type: 'plan', ts: at(), ...fields(planned), title, ...(group ? { group: true } : {}), status: 'pending' });
    return planned;
  };
  const planEnd = (activity: Activity, title: string, result: 'success' | 'error' | 'skipped', message?: string) =>
    emit({
      type: 'plan',
      ts: at(),
      ...fields(activity),
      title,
      status: result,
      ...(message === undefined ? {} : { message })
    });
  const log = (level: string, message: string) => emit({ type: 'log', ts: at(), level, source: 'cli', message });
  const output = (activity: Activity, lines: string[]) =>
    emit({
      type: 'output',
      ts: at(),
      stream: 'stdout',
      eventType: activity.eventType,
      ...(activity.instanceId === undefined ? {} : { instanceId: activity.instanceId }),
      parentEventType: 'PACKAGE_ARTIFACTS',
      id: activity.id,
      lines
    });
  /** Seconds as the CLI would spend them before CloudFormation, at a tenth of the time. */
  const pause = (seconds: number) => sleep(seconds * 100);
  const toHold = new Set(options.holds);
  /** Once per point, however often the deploy passes it. */
  const holdAt = async (point: DeployHoldPoint) => {
    if (toHold.delete(point)) await options.release();
  };
  const updates = options.updates === true;

  await holdAt('starting');

  // ── Getting ready ──────────────────────────────────────────────────────────────────────────────
  phase('INITIALIZE', 'running');
  const credentials = start({ phase: 'INITIALIZE', eventType: 'LOAD_AWS_CREDENTIALS' }, 'Loading AWS credentials');
  await pause(1.2);
  complete(
    credentials,
    options.accountFree
      ? 'AWS credentials loaded (profile default)'
      : `AWS credentials loaded via Stacktape for account dev (${accountId})`
  );
  if (!options.accountFree) {
    const user = start({ phase: 'INITIALIZE', eventType: 'LOAD_USER_DATA' }, 'Loading user data');
    await pause(0.4);
    complete(user, 'Signed in as dev@example.com');
  }
  const config = start({ phase: 'INITIALIZE', eventType: 'LOAD_CONFIG_FILE' }, 'Loading configuration');
  await pause(0.5);
  complete(config, 'Loading configuration');
  const metadata = start({ phase: 'INITIALIZE', eventType: 'LOAD_METADATA_FROM_AWS' }, 'Loading metadata from AWS');
  await pause(1.1);
  await holdAt('preparing');
  complete(metadata, 'AWS metadata loaded');

  // ── The plan: every build and upload, before any starts ────────────────────────────────────────
  const workloads = resources.filter(([, type]) =>
    ['nextjs-web', 'web-service', 'worker-service', 'hosting-bucket', 'function', 'private-service'].includes(type)
  );
  const instanceOf = (name: string, type: string) =>
    type === 'function' || type === 'nextjs-web' || type === 'hosting-bucket'
      ? name
      : `${name.toLowerCase()}-service-container`;
  const packaging = plan({ phase: 'BUILD_AND_PACKAGE', eventType: 'PACKAGE_ARTIFACTS' }, 'Packaging workloads');
  const uploading = plan(
    { phase: 'UPLOAD', eventType: 'UPLOAD_DEPLOYMENT_ARTIFACTS' },
    'Uploading deployment artifacts'
  );
  const builds = new Map(
    workloads.map(([name, type]) => [
      name,
      plan(
        {
          phase: 'BUILD_AND_PACKAGE',
          eventType: 'PACKAGE_WORKLOAD',
          parentId: packaging.id,
          instanceId: instanceOf(name, type),
          subject: { resource: name }
        },
        name,
        true
      )
    ])
  );
  const NEXT_FUNCTIONS: Array<[part: string, bytes: number, zipped: number]> = [
    ['serverFunction', 9_800_000, 3_100_000],
    ['imageFunction', 21_400_000, 8_200_000],
    ['revalidationFunction', 400_000, 100_000],
    ['revalidationInsertFunction', 300_000, 100_000]
  ];
  type Upload = { activity: Activity; title: string; image: boolean; bytes: number };
  const uploads: Upload[] = workloads.flatMap(([name, type]): Upload[] => {
    if (type === 'hosting-bucket') return [];
    const parts = type === 'nextjs-web' ? NEXT_FUNCTIONS.map(([part, , zipped]) => [part, zipped] as const) : [];
    const image = type !== 'function' && type !== 'nextjs-web';
    const units = parts.length > 0 ? parts : [[undefined, image ? 228_080_000 : 700_000] as const];
    return units.map(([part, bytes]) => {
      const title = image ? 'Uploading image' : 'Uploading artifact';
      return {
        activity: plan(
          {
            phase: 'UPLOAD',
            eventType: image ? 'UPLOAD_IMAGE' : 'UPLOAD_PACKAGE',
            parentId: uploading.id,
            instanceId: part === undefined ? instanceOf(name, type) : `${name}.${part}`,
            subject: part === undefined ? { resource: name } : { resource: name, part }
          },
          title
        ),
        title,
        image,
        bytes
      };
    });
  });
  const buckets = resources.filter(([, type]) => type === 'hosting-bucket');
  const syncing =
    buckets.length === 0 ? undefined : plan({ phase: 'POST_DEPLOY', eventType: 'SYNC_BUCKET' }, 'Syncing buckets');
  const bucketUploads = buckets.map(([name]) =>
    plan(
      {
        phase: 'POST_DEPLOY',
        eventType: 'UPLOAD_BUCKET_CONTENT',
        // There is a sync step whenever there is a bucket.
        parentId: syncing?.id ?? '',
        instanceId: name,
        subject: { resource: name }
      },
      'Uploading files'
    )
  );
  const invalidating = resources.some(([, type]) => type === 'nextjs-web' || type === 'hosting-bucket')
    ? plan({ phase: 'POST_DEPLOY', eventType: 'INVALIDATE_CACHE' }, 'Invalidating CDN caches')
    : undefined;
  phase('INITIALIZE', 'success');

  // ── Building ───────────────────────────────────────────────────────────────────────────────────
  phase('BUILD_AND_PACKAGE', 'running');
  const storage = start(
    { phase: 'BUILD_AND_PACKAGE', eventType: 'CREATE_RESOURCES_FOR_ARTIFACTS' },
    'Creating the deployment bucket and image repository'
  );
  begin(packaging, 'Packaging workloads');
  // The CLI packages every workload at once, each at its own pace.
  const packageWorkload = async ([name, type]: [string, string]) => {
    const group = builds.get(name);
    // Every workload was planned above.
    if (group === undefined) throw new Error(`No package step was planned for ${name}.`);
    const instanceId = instanceOf(name, type);
    const step = (
      eventType: string,
      message: string,
      parent = group,
      subject: Activity['subject'] = { resource: name }
    ) =>
      start(
        {
          phase: 'BUILD_AND_PACKAGE',
          eventType,
          parentId: parent.id,
          parentEventType: 'PACKAGE_ARTIFACTS',
          instanceId: parent.instanceId ?? instanceId,
          subject
        },
        message
      );
    if (type === 'nextjs-web') {
      const build = step('BUILD_NEXTJS_PROJECT', 'Building Nextjs project');
      for (const line of NEXT_BUILD_OUTPUT) {
        await pause(2.6);
        output(build, [line]);
        if (line.includes('Linting')) await holdAt('building');
      }
      await pause(3);
      complete(build, 'Building Nextjs project');
      const bundling = step('BUNDLING_NEXTJS_FUNCTIONS', 'Bundling Nextjs functions');
      // Each function is its own part of the web app: planned when it starts.
      const parts = NEXT_FUNCTIONS.map(([part, bytes, zipped]) => {
        const subject = { resource: name, part };
        const partGroup = plan(
          {
            phase: 'BUILD_AND_PACKAGE',
            eventType: 'PACKAGE_WORKLOAD',
            parentId: bundling.id,
            instanceId: `${name}.${part}`,
            subject
          },
          part,
          true
        );
        return { part, bytes, zipped, partGroup, code: step('BUILD_CODE', 'Building code', partGroup, subject) };
      });
      for (const { part, bytes, zipped, partGroup, code } of parts) {
        await pause(1.6);
        complete(code, `Lambda bundle · ${(bytes / 1e6).toFixed(1)} MB (${(zipped / 1e6).toFixed(1)} MB zipped)`, {
          outcome: { kind: 'artifact', artifact: 'lambda-zip', bytes, zippedBytes: zipped }
        });
        planEnd(partGroup, part, 'success');
      }
      complete(bundling, 'Bundling Nextjs functions');
    } else if (type === 'hosting-bucket') {
      const build = step('BUILD_HOSTING_BUCKET', `Building ${name}`);
      for (const line of VITE_BUILD_OUTPUT) {
        await pause(1.2);
        output(build, [line]);
      }
      complete(build, 'Built 38 files · 1.9 MB', {
        outcome: { kind: 'artifact', artifact: 'static-files', bytes: 1_900_000 }
      });
    } else if (type === 'function') {
      const code = step('BUILD_CODE', 'Building code');
      await pause(4);
      complete(code, 'Building code');
      const zip = step('ZIP_PACKAGE', 'Zipping package');
      await pause(0.6);
      complete(zip, 'Lambda bundle · 2.1 MB (0.7 MB zipped)', {
        outcome: { kind: 'artifact', artifact: 'lambda-zip', bytes: 2_100_000, zippedBytes: 700_000 }
      });
    } else {
      const code = step('BUILD_CODE', 'Building code');
      await pause(1);
      complete(code, 'Building code');
      const image = step('BUILD_IMAGE', 'Building docker image');
      for (const line of DOCKER_BUILD_OUTPUT(instanceId)) {
        await pause(3.4);
        if (line.startsWith('#8')) await holdAt('building');
        output(image, [line]);
      }
      complete(image, 'Container image · 228.08 MB', {
        outcome: { kind: 'artifact', artifact: 'container-image', bytes: 228_080_000 }
      });
    }
    planEnd(group, name, 'success');
  };
  const building = Promise.all(workloads.map(packageWorkload));
  await pause(14);
  complete(storage, 'Creating the deployment bucket and image repository');
  await building;
  if (options.outcome === 'fail' && options.failsWhileBuilding === true) {
    planEnd(packaging, 'Packaging workloads', 'error', options.failureMessage.result);
    phase('BUILD_AND_PACKAGE', 'error');
    log('error', options.failureMessage.result);
    emit({ type: 'result', ts: at(), ok: false, code: 'PACKAGING', message: options.failureMessage.result });
    return { ok: false, code: 'PACKAGING', message: options.failureMessage.result };
  }
  planEnd(
    packaging,
    'Packaging workloads',
    'success',
    `Packaged ${workloads.length} workload${workloads.length === 1 ? '' : 's'}`
  );
  const template = planStack(resources);
  // An update changes the code and what runs it; everything else stays as it is.
  const stackPlan = updates ? template.filter((entry) => entry.group !== '' && CODE_TYPES.has(entry.type)) : template;
  const action = updates ? 'UPDATE' : 'CREATE';
  const total = stackPlan.length;
  const resolving = start(
    { phase: 'BUILD_AND_PACKAGE', eventType: 'RESOLVE_CONFIG' },
    'Preparing infrastructure template'
  );
  await pause(0.6);
  complete(resolving, `Infrastructure template prepared (${template.length} AWS resources)`);
  log(
    'info',
    updates
      ? `Infrastructure changes: ${total} resources to update (plan 89b138b9e996)`
      : `Infrastructure changes: ${total} resources to create (plan 89b138b9e996)`
  );
  phase('BUILD_AND_PACKAGE', 'success');

  // ── Uploading ──────────────────────────────────────────────────────────────────────────────────
  phase('UPLOAD', 'running');
  begin(uploading, 'Uploading deployment artifacts');
  for (const upload of uploads) begin(upload.activity, upload.title);
  if (options.warnings === true) {
    log('warn', 'The image of app is 228 MB. A smaller base image starts faster.');
    log('warn', 'app runs one copy, so a new version briefly runs beside it while it starts.');
  }
  await holdAt('uploading');
  const uploadArtifact = async (upload: Upload) => {
    if (upload.image) {
      for (const percent of [24, 51, 78]) {
        await pause(3);
        running(upload.activity, `Uploading image ${percent}%`, {
          progress: { done: percent, total: 100, unit: 'percent' }
        });
      }
    } else {
      await pause(4);
    }
    complete(upload.activity, upload.image ? 'Container image uploaded' : 'Artifact uploaded');
    planEnd(upload.activity, upload.title, 'success');
  };
  await Promise.all(uploads.map(uploadArtifact));
  planEnd(uploading, 'Uploading deployment artifacts', 'success', 'Deployment artifacts uploaded');
  phase('UPLOAD', 'success');

  // ── CloudFormation ─────────────────────────────────────────────────────────────────────────────
  phase('DEPLOY', 'running');
  const stackOperation = start({ phase: 'DEPLOY', eventType: 'UPDATE_STACK' }, 'Deploying infrastructure resources');
  emit({
    type: 'stack',
    ts: at(),
    id: stackOperation.id,
    action: updates ? 'update' : 'create',
    status: 'started',
    resources: stackPlan.map((entry) => ({
      logicalId: entry.id,
      resourceType: entry.type,
      action,
      ...(entry.group === '' ? {} : { owner: entry.group }),
      ...(EXPECTED_SECONDS[entry.type] === undefined ? {} : { expectedSeconds: EXPECTED_SECONDS[entry.type] })
    }))
  });
  await holdAt('stack');
  const resource = (entry: Planned, status: string, reason?: string) =>
    emit({
      type: 'resource',
      ts: at(),
      logicalId: entry.id,
      resourceType: entry.type,
      action,
      status,
      ...(entry.group === '' ? {} : { owner: entry.group }),
      ...(reason === undefined ? {} : { reason })
    });
  /** Real milliseconds per AWS second: a nine-minute stack in under half a minute. */
  let scale = 50;
  // An update starts on its resources at once; the times are those of the code, not of a new resource.
  const timed = updates
    ? stackPlan.map((entry) => ({ ...entry, start: 0, end: Math.max(3, Math.round((entry.end - entry.start) / 3)) }))
    : stackPlan;
  const slowest = timed.reduce((longest, entry) =>
    entry.end - entry.start > longest.end - longest.start ? entry : longest
  );
  // The resource that fails, for `fail`: the slowest of the failing part of the app.
  const failing =
    options.outcome === 'fail' && options.failsAfterDeploy !== true
      ? timed
          .filter((entry) => entry.group === options.failedResource)
          .reduce<Planned | undefined>(
            (longest, entry) =>
              longest === undefined || entry.end - entry.start > longest.end - longest.start ? entry : longest,
            undefined
          )
      : undefined;
  // CloudFormation is polled every few seconds: everything that changed in between arrives in one tick.
  const POLL = 3;
  const ticks = [
    ...new Set(timed.flatMap((entry) => [entry.start, entry.end]).map((time) => Math.ceil(time / POLL) * POLL))
  ].toSorted((left, right) => left - right);
  const begun = new Set<string>();
  const done = new Set<string>();
  let previous = 0;

  for (const time of ticks) {
    const finishing = timed.filter((entry) => !done.has(entry.id) && entry.end <= time);
    if (options.outcome === 'held' && finishing.some((entry) => entry.id === slowest.id)) {
      await options.release();
      // Released: the rest plays out quickly.
      scale = 6;
    }
    await sleep((time - previous) * scale);
    previous = time;
    for (const entry of timed) {
      if (entry.start <= time && !begun.has(entry.id)) {
        begun.add(entry.id);
        resource(entry, 'in-progress');
      }
    }
    if (failing !== undefined && finishing.some((entry) => entry.id === failing.id)) {
      // AWS fails the resource, cancels the others in progress, then undoes the deploy, which the CLI does not watch.
      resource(
        failing,
        'failed',
        'Resource handler returned message: "Error occurred during operation \'ECS Deployment Circuit Breaker was triggered\'." (HandlerErrorCode: GeneralServiceException)'
      );
      for (const entry of timed) {
        if (begun.has(entry.id) && !done.has(entry.id) && entry.id !== failing.id) {
          resource(entry, 'failed', updates ? 'Resource update cancelled' : 'Resource creation cancelled');
        }
      }
      complete(stackOperation, 'Deploying infrastructure resources', {
        result: 'error',
        error: `Stack action ${updates ? 'update' : 'create'} failed.`
      });
      phase('DEPLOY', 'error');
      log('error', options.failureMessage.log);
      return { ok: false, code: 'STACK_ERROR', message: options.failureMessage.result };
    }
    for (const entry of finishing) {
      done.add(entry.id);
      resource(entry, 'complete');
    }
    running(stackOperation, `${done.size}/${total} resources (${Math.round((done.size / total) * 100)}%)`, {
      progress: { done: done.size, total, unit: 'resources' }
    });
    if (done.size / total >= 0.5) await holdAt('creating');
  }
  complete(stackOperation, 'Deployment successful.');
  phase('DEPLOY', 'success');

  // ── Finishing up ───────────────────────────────────────────────────────────────────────────────
  phase('POST_DEPLOY', 'running');
  const refetch = start({ phase: 'POST_DEPLOY', eventType: 'REFETCH_STACK_DATA' }, 'Fetching stack data');
  await pause(0.6);
  await holdAt('finishing');
  complete(refetch, 'Stack data refreshed');
  if (syncing !== undefined) {
    begin(syncing, 'Syncing directories into buckets');
    for (const upload of bucketUploads) {
      begin(upload, 'Uploading files');
      await pause(2);
      complete(upload, 'Uploaded 38 files', { outcome: { kind: 'count', unit: 'files', value: 38 } });
      planEnd(upload, 'Uploading files', 'success');
    }
    planEnd(syncing, 'Syncing buckets', 'success', `${buckets.length} directory synced into bucket`);
  }
  if (invalidating !== undefined) {
    begin(invalidating, 'Invalidating CDN caches');
    await pause(1.2);
    complete(
      invalidating,
      'Invalidation has started but it might take few seconds until all edge locations are invalidated.',
      {
        outcome: { kind: 'count', unit: 'distributions', value: 1 }
      }
    );
    planEnd(invalidating, 'Invalidating CDN caches', 'success');
  }
  if (options.outcome === 'fail') {
    const { result: message } = options.failureMessage;
    phase('POST_DEPLOY', 'error');
    log('error', message);
    emit({ type: 'result', ts: at(), ok: false, code: 'AFTER_DEPLOY_HOOK_FAILED', message });
    return { ok: false, code: 'AFTER_DEPLOY_HOOK_FAILED', message };
  }
  phase('POST_DEPLOY', 'success');
  emit({ type: 'result', ts: at(), ok: true, code: 'OK', message: 'deploy completed' });
  return { ok: true, code: 'OK', message: 'deploy completed' };
};
