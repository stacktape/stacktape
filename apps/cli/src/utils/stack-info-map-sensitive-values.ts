import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { CF_ESCAPED_DYNAMIC_REFERENCE_END, CF_ESCAPED_DYNAMIC_REFERENCE_START } from 'src/config/constants';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { chunkArray } from '@utils/misc';
import { pRateLimit } from 'p-ratelimit';
import { requireAwsField } from 'src/aws/response';

const captureSecretsRegex = new RegExp(
  `${CF_ESCAPED_DYNAMIC_REFERENCE_START}(.*?)${CF_ESCAPED_DYNAMIC_REFERENCE_END}`,
  'g'
);

export const escapeCloudformationSecretDynamicReference = (node: unknown): unknown => {
  if (
    typeof node === 'string' &&
    (node.startsWith('{{resolve:ssm-secure') || node.startsWith('{{resolve:secretsmanager')) &&
    node.endsWith('}}')
  ) {
    return node.replace('{{', CF_ESCAPED_DYNAMIC_REFERENCE_START).replace('}}', CF_ESCAPED_DYNAMIC_REFERENCE_END);
  }
  return node;
};

export const locallyResolveSensitiveValue = async ({ ssmParameterName }: { ssmParameterName: string }) =>
  resolveEmbeddedReferences(await locallyResolveSSMParameter({ ssmParameterName }));

/** Resolve each deployed stack parameter once, including names shared by nested resources. */
export const locallyResolveSensitiveValues = async (ssmParameterNames: string[]) => {
  const names = [...new Set(ssmParameterNames)];
  const limit = pRateLimit({ interval: 1000, rate: 5 });
  const values = new Map<string, string>();
  // GetParameters returns results by name, in no particular input order. Resolve selectors individually
  // because two versions of the same parameter have the same returned name.
  const plainNames = names.filter((name) => !name.includes(':'));
  if (plainNames.length > 1) {
    await Promise.all(
      chunkArray(plainNames, 10).map(async (batch) => {
        // A role may allow GetParameter but not GetParameters, or deny just one item in this batch.
        const parameters = await limit(() => awsSdkManager.parameterStore.getMany({ names: batch })).catch(() => {
          if (globalStateManager.logLevel === 'debug') {
            tuiManager.debug('SSM batch read failed. Retrying each parameter individually.');
          }
          return [];
        });
        for (const { Name, Value } of parameters) {
          if (Name && Value !== undefined) values.set(Name, Value);
        }
      })
    );
  }
  await Promise.all(
    names.map(async (ssmParameterName) => {
      const raw = values.get(ssmParameterName);
      if (raw === undefined) {
        values.set(ssmParameterName, await limit(() => locallyResolveSensitiveValue({ ssmParameterName })));
      } else if (raw.includes(CF_ESCAPED_DYNAMIC_REFERENCE_START)) {
        values.set(ssmParameterName, await limit(() => resolveEmbeddedReferences(raw)));
      }
    })
  );
  return values;
};

const resolveEmbeddedReferences = async (parameterValue: string) => {
  const inlinedSecretValuesToResolve = [...new Set(parameterValue.match(captureSecretsRegex) || [])];
  const resolvedValues = new Map(
    await Promise.all(
      inlinedSecretValuesToResolve.map(
        async (escapedSecretString) =>
          [escapedSecretString, await locallyResolveEscapedReference(escapedSecretString)] as const
      )
    )
  );
  // A replacement function inserts each value as it is, even one that contains `$&` or `$$`.
  return parameterValue.replace(captureSecretsRegex, (match) => resolvedValues.get(match) ?? match);
};

const locallyResolveEscapedReference = async (escapedSecretString: string) => {
  const cleanedReference = escapedSecretString.slice(
    CF_ESCAPED_DYNAMIC_REFERENCE_START.length,
    -CF_ESCAPED_DYNAMIC_REFERENCE_END.length
  );
  const [, serviceName, ...referenceKey] = cleanedReference.split(':');
  if (serviceName === 'ssm-secure') {
    return locallyResolveSSMParameter({ ssmParameterName: referenceKey.join(':') });
  }
  if (serviceName === 'secretsmanager') {
    const [secretId, , jsonKey, versionStage, versionId] = referenceKey;
    return locallyResolveSecret({ secretId, versionId, versionStage, jsonKey });
  }
  return undefined;
};

const locallyResolveSSMParameter = async ({ ssmParameterName }: { ssmParameterName: string }) => {
  try {
    const { Parameter } = await awsSdkManager.parameterStore.get({ name: ssmParameterName });
    return requireAwsField(requireAwsField(Parameter, 'Parameter').Value, 'Parameter.Value');
  } catch (err) {
    if (globalStateManager.logLevel === 'debug') {
      tuiManager.debug(`Failed to fetch SSM parameter ${ssmParameterName}: ${err}`);
    }
  }
  return '<<UNABLE_TO_RESOLVE>>';
};

const locallyResolveSecret = async ({
  secretId,
  versionId,
  versionStage,
  jsonKey
}: {
  secretId: string;
  versionId?: string;
  versionStage?: string;
  jsonKey?: string;
}) => {
  try {
    const { SecretString } = await awsSdkManager.secrets.get({ secretId, versionId, versionStage });
    if (jsonKey) {
      return JSON.parse(requireAwsField(SecretString, 'SecretString'))[jsonKey];
    }
    return SecretString;
  } catch (err) {
    if (globalStateManager.logLevel === 'debug') {
      tuiManager.debug(`Failed to fetch secret ${secretId} (${versionId || versionStage}): ${err}`);
    }
  }
  return '<<UNABLE_TO_RESOLVE>>';
};
