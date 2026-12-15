import { resourcesOf, type ConfigResources } from '../../../config-resources';
import { resourceOrder } from '../../../part-names';
import type { WizardState } from '../../../session';
import { storiesOf } from '../../../workspace/resource-story';

/** How much room the layout gives the features: its own panel (`roomy`), or a band above the form (`compact`). */
export type Density = 'roomy' | 'compact';

/** What every features version is given: the room it has, and the session it draws the person's own project from. */
export type FeaturesProps = {
  density: Density;
  state: WizardState;
  stage: string;
  region: string;
};

/** One of the project's resources, as the drawings name it. */
export type SceneResource = { name: string; type: string; title: string };

/** The person's own project, as the drawings show it in the Console. */
export type Scene = {
  project: string;
  stage: string;
  region: string;
  resources: ConfigResources;
  /** What people open: the site or service whose errors the incident is about, and whose preview the comment links. */
  app: SceneResource;
  /** The resource whose page shows its actions: the database when there is one, the app otherwise. */
  operated: SceneResource;
};

/** Where data lives: the resource kinds a page with tables, files or messages is built for. */
const DATA_TYPES = new Set(['relational-database', 'dynamo-db-table', 'bucket', 'sqs-queue', 'redis-cluster']);

/** When the project has nothing Stacktape knows yet, the drawings still show a site. */
const FALLBACK: SceneResource = { name: 'web', type: 'nextjs-web', title: 'Web app' };

export const sceneOf = ({ state, stage, region }: Pick<FeaturesProps, 'state' | 'stage' | 'region'>): Scene => {
  const resources = resourcesOf(state);
  const stories = storiesOf(state, resources);
  const ordered = resourceOrder(resources).map(([name, resource]) => ({
    name,
    type: resource.type,
    title: stories[name]?.plainName ?? name
  }));
  const app = ordered[0] ?? FALLBACK;
  const operated = ordered.find((resource) => DATA_TYPES.has(resource.type)) ?? app;
  return { project: state.projectName || 'my-app', stage: stage || 'dev', region, resources, app, operated };
};
