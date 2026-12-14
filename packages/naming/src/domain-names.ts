import { createHash } from 'node:crypto';
import { getGloballyUniqueStackHash } from './stack-identity';

/**
 * Default-domain schemes. A version 1 suffix is a 32-bit hash that another AWS account can match with a chosen stack
 * name; stacks that already use one keep it, so their URLs do not change. A version 2 suffix is 80 bits of SHA-256,
 * which no chosen stack name can match. Version 3 names come from the Console's registry of names
 * (`web-myshop-production.stacktape-app.com`); a version 3 name the registry did not hand out uses the version 2 suffix.
 */
const DEFAULT_DOMAINS_VERSIONS = [1, 2, 3] as const;
/**
 * The version a new stack gets from a CLI that does not send the names it needs (Stacktape 4.1 and older), and the
 * suffix scheme of a version 3 name the registry did not hand out. The Console decides which version each stack
 * keeps, so it must be built from the same public commit as this package. These exports were renamed when version 3
 * was added, so a Console built against a different scheme fails to compile instead of handing out the wrong names.
 * Rename them again whenever their values change.
 */
export const HASHED_DEFAULT_DOMAINS_VERSION = 2;
/** The version a new stack gets from a CLI that sends the default-domain names it needs. */
export const REGISTERED_DEFAULT_DOMAINS_VERSION = 3;

export const STACKTAPE_APP_ROOT_DOMAIN = 'stacktape-app.com';

export const getDefaultDomainRootSuffix = ({ version }: { version: number }) =>
  (DEFAULT_DOMAINS_VERSIONS as readonly number[]).includes(version) ? `.${STACKTAPE_APP_ROOT_DOMAIN}` : undefined;

const getCollisionResistantStackHash = ({
  stackName,
  region,
  accountId
}: {
  stackName: string;
  region: string;
  accountId: string;
}) => createHash('sha256').update(`${region}\0${stackName}\0${accountId}`, 'utf8').digest('hex').slice(0, 20);

export const getDefaultDomainSuffixForStack = ({
  stackName,
  region,
  accountId,
  version
}: {
  stackName: string;
  region: string;
  accountId: string;
  version: number;
}) => {
  const rootSuffix = getDefaultDomainRootSuffix({ version });
  if (!rootSuffix) return undefined;
  // Version 3 names outside the registry use the version 2 suffix.
  const hash =
    version === 1
      ? getGloballyUniqueStackHash({ stackName, region, accountId })
      : getCollisionResistantStackHash({ stackName, region, accountId });
  return `-${hash}${rootSuffix}`;
};

export const isDefaultDomainSuffixForStack = ({
  domainName,
  ...stack
}: {
  domainName: string;
  region: string;
  accountId: string;
  stackName: string;
  version: number;
}) => {
  const suffix = getDefaultDomainSuffixForStack(stack);
  return suffix ? domainName.endsWith(suffix) : false;
};

export const getPrefixForUserAppResourceDefaultDomainName = ({
  stpResourceName,
  stackName,
  cdn
}: {
  stpResourceName: string;
  stackName: string;
  cdn?: boolean;
}) => `${stpResourceName.toLowerCase()}${cdn ? '-cdn' : ''}-${stackName}`;

/** Whether a domain is under `stacktape-app.com`, the zone of Stacktape-provided addresses. */
export const isStacktapeAppDomain = (domainName: string) =>
  domainName.toLowerCase().endsWith(`.${STACKTAPE_APP_ROOT_DOMAIN}`);

/** The part of a `stacktape-app.com` domain before `.stacktape-app.com`, or `undefined` for any other domain. */
export const getStacktapeAppLabel = (domainName: string) =>
  isStacktapeAppDomain(domainName)
    ? domainName.toLowerCase().slice(0, -`.${STACKTAPE_APP_ROOT_DOMAIN}`.length)
    : undefined;

/** The length a name someone chooses may have. Names the registry assigns to default domains may use a whole label. */
export const CHOSEN_STACKTAPE_APP_LABEL_LENGTH = { min: 3, max: 40 } as const;
export const DNS_LABEL_MAX_LENGTH = 63;

/**
 * The tail of a hashed default domain: `-` and 8 (version 1) or 20 (version 2) hex characters. No registered name
 * ends like this, so nobody can register the existing or future hashed address of another stack.
 */
const HASHED_DEFAULT_DOMAIN_TAIL = /-(?:[0-9a-f]{8}|[0-9a-f]{20})$/;

/**
 * Says why a label cannot be a registered `stacktape-app.com` name, or returns `undefined` when its format is fine.
 * These are the format rules only, shared by the CLI (offline validation) and the Console (enforcement); the Console
 * also refuses reserved and blocked names. The message completes a sentence about the name.
 */
export const getStacktapeAppLabelProblem = (
  label: string,
  { maxLength = CHOSEN_STACKTAPE_APP_LABEL_LENGTH.max }: { maxLength?: number } = {}
): string | undefined => {
  if (label.includes('.')) {
    return 'has more than one part before .stacktape-app.com; use a single name such as `myshop.stacktape-app.com`';
  }
  if (!/^[a-z0-9-]*$/.test(label)) return 'may contain only lowercase letters, digits and hyphens';
  if (label.length < CHOSEN_STACKTAPE_APP_LABEL_LENGTH.min || label.length > maxLength) {
    return `must be ${CHOSEN_STACKTAPE_APP_LABEL_LENGTH.min} to ${maxLength} characters long before .stacktape-app.com`;
  }
  if (label.startsWith('-') || label.endsWith('-')) return 'must start and end with a letter or a digit';
  if (label.startsWith('xn--')) return 'cannot start with `xn--`';
  if (HASHED_DEFAULT_DOMAIN_TAIL.test(label)) {
    return 'cannot end with a hyphen and 8 or 20 hex characters, the shape of automatic Stacktape addresses';
  }
  return undefined;
};

/** Stacktape's original default prefix. Pools deployed with it keep it, so their hosted UI URL does not change. */
export const getUserPoolDomainPrefix = (stackName: string, userPoolName: string) => {
  return `${stackName}-${userPoolName}`.toLowerCase();
};

/** Cognito's rules for a prefix domain (CreateUserPoolDomain). */
const USER_POOL_DOMAIN_PREFIX_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const USER_POOL_DOMAIN_PREFIX_MAX_LENGTH = 63;
const USER_POOL_DOMAIN_PREFIX_RESERVED_WORDS = ['aws', 'amazon', 'cognito'];

/** Says why Cognito rejects a prefix domain, or returns `undefined` when it accepts it. */
export const getUserPoolDomainPrefixProblem = (prefix: string) => {
  if (!USER_POOL_DOMAIN_PREFIX_PATTERN.test(prefix)) {
    return `Cognito accepts 1 to ${USER_POOL_DOMAIN_PREFIX_MAX_LENGTH} lowercase letters, digits and hyphens, starting and ending with a letter or digit`;
  }
  const reservedWord = USER_POOL_DOMAIN_PREFIX_RESERVED_WORDS.find((word) => prefix.includes(word));
  if (reservedWord) {
    return `it contains "${reservedWord}", and Cognito rejects a prefix that contains "aws", "amazon" or "cognito"`;
  }
  return undefined;
};

/**
 * The prefix for a pool that sets neither `hostedUiDomainPrefix` nor a custom domain. It is the original default when
 * Cognito accepts that. Otherwise the original default loses its reserved words and invalid characters, is shortened,
 * and ends with a hash of the original, so two pools whose names clean up to the same text still get different
 * prefixes.
 */
export const getDefaultUserPoolDomainPrefix = (stackName: string, userPoolName: string) => {
  const original = getUserPoolDomainPrefix(stackName, userPoolName);
  if (!getUserPoolDomainPrefixProblem(original)) return original;
  let cleaned = original.replace(/[^a-z0-9-]/g, '-');
  let previous: string;
  do {
    previous = cleaned;
    USER_POOL_DOMAIN_PREFIX_RESERVED_WORDS.forEach((word) => {
      cleaned = cleaned.replaceAll(word, '-');
    });
  } while (cleaned !== previous);
  const hash = createHash('sha256').update(original, 'utf8').digest('hex').slice(0, 8);
  const head = cleaned
    .replace(/-+/g, '-')
    .replace(/^-/, '')
    .slice(0, USER_POOL_DOMAIN_PREFIX_MAX_LENGTH - hash.length - 1)
    .replace(/-$/, '');
  return head ? `${head}-${hash}` : hash;
};
