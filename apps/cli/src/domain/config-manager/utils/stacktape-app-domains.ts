import type { DomainConfiguration } from '@stacktape/config/shared';
import {
  getStacktapeAppLabel,
  getStacktapeAppLabelProblem,
  isStacktapeAppDomain
} from '@stacktape/naming/domain-names';
import { CliError } from '@utils/errors';
import { normalizeDomainName } from '@utils/domains';

/**
 * A `*.stacktape-app.com` name written in `customDomains` is the resource's Stacktape-provided address, chosen instead
 * of the automatic one. It is served like the automatic one (the stack's wildcard certificate and a DNS record the
 * Console writes), not like an own domain (hosted zone, certificate and DNS record in the user's account). So it is
 * lifted out of `customDomains` before anything reads them, and the default-domain pipeline uses it as the resource's
 * default domain.
 */

/** Which address of a resource a chosen name replaces: the resource's own, or its CDN's. */
export type StacktapeAppDomainPart = 'main' | 'cdn';

/** Chosen names by top-level resource name. */
export type ChosenStacktapeAppDomains = Map<string, Partial<Record<StacktapeAppDomainPart, ChosenStacktapeAppDomain>>>;
export type ChosenStacktapeAppDomain = { domainName: string; label: string; configPath: string };

/** One `*.stacktape-app.com` address the configuration needs, keyed by the CLI's default prefix. */
export type StacktapeAppAddress = {
  prefix: string;
  /** The name chosen in `customDomains`; without it the Console assigns one. */
  chosen?: ChosenStacktapeAppDomain;
  /** The stack's wildcard certificate is needed for this address (an HTTPS or TLS listener, an API, a CDN). */
  needsCertificate: boolean;
  /**
   * The resource is served on this address. `false` for a load balancer that also has listeners with your own
   * certificates: it keeps its AWS name, but the wildcard certificate still goes to its other listeners.
   */
  served: boolean;
  resourceName: string;
  part: StacktapeAppDomainPart;
};

const COMPOSITE_CDN_TYPES = new Set([
  'nextjs-web',
  'astro-web',
  'nuxt-web',
  'sveltekit-web',
  'solidstart-web',
  'tanstack-web',
  'remix-web',
  'hosting-bucket'
]);

/** Where each resource type that supports a chosen name keeps it, and which address it replaces. */
const SUPPORTED_LISTS: Record<string, { path: 'customDomains' | 'cdn.customDomains'; part: StacktapeAppDomainPart }[]> =
  {
    'application-load-balancer': [
      { path: 'customDomains', part: 'main' },
      { path: 'cdn.customDomains', part: 'cdn' }
    ],
    'network-load-balancer': [{ path: 'customDomains', part: 'main' }],
    'http-api-gateway': [
      { path: 'customDomains', part: 'main' },
      { path: 'cdn.customDomains', part: 'cdn' }
    ],
    'web-service': [
      { path: 'customDomains', part: 'main' },
      { path: 'cdn.customDomains', part: 'cdn' }
    ],
    bucket: [{ path: 'cdn.customDomains', part: 'cdn' }],
    function: [{ path: 'cdn.customDomains', part: 'cdn' }],
    ...Object.fromEntries([...COMPOSITE_CDN_TYPES].map((type) => [type, [{ path: 'customDomains', part: 'cdn' }]]))
  };

/** The part of a top-level resource whose chosen name applies to a CDN of one of its nested resources. */
export const isCompositeCdnType = (type: string | undefined) => COMPOSITE_CDN_TYPES.has(type ?? '');

const domainNameOf = (entry: unknown) =>
  typeof entry === 'string'
    ? entry
    : entry && typeof entry === 'object' && typeof (entry as DomainConfiguration).domainName === 'string'
      ? (entry as DomainConfiguration).domainName
      : undefined;

const invalid = (code: string, message: string, hints?: string[]) =>
  new CliError({ category: 'CONFIG_VALIDATION', code, message, hints });

const SINGLE_NAME_HINT = 'Use a single name such as `myshop.stacktape-app.com`.';

/**
 * Finds `*.stacktape-app.com` names in domain settings that cannot serve them (`customDomains` and `customDomain` of
 * other resource types). A name elsewhere, such as the `domainName` of a CDN's custom origin, only points at an
 * address and is fine.
 */
const findUnsupportedNames = (
  value: unknown,
  path: string,
  found: { path: string; domainName: string }[],
  insideDomainSettings = false
) => {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      if (insideDomainSettings && typeof item === 'string' && isStacktapeAppDomain(normalizeDomainName(item))) {
        found.push({ path: `${path}[${index}]`, domainName: item });
      } else findUnsupportedNames(item, `${path}[${index}]`, found, insideDomainSettings);
    });
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (
      insideDomainSettings &&
      key === 'domainName' &&
      typeof child === 'string' &&
      isStacktapeAppDomain(normalizeDomainName(child))
    ) {
      found.push({ path, domainName: child });
    } else {
      findUnsupportedNames(
        child,
        path ? `${path}.${key}` : key,
        found,
        insideDomainSettings || key === 'customDomains' || key === 'customDomain'
      );
    }
  }
};

type ResourceDefinitions = Record<string, { type: string; properties?: object }>;

/**
 * Returns `resources` without the `*.stacktape-app.com` names of their `customDomains` lists, and those names by
 * resource. The input is not changed: the resolved configuration can share objects with the raw one. Throws a config
 * validation error for a name that cannot work where it is written.
 */
export const liftChosenStacktapeAppDomains = <TResources extends ResourceDefinitions | undefined>(
  resources: TResources
): { resources: TResources; chosen: ChosenStacktapeAppDomains } => {
  const chosen: ChosenStacktapeAppDomains = new Map();
  const seen = new Map<string, string>();
  if (!resources) return { resources, chosen };
  const lifted: ResourceDefinitions = { ...resources };
  for (const [resourceName, original] of Object.entries(resources)) {
    if (!original?.properties) continue;
    const properties: Record<string, unknown> = { ...(original.properties as Record<string, unknown>) };
    if (properties.cdn && typeof properties.cdn === 'object') properties.cdn = { ...(properties.cdn as object) };
    const definition = { ...original, properties };
    for (const { path, part } of SUPPORTED_LISTS[definition.type] ?? []) {
      const owner = path === 'cdn.customDomains' ? (properties.cdn as Record<string, unknown> | undefined) : properties;
      const list = owner?.customDomains;
      if (!Array.isArray(list)) continue;
      const configPath = `resources.${resourceName}.properties.${path}`;
      const names = list.filter((entry) => {
        const domainName = domainNameOf(entry);
        return domainName !== undefined && isStacktapeAppDomain(normalizeDomainName(domainName));
      });
      if (!names.length) continue;
      if (names.length > 1) {
        throw invalid(
          'CONFIG_STACKTAPE_APP_DOMAIN_MULTIPLE',
          `${configPath} has ${names.length} stacktape-app.com names. A resource and a CDN can each have one.`,
          ['Keep one of them. Every other name of the resource needs to be your own domain, in a separate resource.']
        );
      }
      if (names.length !== list.length) {
        throw invalid(
          'CONFIG_STACKTAPE_APP_DOMAIN_WITH_OWN_DOMAINS',
          `${configPath} mixes a stacktape-app.com name with your own domains. A stacktape-app.com name is used only when the list has no domain of your own.`,
          ['Keep either the stacktape-app.com name or your own domains in this list.']
        );
      }
      const entry = names[0];
      if (entry && typeof entry === 'object') {
        const { customCertificateArn, disableDnsRecordCreation } = entry as DomainConfiguration;
        if (customCertificateArn || disableDnsRecordCreation) {
          throw invalid(
            'CONFIG_STACKTAPE_APP_DOMAIN_OPTIONS',
            `${configPath} sets ${customCertificateArn ? '`customCertificateArn`' : '`disableDnsRecordCreation`'} on a stacktape-app.com name. Stacktape provides the certificate and the DNS record of these names.`,
            ['Remove that property, or use your own domain.']
          );
        }
      }
      const domainName = normalizeDomainName(domainNameOf(entry)!);
      const label = getStacktapeAppLabel(domainName)!;
      const problem = getStacktapeAppLabelProblem(label);
      if (problem) {
        throw invalid('CONFIG_STACKTAPE_APP_DOMAIN_INVALID', `The name ${domainName} in ${configPath} ${problem}.`, [
          SINGLE_NAME_HINT
        ]);
      }
      const previous = seen.get(domainName);
      if (previous) {
        throw invalid(
          'CONFIG_DOMAIN_ASSOCIATION_CONFLICT',
          `${domainName} is set in both ${previous} and ${configPath}. A name belongs to one resource.`
        );
      }
      seen.set(domainName, configPath);
      chosen.set(resourceName, { ...chosen.get(resourceName), [part]: { domainName, label, configPath } });
      if (path === 'cdn.customDomains') delete owner!.customDomains;
      else delete properties.customDomains;
    }
    const unsupported: { path: string; domainName: string }[] = [];
    findUnsupportedNames(properties, `resources.${resourceName}.properties`, unsupported);
    if (unsupported.length) {
      throw invalid(
        'CONFIG_STACKTAPE_APP_DOMAIN_UNSUPPORTED',
        `${unsupported[0]!.domainName} (${unsupported[0]!.path}): a ${definition.type} resource cannot use a stacktape-app.com name. Use your own domain here.`,
        [
          'stacktape-app.com names work on web services, load balancers, HTTP APIs, CDNs, hosting buckets and the web framework resources.'
        ]
      );
    }
    if (chosen.has(resourceName)) lifted[resourceName] = definition;
  }
  return { resources: lifted as TResources, chosen };
};

/** A chosen name that ended up on no address: the resource does not serve one in this configuration. */
export const unusedChosenDomainError = ({
  domain,
  part
}: {
  domain: ChosenStacktapeAppDomain;
  part: StacktapeAppDomainPart;
}) =>
  invalid(
    'CONFIG_STACKTAPE_APP_DOMAIN_UNUSED',
    part === 'cdn'
      ? `${domain.domainName} in ${domain.configPath} is not used: the CDN is not enabled.`
      : `${domain.domainName} in ${domain.configPath} is not used: the resource serves no stacktape-app.com address in this configuration, because its listeners use your own certificates (customCertificateArns).`,
    [part === 'cdn' ? 'Set `cdn.enabled: true`, or remove the name.' : 'Use your own domain, or remove the name.']
  );
