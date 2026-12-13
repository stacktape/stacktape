import type { EnvironmentVariableUse } from '../../facts/service';

const SECRETISH_NAME = /SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY|APIKEY|ACCESS_KEY|CREDENTIAL|_KEY$/;

/** Names of credentials that `SECRETISH_NAME`, which also decides a variable's role, does not cover. */
const CREDENTIAL_NAME = /PASS|PWD|SALT|DSN|LICEN[CS]E/;

/** Values that are not settings to carry over to AWS. */
const NOT_A_SETTING: readonly RegExp[] = [
  // A credential: a URL with a user in it, or one long opaque token.
  /:\/\/[^/\s@]+@/,
  /^[A-Za-z0-9+/_=-]{32,}$/,
  // A placeholder the developer was meant to replace.
  /[<>]/,
  // An address on the developer's machine, inside the Compose network (`http://jaeger:4317`, `jaeger:4317`), or on
  // the platform the project is leaving.
  /\b(?:localhost|127\.0\.0\.1|host\.docker\.internal)\b/,
  /:\/\/[^/.:\s]+(?::\d+)?(?:\/|$)/,
  /^[A-Za-z][\w-]*:\d+$/,
  /\.(?:herokuapp\.com|onrender\.com|fly\.dev|railway\.app|vercel\.app)\b/i
];

/**
 * The value a committed deployment file gives a variable, when it is an ordinary setting.
 *
 * The file is already in the repository, so writing `LOG_CHANNEL=stderr` into the config reveals nothing, and it
 * saves the user from creating a secret for it. A credential stays a secret, and a local address stays a question.
 */
export const safeDeclaredLiteral = (name: string, value: unknown): string | undefined => {
  if (SECRETISH_NAME.test(name) || CREDENTIAL_NAME.test(name.toUpperCase())) return undefined;
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') return undefined;
  let literal = String(value).trim();
  // Compose frequently states a configurable value as `${NAME:-production}`. The fallback is the
  // deployment's actual declared default; the interpolation expression itself is not useful on AWS.
  const interpolation = /^\$\{[A-Za-z_][A-Za-z0-9_]*(?::-|-)([^}]*)\}$/.exec(literal);
  if (interpolation !== null) literal = interpolation[1]!.trim();
  if (
    literal === '' ||
    literal.length > 200 ||
    /[\r\n]/.test(literal) ||
    literal.includes(String.fromCharCode(0)) ||
    literal.includes('${') ||
    NOT_A_SETTING.some((pattern) => pattern.test(literal))
  )
    return undefined;
  return literal;
};

/**
 * Classifies an environment entry that an infrastructure declaration assigns a value to.
 * CDK and Terraform expose different object syntaxes, but once a name and dependency binding
 * have been extracted they carry the same inference semantics.
 */
export const declaredEnvironmentVariable = ({
  name,
  dependencyName,
  evidence,
  value
}: {
  name: string;
  dependencyName: string | undefined;
  evidence: EnvironmentVariableUse['evidence'] | undefined;
  value?: unknown;
}): EnvironmentVariableUse => ({
  name,
  role:
    dependencyName !== undefined
      ? 'infra-dependency'
      : SECRETISH_NAME.test(name)
        ? 'third-party-secret'
        : 'runtime-config',
  ...(dependencyName === undefined ? {} : { dependencyName }),
  hasDeclaredValue: true,
  ...(dependencyName !== undefined || SECRETISH_NAME.test(name)
    ? {}
    : safeDeclaredLiteral(name, value) === undefined
      ? {}
      : { safeLiteralValue: safeDeclaredLiteral(name, value) }),
  required: true,
  evidence: evidence ?? []
});
