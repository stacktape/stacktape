import type { Change } from '@aws-sdk/client-cloudformation';
import { SSR_ORIGIN_SECRET_ENV, SSR_ORIGIN_VERIFY_HEADER } from '@stacktape/packaging/web/constants';

export const MASKED_CHANGE_SET_VALUE = '{{stacktape:MASKED}}';

const collectOriginSecrets = (value: unknown, secrets: Set<string>) => {
  if (Array.isArray(value)) {
    value.forEach((item) => collectOriginSecrets(item, secrets));
    return;
  }
  if (!value || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  if (typeof record[SSR_ORIGIN_SECRET_ENV] === 'string') secrets.add(record[SSR_ORIGIN_SECRET_ENV]);
  if (record.HeaderName === SSR_ORIGIN_VERIFY_HEADER && typeof record.HeaderValue === 'string') {
    secrets.add(record.HeaderValue);
  }
  Object.values(record).forEach((item) => collectOriginSecrets(item, secrets));
};

const parseContext = (context: string | undefined): unknown => {
  if (!context) return undefined;
  try {
    return JSON.parse(context);
  } catch {
    return undefined;
  }
};

/**
 * A change set described with property values shows the resolved value of every `Fn::GetAtt`, including the CDN origin
 * secret that server functions and CloudFront share. CloudFormation masks only dynamic references, so the secret would
 * reach `diff --json` output and CI logs. Finds it where Stacktape puts it (the server function's environment variable
 * and the distribution's origin header) and masks every occurrence of its value in the changes.
 */
export const maskChangeSetSecrets = (changes: Change[] | undefined): Change[] | undefined => {
  if (!changes?.length) return changes;
  const secrets = new Set<string>();
  for (const { ResourceChange } of changes) {
    collectOriginSecrets(parseContext(ResourceChange?.BeforeContext), secrets);
    collectOriginSecrets(parseContext(ResourceChange?.AfterContext), secrets);
  }
  // Values CloudFormation already masks or cannot know yet are not secrets.
  const values = [...secrets].filter((secret) => secret && !secret.startsWith('{{'));
  if (!values.length) return changes;
  // The generated secret is base64url, so it reads the same inside the JSON-encoded contexts and the detail values.
  let serialized = JSON.stringify(changes);
  for (const value of values) serialized = serialized.replaceAll(value, MASKED_CHANGE_SET_VALUE);
  return JSON.parse(serialized) as Change[];
};
