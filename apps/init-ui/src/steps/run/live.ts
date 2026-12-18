import { resourcesOf, type ConfigResources } from '../../config-resources';
import type { WizardState } from '../../session';
import { runnableMigration } from '../deploy/MigrationSection';
import { environmentOf } from './failure';

/** What the Live screen says about the app that was deployed. */

const isFrontend = (type: string | undefined) => type === 'hosting-bucket' || (type?.endsWith('-web') ?? false);
const isApi = (type: string | undefined) =>
  type === 'web-service' || type === 'http-api-gateway' || type === 'function' || type === 'application-load-balancer';

export type Address = { resourceName: string; url: string; label: string; action: string };

/** A label inside a sentence: "the site", "the API", "the adminPanel". */
export const spoken = (label: string) => (label === 'App' || label === 'Site' ? label.toLowerCase() : label);

/**
 * Which deployed address is which, and the words for opening it: one address is the app; of several, the site people
 * open comes first, then the API it calls. Two of the same kind go by their names in the file.
 */
export const addressLabels = (
  urls: ReadonlyArray<{ resourceName: string; url: string }>,
  resources: ConfigResources
): Address[] => {
  const ordered = urls.toSorted(
    (left, right) =>
      Number(isFrontend(resources[right.resourceName]?.type)) - Number(isFrontend(resources[left.resourceName]?.type))
  );
  const kinds = ordered.map((entry) => {
    const type = resources[entry.resourceName]?.type;
    return ordered.length === 1 ? 'App' : isFrontend(type) ? 'Site' : isApi(type) ? 'API' : entry.resourceName;
  });
  return ordered.map((entry, index) => {
    const kind = kinds[index]!;
    const label = kinds.filter((other) => other === kind).length > 1 ? entry.resourceName : kind;
    return {
      resourceName: entry.resourceName,
      url: entry.url,
      label,
      action: `Open ${spoken(label)}`
    };
  });
};

/** Kinds of resources that hold the customer's data, which deleting the stack deletes. */
const DATA_TYPES: ReadonlySet<string> = new Set([
  'relational-database',
  'mongo-db-atlas-cluster',
  'dynamo-db-table',
  'open-search-domain',
  'redis-cluster',
  'upstash-redis',
  'bucket',
  'efs-filesystem'
]);

/** The resources that hold data, by name. */
export const dataResources = (resources: ConfigResources): string[] =>
  Object.entries(resources)
    .filter(([, resource]) => DATA_TYPES.has(resource.type))
    .map(([name]) => name);

/** Whether a database accepts connections from outside AWS, which is Stacktape's default. */
export const isPublicDatabase = (resources: ConfigResources): boolean =>
  Object.values(resources).some((resource) => {
    if (resource.type !== 'relational-database') return false;
    const { accessibilityMode } = (resource.properties.accessibility ?? {}) as { accessibilityMode?: unknown };
    return accessibilityMode === undefined || accessibilityMode === 'internet';
  });

export type PendingMigration = { command: string; database?: string; variable?: string };

/**
 * A migration the person said they run themselves, so the new database has no tables yet: its command, the variable
 * the app reads the address from, and the database.
 */
export const pendingMigration = (state: WizardState): PendingMigration | undefined => {
  const runnable = (state.composition?.gaps ?? []).map(runnableMigration).find((entry) => entry !== undefined);
  const decision = state.facts?.decisions.find((entry) => entry.kind === 'migration-timing-unknown');
  const isSelf = decision?.chosen === 'manual' || (decision === undefined && runnable !== undefined);
  const command = runnable?.command ?? decision?.parameters.command;
  if (!isSelf || typeof command !== 'string') return undefined;
  const resources = resourcesOf(state);
  const database = Object.entries(resources).find(([, resource]) => resource.type === 'relational-database')?.[0];
  if (database === undefined) return { command };
  const variable = Object.values(resources)
    .flatMap((resource) => environmentOf(resource))
    .find(([, value]) => typeof value === 'string' && value.includes(database) && value.includes('connectionString'));
  return { command, database, ...(variable === undefined ? {} : { variable: variable[0] }) };
};
