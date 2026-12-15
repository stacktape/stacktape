import { resourcesOf, type ConfigResources } from '../../../config-resources';
import { resourceOrder } from '../../../part-names';
import type { WizardState } from '../../../session';
import { storiesOf } from '../../../workspace/resource-story';
import type { ResourceKind } from './words';

/** How much room the layout gives the features: its own panel (`roomy`), or a band above the form (`compact`). */
export type Density = 'roomy' | 'compact';

/** What every features version is given: the room it has, and the session it draws the person's own project from. */
export type FeaturesProps = {
  density: Density;
  state: WizardState;
  stage: string;
  region: string;
};

/** One of the project's resources, as the drawings name it, with what its page in the Console is built for. */
export type SceneResource = { name: string; type: string; title: string; kind: ResourceKind | undefined };

/** The person's own project, as the drawings show it in the Console. */
export type Scene = {
  project: string;
  stage: string;
  region: string;
  resources: ConfigResources;
  /** The project's resources in the order every screen lists them. */
  list: SceneResource[];
  /** What runs the app: the site or service whose errors the incident is about. */
  app: SceneResource;
  /** The resource whose page shows its actions: where its data lives when it has such a resource, the app otherwise. */
  operated: SceneResource;
};

const KINDS: Readonly<Record<string, ResourceKind>> = {
  'relational-database': 'database',
  'dynamo-db-table': 'database',
  'redis-cluster': 'database',
  'mongo-db-atlas-cluster': 'database',
  'upstash-redis': 'database',
  bucket: 'bucket',
  'hosting-bucket': 'bucket',
  'sqs-queue': 'queue',
  function: 'function',
  'web-service': 'container',
  'worker-service': 'container',
  'private-service': 'container',
  'multi-container-workload': 'container',
  'batch-job': 'container'
};

/** What a resource's page is built for; sites built with a framework run in functions. */
const kindOf = (type: string): ResourceKind | undefined =>
  KINDS[type] ?? (type.endsWith('-web') ? 'function' : undefined);

const isCompute = (resource: SceneResource) => resource.kind === 'function' || resource.kind === 'container';

/** The page shown first: tables, then failed messages, then a container's shell. */
const OPERATED_FIRST: readonly ResourceKind[] = ['database', 'queue', 'container', 'function', 'bucket'];

/** When the project has nothing Stacktape knows yet, the drawings still show an app. */
const FALLBACK: SceneResource = { name: 'app', type: 'web-service', title: 'app', kind: 'container' };

export const sceneOf = ({ state, stage, region }: Pick<FeaturesProps, 'state' | 'stage' | 'region'>): Scene => {
  const resources = resourcesOf(state);
  const stories = storiesOf(state, resources);
  const list = resourceOrder(resources).map(([name, resource]) => ({
    name,
    type: resource.type,
    title: stories[name]?.plainName ?? name,
    kind: kindOf(resource.type)
  }));
  const app = list.find(isCompute) ?? list[0] ?? FALLBACK;
  const operated = OPERATED_FIRST.flatMap((kind) => list.filter((resource) => resource.kind === kind))[0] ?? app;
  return {
    project: state.projectName || 'saas-starter',
    stage: stage || 'dev',
    region,
    resources,
    list: list.length === 0 ? [FALLBACK] : list,
    app,
    operated
  };
};
