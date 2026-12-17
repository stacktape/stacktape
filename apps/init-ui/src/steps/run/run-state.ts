import type { ConfigResources } from '../../config-resources';
import { groupResources, type DeployModel, type DeployResource } from '../../deploy-model';
import { partName } from '../../part-names';
import type { WizardState } from '../../session';
import { phaseWork } from './phase-parts';

/**
 * What a deploy in progress is doing, as the Deploying screen says it: how far each part of the app is, how full the
 * bar is, and the one line of what is happening now.
 */

type Deployment = NonNullable<WizardState['deployment']>;
type Services = ReadonlyArray<{ name: string; framework?: string; language?: string }>;

/** `untouched`: an update has not changed this part, so it keeps running as it was. */
export type PartStatus =
  | 'waiting'
  | 'creating'
  | 'updating'
  | 'ready'
  | 'updated'
  | 'untouched'
  | 'removing'
  | 'removed'
  | 'restoring';

/**
 * The AWS resource that makes a part of the app work. A part is ready once it exists, not once its first small
 * resources do: a database's subnet group is done minutes before the database is.
 */
const MAIN_TYPES: Readonly<Record<string, readonly string[]>> = {
  'relational-database': ['AWS::RDS::DBInstance', 'AWS::RDS::DBCluster'],
  'nextjs-web': ['AWS::CloudFront::Distribution'],
  'hosting-bucket': ['AWS::CloudFront::Distribution'],
  'web-service': ['AWS::ECS::Service'],
  'worker-service': ['AWS::ECS::Service'],
  'private-service': ['AWS::ECS::Service'],
  'multi-container-workload': ['AWS::ECS::Service'],
  function: ['AWS::Lambda::Function'],
  bastion: ['AWS::AutoScaling::AutoScalingGroup'],
  bucket: ['AWS::S3::Bucket'],
  'redis-cluster': ['AWS::ElastiCache::ReplicationGroup', 'AWS::ElastiCache::ServerlessCache'],
  'efs-filesystem': ['AWS::EFS::FileSystem']
};

/** Roughly how many seconds AWS takes to create one of these. Everything else takes a few. */
const USUAL_SECONDS: Readonly<Record<string, number>> = {
  'AWS::RDS::DBInstance': 480,
  'AWS::RDS::DBCluster': 420,
  'AWS::ElastiCache::ReplicationGroup': 420,
  'AWS::ElastiCache::ServerlessCache': 120,
  'AWS::OpenSearchService::Domain': 900,
  'AWS::CloudFront::Distribution': 210,
  'AWS::ElasticLoadBalancingV2::LoadBalancer': 150,
  'AWS::ApiGatewayV2::VpcLink': 120,
  'AWS::EC2::NatGateway': 110,
  'AWS::ECS::Service': 110,
  'AWS::AutoScaling::AutoScalingGroup': 95,
  'AWS::EFS::MountTarget': 85
};
const SMALL_SECONDS = 4;

const secondsOf = (type: string | undefined): number => USUAL_SECONDS[type ?? ''] ?? SMALL_SECONDS;

const isDatabase = (resource: { type: string } | undefined) => resource?.type === 'relational-database';

/** Whether this deploy changes a stack that already runs, rather than creating it. */
export const isUpdate = (state: Pick<WizardState, 'deployTarget'>, model: DeployModel): boolean =>
  state.deployTarget === undefined ||
  state.deployTarget.status === 'blocked' ||
  state.deployTarget.status === 'unverified'
    ? model.cloudformation?.action === 'update'
    : state.deployTarget.status === 'updateable';

export const isRollingBack = (model: DeployModel): boolean =>
  model.cloudformation?.action === 'rollback' || model.cloudformation?.action === 'delete';

/**
 * How far the deploy has got with each part of the app, from the AWS resources CloudFormation reported. A part is
 * creating once any of its resources started, and ready once its main resource is done and nothing of it is still in
 * progress, or once CloudFormation is done. In an update a part CloudFormation has not touched is left as it was.
 */
export const partStatuses = (
  model: DeployModel,
  resources: ConfigResources,
  status: Deployment['status'],
  update: boolean
): Record<string, PartStatus> => {
  const deployPhase = model.phases.find((phase) => phase.id === 'DEPLOY');
  const finished = status === 'succeeded' || deployPhase?.status === 'done';
  const rollingBack = isRollingBack(model);
  const names = Object.keys(resources);
  const groups = groupResources(model.resources, names);
  return Object.fromEntries(
    names.map((name): [string, PartStatus] => {
      const group = groups.find((candidate) => candidate.name === name);
      if (group === undefined) return [name, update ? 'untouched' : finished ? 'ready' : 'waiting'];
      if (rollingBack) {
        if (update) return [name, group.running > 0 ? 'restoring' : 'untouched'];
        const isGone = group.resources.every(
          (resource) => resource.action === 'DELETE' && resource.status === 'complete'
        );
        return [name, isGone ? 'removed' : 'removing'];
      }
      const main = MAIN_TYPES[resources[name]!.type];
      const changesMain = group.resources.some((resource) => main?.includes(resource.type ?? '') === true);
      const mainDone =
        main === undefined ||
        // An update often leaves the main resource alone; then there is nothing of it to wait for.
        (update && !changesMain) ||
        group.resources.some((resource) => resource.status === 'complete' && main.includes(resource.type ?? ''));
      // A part an update adds is created; one it changes keeps running meanwhile.
      const isNew =
        !update ||
        group.resources.some(
          (resource) => resource.action === 'CREATE' && main?.includes(resource.type ?? '') === true
        );
      if (finished || (group.running === 0 && mainDone)) return [name, isNew ? 'ready' : 'updated'];
      return [name, isNew ? 'creating' : 'updating'];
    })
  );
};

/** What the picture and the list of parts say about a part. Nothing about one an update has not touched. */
export const PART_WORDS: Readonly<Record<PartStatus, string | undefined>> = {
  waiting: 'Waiting',
  creating: 'Creating…',
  updating: 'Updating…',
  ready: 'Ready',
  updated: 'Updated',
  untouched: undefined,
  removing: 'Deleting…',
  removed: 'Deleted',
  restoring: 'Restoring…'
};

export const isDone = (status: PartStatus) => status === 'ready' || status === 'updated';
export const isWorking = (status: PartStatus) =>
  status === 'creating' || status === 'updating' || status === 'removing' || status === 'restoring';

/** Seconds the phases around CloudFormation usually take. */
const PHASE_SECONDS: Readonly<Record<string, number>> = {
  INITIALIZE: 10,
  BUILD_AND_PACKAGE: 60,
  UPLOAD: 20,
  POST_DEPLOY: 15
};

/** How much of its usual time one AWS resource has used up: all of it once done, never all of it before. */
const spentSeconds = (resource: DeployResource, now: number): number => {
  const usual = secondsOf(resource.type);
  if (resource.status === 'complete') return usual;
  const started = resource.startedAt === undefined ? Number.NaN : Date.parse(resource.startedAt);
  return Number.isNaN(started) ? 0 : usual * Math.min(0.92, Math.max(0, now - started) / 1000 / usual);
};

const sum = (values: number[]) => values.reduce((all, value) => all + value, 0);

/**
 * How far the deploy is, from 0 to 100, by time rather than by count: a database is one of sixty AWS resources and
 * most of the wait. Heavy resources the deploy will create but has not started count from the beginning, so the bar
 * does not slow down when they come up.
 */
export const deployPercent = (model: DeployModel, resources: ConfigResources, now: number, update: boolean): number => {
  const total = model.cloudformation?.total ?? 0;
  const seen = new Set(model.resources.map((resource) => resource.type));
  const heavyAhead = update
    ? []
    : Object.values(resources).flatMap(({ type }) => {
        const main = MAIN_TYPES[type];
        return main === undefined || main.some((candidate) => seen.has(candidate)) ? [] : [secondsOf(main[0])];
      });
  const unseen = Math.max(0, total - model.resources.length - heavyAhead.length);
  const deploySeconds =
    sum(model.resources.map((resource) => secondsOf(resource.type))) + sum(heavyAhead) + unseen * SMALL_SECONDS;
  const deploySpent = sum(model.resources.map((resource) => spentSeconds(resource, now)));

  const all = sum(Object.values(PHASE_SECONDS)) + Math.max(30, deploySeconds);
  let spent = 0;
  for (const phase of model.phases) {
    const usual = phase.id === 'DEPLOY' ? Math.max(30, deploySeconds) : (PHASE_SECONDS[phase.id] ?? 0);
    if (phase.status === 'done') spent += usual;
    else if (phase.status === 'running') {
      spent +=
        phase.id === 'DEPLOY'
          ? deploySpent
          : phase.startedAt === undefined
            ? 0
            : usual * Math.min(0.9, Math.max(0, now - phase.startedAt) / 1000 / usual);
    }
  }
  return Math.min(100, Math.round((spent / all) * 100));
};

/** How long a deploy of this configuration usually takes, and when it has taken longer than that. */
export const usualTime = (
  resources: ConfigResources,
  update: boolean,
  hasReleaseTask = false
): { words: string; overMinutes: number } => {
  if (update) return { words: 'a few minutes', overMinutes: 10 };
  if (!Object.values(resources).some(isDatabase)) return { words: '3–6 min', overMinutes: 6 };
  return hasReleaseTask ? { words: '12–18 min', overMinutes: 18 } : { words: '10–15 min', overMinutes: 15 };
};

/** The parts worked on, the slowest first: "the Postgres database", "the Postgres database and 2 more". */
const partsNamed = (names: readonly string[], resources: ConfigResources, services: Services): string => {
  const ordered = names.toSorted(
    (left, right) =>
      secondsOf(MAIN_TYPES[resources[right]!.type]?.[0]) - secondsOf(MAIN_TYPES[resources[left]!.type]?.[0])
  );
  const nouns = ordered.map((name) => `the ${partName(name, resources[name]!, services)}`);
  // Two of the same kind are told apart by their names.
  const named = new Set(nouns).size === nouns.length ? nouns : ordered;
  if (named.length <= 1) return named[0] ?? '';
  return named.length === 2 ? `${named[0]} and ${named[1]}` : `${named[0]} and ${named.length - 1} more`;
};

/** What the phases around CloudFormation do, for the line under their title. */
const PHASE_DETAILS: Readonly<Record<string, string>> = {
  CONNECT: 'Adding one IAM role in eu-west-1 for the Stacktape Console.',
  INITIALIZE: 'Stacktape is reading your config and checking your AWS account.',
  BUILD_AND_PACKAGE: 'This build runs on your computer.',
  UPLOAD: 'Stacktape is uploading the build to your AWS account.',
  POST_DEPLOY: "Stacktape is reading your app's addresses."
};

const firstLine = (text: string) => text.split('\n', 1)[0]!.trim();

/** What the deploy is doing right now, in one line, and one line about it: why it takes long, or what went wrong. */
export const activeOperation = ({
  model,
  resources,
  statuses,
  services,
  update
}: {
  model: DeployModel;
  resources: ConfigResources;
  statuses: Readonly<Record<string, PartStatus>>;
  services: Services;
  update: boolean;
}): { title: string; detail?: string } => {
  const running = model.phases.find((phase) => phase.status === 'running');
  if (running === undefined) return { title: 'Starting deploy', detail: PHASE_DETAILS.INITIALIZE! };
  if (isRollingBack(model)) {
    const cause = model.notices.findLast((notice) => notice.level === 'error')?.message;
    return {
      title: update
        ? 'The deploy failed. AWS is restoring the previous version.'
        : 'The deploy failed. AWS is deleting what it created.',
      ...(cause === undefined ? {} : { detail: firstLine(cause) })
    };
  }
  if (running.id !== 'DEPLOY') {
    const worked = phaseWork(running, model, resources)
      .parts.filter((part) => part.status === 'running')
      .map((part) => part.name);
    const verb = running.id === 'UPLOAD' ? 'Uploading' : 'Building';
    const title = worked.length > 0 ? `${verb} ${partsNamed(worked, resources, services)}` : running.label;
    const detail = PHASE_DETAILS[running.id];
    return { title, ...(detail === undefined ? {} : { detail }) };
  }
  const names = Object.keys(resources);
  const creating = names.filter((name) => statuses[name] === 'creating');
  const updating = names.filter((name) => statuses[name] === 'updating');
  const worked = creating.length > 0 ? creating : updating;
  if (worked.length === 0) {
    // A release command runs as a step of its own, after everything else is there.
    const step = running.steps.findLast((one) => one.status === 'running' && !one.key.startsWith('UPDATE_STACK::'));
    if (step !== undefined) return { title: step.label, detail: 'This step is running in your AWS account.' };
    return model.resources.length === 0
      ? { title: 'Waiting for AWS', detail: 'AWS starts the first resources in less than a minute.' }
      : { title: 'Finishing on AWS', detail: 'AWS is finishing the remaining resources.' };
  }
  return {
    title: `${creating.length > 0 ? 'Creating' : 'Updating'} ${partsNamed(worked, resources, services)}`,
    ...(creating.some((name) => isDatabase(resources[name]))
      ? { detail: 'A new database takes AWS 8–10 minutes. This is usually the longest part.' }
      : update
        ? { detail: 'Your app keeps running while AWS updates it.' }
        : { detail: 'AWS is creating these resources in your account.' })
  };
};
