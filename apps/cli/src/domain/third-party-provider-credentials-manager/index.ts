import { getAtt, type CloudFormationValue } from '@stacktape/cloudformation/intrinsics';
import { operationProgress } from '@application-services/operation-manager';
import { ParameterNotFound } from '@aws-sdk/client-ssm';
import { configManager } from '@domain-services/config-manager';
import { stpErrors } from '@errors';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getSsmParameterNameForThirdPartyCredentials } from '@stacktape/naming/ssm-parameter-paths';
import {
  MONGODB_PROVIDER_DEFAULT_CREDENTIALS_ID,
  THIRD_PARTY_PROVIDER_CREDENTIALS_REGION,
  UPSTASH_PROVIDER_DEFAULT_CREDENTIALS_ID
} from 'src/config/constants';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import compose from '@utils/compose';
import { cancelablePublicMethods, skipInitIfInitialized } from '@utils/decorators';
import type { MongoDbAtlasProvider, UpstashProvider } from '@stacktape/config/providers';

/** A provider's config, with credentials the deploy reads from the stack's credentials provider when they are missing. */
type ProviderCredentialsInTemplate<Provider, Credential extends keyof Provider> = Omit<Provider, Credential> & {
  [Key in Credential]: CloudFormationValue<string>;
};

class ThirdPartyProviderManager {
  init = async ({
    requireAtlasCredentialsParameter,
    requireUpstashCredentialsParameter
  }: {
    requireAtlasCredentialsParameter: boolean;
    requireUpstashCredentialsParameter: boolean;
  }) => {
    if (requireAtlasCredentialsParameter || requireUpstashCredentialsParameter) {
      const loadProviderCredentialsActivity = operationProgress.start({
        kind: 'LOAD_PROVIDER_CREDENTIALS',
        title: 'Load provider credentials'
      });
      if (requireAtlasCredentialsParameter) {
        try {
          // trying to obtain credentials in
          await awsSdkManager.parameterStore.get({
            name: getSsmParameterNameForThirdPartyCredentials({
              credentialsIdentifier: MONGODB_PROVIDER_DEFAULT_CREDENTIALS_ID,
              region: THIRD_PARTY_PROVIDER_CREDENTIALS_REGION
            }),
            region: THIRD_PARTY_PROVIDER_CREDENTIALS_REGION
          });
        } catch (err) {
          if (err instanceof ParameterNotFound) {
            throw stpErrors.e113({ providerType: 'Atlas Mongo' });
          }
          throw err;
        }
      }
      if (requireUpstashCredentialsParameter) {
        try {
          // trying to obtain credentials in
          await awsSdkManager.parameterStore.get({
            name: getSsmParameterNameForThirdPartyCredentials({
              credentialsIdentifier: UPSTASH_PROVIDER_DEFAULT_CREDENTIALS_ID,
              region: THIRD_PARTY_PROVIDER_CREDENTIALS_REGION
            }),
            region: THIRD_PARTY_PROVIDER_CREDENTIALS_REGION
          });
        } catch (err) {
          if (`${err}`.includes('ParameterNotFound')) {
            throw stpErrors.e113({ providerType: 'Upstash' });
          }
          throw err;
        }
      }

      loadProviderCredentialsActivity.succeed();
    }
  };

  /** Credentials missing from the config come from the stack's credentials provider when CloudFormation runs. */
  getAtlasMongoDbProviderConfig = (): ProviderCredentialsInTemplate<
    MongoDbAtlasProvider,
    'privateKey' | 'publicKey' | 'organizationId'
  > => {
    return {
      privateKey:
        configManager.mongoDbAtlasProvider?.privateKey ||
        getAtt(cfLogicalNames.atlasMongoCredentialsProvider(), 'privateKey'),
      publicKey:
        configManager.mongoDbAtlasProvider?.publicKey ||
        getAtt(cfLogicalNames.atlasMongoCredentialsProvider(), 'publicKey'),
      organizationId:
        configManager.mongoDbAtlasProvider?.organizationId ||
        getAtt(cfLogicalNames.atlasMongoCredentialsProvider(), 'organizationId'),
      accessibility: configManager.mongoDbAtlasProvider?.accessibility
    };
  };

  getUpstashProviderConfig = (): ProviderCredentialsInTemplate<UpstashProvider, 'accountEmail' | 'apiKey'> => {
    return {
      accountEmail:
        configManager.upstashProvider?.accountEmail ||
        getAtt(cfLogicalNames.upstashCredentialsProvider(), 'accountEmail'),
      apiKey: configManager.upstashProvider?.apiKey || getAtt(cfLogicalNames.upstashCredentialsProvider(), 'apiKey')
    };
  };
}

export const thirdPartyProviderManager = compose(
  skipInitIfInitialized,
  cancelablePublicMethods
)(new ThirdPartyProviderManager());
