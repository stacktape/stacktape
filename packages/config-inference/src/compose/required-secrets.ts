/**
 * The secrets a deploy will ask for.
 *
 * The configuration references secrets as `$Secret('name')` or `$Secret('name.key')`. The deploy creates database
 * passwords by itself (the same fields `ensureMissingSecretsCreated` treats as generable); every other secret must
 * exist in the region first. A deploy started from the wizard or by another program runs non-interactively, so it
 * stops with "Missing secret" instead of asking. The wizard and `stacktape init --starter-id` list them, with the
 * command that creates each, before the first deploy.
 */

const SECRET_REFERENCE = /\$Secret\('([^'.]+)(?:\.[^']*)?'\)/g;

/** Property paths whose secret the deploy generates: relational, Redis and MongoDB Atlas passwords. */
const GENERATED_PATHS: readonly RegExp[] = [
  /(^|\.)masterUserPassword$/,
  /(^|\.)defaultUserPassword$/,
  /(^|\.)adminUserCredentials\.password$/
];

export const requiredSecrets = (resources: Record<string, unknown>): string[] => {
  const { names, generated } = referencedSecrets(resources);
  return [...names].filter((name) => !generated.has(name)).toSorted();
};

/** The database passwords the deploy generates and stores. */
export const generatedSecrets = (resources: Record<string, unknown>): string[] => [
  ...referencedSecrets(resources).generated
];

const referencedSecrets = (resources: Record<string, unknown>) => {
  const names = new Set<string>();
  // A generated secret stays generated wherever else it is referenced (an app reading the database password from
  // its environment), the same way the deploy's preflight classifies it by name.
  const generated = new Set<string>();
  const visit = (value: unknown, path: string) => {
    if (typeof value === 'string') {
      const target = GENERATED_PATHS.some((pattern) => pattern.test(path)) ? generated : names;
      for (const match of value.matchAll(SECRET_REFERENCE)) target.add(match[1]!);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((entry, index) => visit(entry, `${path}.${index}`));
      return;
    }
    if (typeof value === 'object' && value !== null) {
      for (const [key, entry] of Object.entries(value)) visit(entry, path === '' ? key : `${path}.${key}`);
    }
  };
  visit(resources, '');
  return { names, generated };
};

/** Each secret a deploy will ask for with the environment variable a resource reads it as, once per pair. */
export const requiredSecretUses = (resources: Record<string, unknown>): Array<{ secret: string; variable: string }> => {
  const secrets = new Set(requiredSecrets(resources));
  const uses = new Map<string, { secret: string; variable: string }>();
  for (const resource of Object.values(resources)) {
    const environment = (resource as { properties?: { environment?: unknown } } | null)?.properties?.environment;
    if (!Array.isArray(environment)) continue;
    for (const entry of environment as Array<{ name?: unknown; value?: unknown }>) {
      if (typeof entry.name !== 'string' || typeof entry.value !== 'string') continue;
      for (const match of entry.value.matchAll(SECRET_REFERENCE)) {
        const secret = match[1]!;
        if (secrets.has(secret)) uses.set(`${secret}|${entry.name}`, { secret, variable: entry.name });
      }
    }
  }
  return [...uses.values()];
};

/**
 * The variables those secrets reach the app as, for a reader who knows `SESSION_SECRET` and not `session_secret`.
 * A secret referenced outside an `environment` list keeps its own name.
 */
export const requiredSecretVariables = (resources: Record<string, unknown>): string[] => {
  const uses = requiredSecretUses(resources);
  const variables = new Set(uses.map((use) => use.variable));
  const covered = new Set(uses.map((use) => use.secret));
  return [...[...variables].toSorted(), ...requiredSecrets(resources).filter((name) => !covered.has(name))];
};
