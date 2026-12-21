import type { ConfigResources } from './config-resources';
import type { WizardState } from './session';
import { resourceTitle, technologyOf } from './steps/review-model';

type Service = { name: string; framework?: string; language?: string };

export const squash = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The scanned service a resource came from: the same name, ignoring case and dashes, or the only one there is. */
const serviceOf = (services: readonly Service[], resourceName: string): Service | undefined =>
  services.find((service) => squash(service.name) === squash(resourceName)) ??
  (services.length === 1 ? services[0] : undefined);

/** First words that are ordinary nouns and adjectives, not names: they start lower case inside a sentence. */
const COMMON_FIRST_WORDS = new Set([
  'background',
  'batch',
  'container',
  'database',
  'disk',
  'event',
  'file',
  'function',
  'load',
  'notification',
  'persistent',
  'private',
  'queue',
  'search',
  'static',
  'storage',
  'user',
  'web',
  'workflow'
]);

/**
 * One resource as a developer names it, the same words as its Review row and its diagram node (`resourceTitle`), set
 * to read inside a sentence: "Next.js site", "Postgres database", "FastAPI service", "storage bucket", "database access
 * server". Lower case unless it starts with a name.
 */
export const partName = (
  resourceName: string,
  resource: { type: string; properties?: Record<string, unknown> },
  services: readonly Service[] = []
): string => {
  const title = resourceTitle(
    { type: resource.type, properties: resource.properties ?? {} },
    technologyOf(serviceOf(services, resourceName))
  );
  const first = title.split(' ')[0]!;
  return COMMON_FIRST_WORDS.has(first.toLowerCase()) ? `${first.toLowerCase()}${title.slice(first.length)}` : title;
};

/** "a Next.js site", "an HTTP API", "2 background workers". */
const counted = (name: string, count: number): string => {
  if (count > 1) return `${count} ${name.endsWith('s') ? name : `${name}s`}`;
  return `${/^(?:[aeiou]|HTTP\b|SQS\b|SNS\b)/i.test(name) && !/^(?:user|uni)/i.test(name) ? 'an' : 'a'} ${name}`;
};

/** What people open and call first, then what runs behind it, then where data lives, then what Stacktape adds. */
const RANK: Readonly<Record<string, number>> = {
  'hosting-bucket': 0,
  'web-service': 1,
  'http-api-gateway': 1,
  'application-load-balancer': 1,
  function: 2,
  'private-service': 2,
  'worker-service': 2,
  'multi-container-workload': 2,
  'batch-job': 2,
  'relational-database': 3,
  'mongo-db-atlas-cluster': 3,
  'dynamo-db-table': 3,
  redis: 4,
  'redis-cluster': 4,
  'upstash-redis': 4,
  bucket: 4,
  'efs-filesystem': 4,
  bastion: 6
};
const rankOf = (type: string) => RANK[type] ?? (type.endsWith('-web') ? 0 : 5);

/**
 * The resources in the one order every screen lists them: what people open, what runs behind it, where data lives,
 * then what Stacktape adds for them. Resources of one kind keep the file's order. A setting never moves a row.
 */
export const resourceOrder = <Resource extends { type: string }>(
  resources: Readonly<Record<string, Resource>>
): Array<[string, Resource]> =>
  Object.entries(resources).toSorted(([, left], [, right]) => rankOf(left.type) - rankOf(right.type));

/** "a Next.js site and a Postgres database", the app first; past four kinds the rest is a count. */
export const createdList = (resources: ConfigResources, state: Pick<WizardState, 'facts'>): string => {
  const services = (state.facts?.services ?? []) as readonly Service[];
  const counts = new Map<string, number>();
  for (const [name, resource] of resourceOrder(resources)) {
    const part = partName(name, resource, services);
    counts.set(part, (counts.get(part) ?? 0) + 1);
  }
  const phrases = [...counts].map(([name, count]) => counted(name, count));
  const shown = phrases.length > 4 ? [...phrases.slice(0, 3), `${phrases.length - 3} more parts`] : phrases;
  return shown.length <= 1 ? (shown[0] ?? '') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
};
