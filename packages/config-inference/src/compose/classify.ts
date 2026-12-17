/**
 * Choosing what each observed service becomes.
 *
 * This is the decision the agent is deliberately not allowed to make. It is not a judgement about
 * the repository — it is a judgement about AWS, about what Stacktape can synthesise, and about what
 * fails at three in the morning. The facts say "serves HTTP, holds websockets, writes to /tmp"; the
 * rules here say what that has to run on.
 *
 * The governing bias is **containers unless proven otherwise**. A container runs whatever the
 * repository already runs, with the command the repository already uses. A function is cheaper and
 * scales harder, but it demands a handler-shaped entrypoint, tolerates no local disk, and dies at a
 * fixed timeout — so choosing one on a guess turns a working application into a broken deployment.
 * The cost of being conservative is a few dollars a month; the cost of being wrong is the user's
 * first impression of the product.
 */

import type { Citation } from '../facts/citation';
import type { ServiceFact } from '../facts/service';

export type ServiceResourceType =
  | 'web-service'
  | 'worker-service'
  | 'private-service'
  | 'batch-job'
  | 'function'
  | 'hosting-bucket'
  | 'nextjs-web'
  | 'nuxt-web'
  | 'sveltekit-web'
  | 'astro-web'
  | 'remix-web'
  | 'solidstart-web'
  | 'tanstack-web';

export type ServiceClassification = {
  resourceType: ServiceResourceType;
  /**
   * Why, as a sentence or two for the user, not for a log: the wizard's Review shows it as it is when the resource is
   * opened (see `Provenance.reason`).
   */
  reason: string;
  /** The observations that drove the choice, so the UI can link back into the user's own code. */
  evidence: Citation[];
};

/** Frameworks Stacktape synthesises directly, which always beats packaging them by hand. */
const FRAMEWORK_RESOURCES: Readonly<Record<string, ServiceResourceType>> = {
  nextjs: 'nextjs-web',
  nuxt: 'nuxt-web',
  sveltekit: 'sveltekit-web',
  astro: 'astro-web',
  remix: 'remix-web',
  'solid-start': 'solidstart-web',
  'tanstack-start': 'tanstack-web'
};

/** How the frameworks above are written, for the reason shown in the wizard and the file. */
const FRAMEWORK_NAMES: Readonly<Record<string, string>> = {
  nextjs: 'Next.js',
  nuxt: 'Nuxt',
  sveltekit: 'SvelteKit',
  astro: 'Astro',
  remix: 'Remix',
  'solid-start': 'SolidStart',
  'tanstack-start': 'TanStack Start'
};

const frameworkWithArticle = (framework: string): string => {
  const name = FRAMEWORK_NAMES[framework] ?? framework;
  return `${/^[aeiou]/i.test(name) ? 'an' : 'a'} ${name}`;
};

const evidenceFor = (service: ServiceFact, fields: readonly string[]): Citation[] =>
  service.evidence.filter((citation) => citation.field !== undefined && fields.includes(citation.field)).slice(0, 3);

export const classifyService = (service: ServiceFact): ServiceClassification => {
  if (service.functionEntrypoint !== undefined) {
    return {
      resourceType: 'function',
      reason: 'This code exports a handler, so it runs only when something calls it and costs nothing in between.',
      evidence: evidenceFor(service, ['functionEntrypoint'])
    };
  }

  // An Astro project with no server adapter, or a Nuxt one built with `nuxt generate`, only produces files; the static
  // rule below places it.
  const staticBuild =
    (service.framework === 'astro' || service.framework === 'nuxt') &&
    !service.exposesHttp &&
    service.servesStaticAssets !== undefined;
  const frameworkResource =
    service.framework === undefined || staticBuild ? undefined : FRAMEWORK_RESOURCES[service.framework];
  if (frameworkResource !== undefined) {
    return {
      resourceType: frameworkResource,
      reason: `This is ${frameworkWithArticle(service.framework ?? '')} app. Stacktape sets up its pages, server code, and caching on AWS.`,
      evidence: service.evidence.slice(0, 2)
    };
  }

  // Nothing to run, only files to serve. Static hosting is dramatically cheaper than a container
  // and there is nothing to keep alive.
  if (!service.exposesHttp && service.startCommand === undefined && service.servesStaticAssets !== undefined) {
    return {
      resourceType: 'hosting-bucket',
      reason:
        service.buildCommand === undefined
          ? 'These are static files with no server, so a CDN serves them from storage.'
          : 'This builds to static files with no server, so a CDN serves them from storage.',
      evidence: service.evidence.slice(0, 2)
    };
  }

  if (service.executionModel === 'scheduled' || service.executionModel === 'one-shot') {
    return {
      resourceType: 'batch-job',
      reason:
        service.executionModel === 'scheduled'
          ? `This job runs on a schedule${service.schedule === undefined ? '' : ` (${service.schedule})`} and stops when it's done, so you only pay while it runs.`
          : "This job stops when it's done, so you only pay while it runs.",
      evidence: evidenceFor(service, ['schedule', 'executionModel'])
    };
  }

  if (!service.exposesHttp) {
    return {
      resourceType: 'worker-service',
      reason: 'This runs in the background all the time and takes no web requests, so it has no public address.',
      evidence: evidenceFor(service, ['executionModel'])
    };
  }

  // Serves HTTP. Everything from here is about what it needs to keep working.
  if (service.internalOnly === true) {
    return {
      resourceType: 'private-service',
      reason: 'Only your other services call this, so it has no public address.',
      evidence: service.evidence.slice(0, 2)
    };
  }

  if (service.longLivedConnections !== 'none') {
    return {
      resourceType: 'web-service',
      reason: `This service holds ${service.longLivedConnections === 'websocket' ? 'WebSocket' : 'streaming'} connections open, so it runs behind a load balancer.`,
      evidence: evidenceFor(service, ['longLivedConnections'])
    };
  }

  if (service.writesLocalFilesystem !== undefined) {
    return {
      resourceType: 'web-service',
      reason: 'This server writes to its local disk, so it runs in a container.',
      evidence: evidenceFor(service, ['writesLocalFilesystem'])
    };
  }

  return {
    resourceType: 'web-service',
    reason: 'This is a server that answers web requests. It runs in a container, with no changes to your code.',
    evidence: service.evidence.slice(0, 2)
  };
};

/** Whether a classification produces something with a public address. */
export const isPubliclyAddressable = (resourceType: ServiceResourceType): boolean =>
  resourceType !== 'worker-service' &&
  resourceType !== 'batch-job' &&
  resourceType !== 'private-service' &&
  resourceType !== 'function';
