import { defaultProvider } from '@aws-sdk/credential-provider-node';
import type { AwsClientContextInput } from 'src/aws/context';
import type { AwsCredentials } from 'src/aws/credentials';
import type { SupportedAWSRegion as AWSRegion } from '@stacktape/config/aws-regions';
import { retryPlugin } from 'src/aws/client-middleware';

export const getAwsSdkManager = async (input?: {
  region?: string;
  credentials?: AwsCredentials;
  plugins?: AwsClientContextInput['plugins'];
}) => {
  // It brings in every AWS client Stacktape has, which take over a second to load in Lambda, and few events need it.
  const { AwsSdkManager } = await import('src/aws/sdk-manager');
  const awsSdkManager = new AwsSdkManager();
  awsSdkManager.init({
    credentials: input?.credentials || (await defaultProvider()()),
    region: (input?.region || process.env.AWS_REGION) as AWSRegion,
    plugins: input?.plugins || [retryPlugin]
  });
  return awsSdkManager;
};

/**
 * Returns a value that the function's environment or an AWS response always carries. A missing one fails with a clear
 * error instead of a `TypeError` or the text "undefined" further on.
 */
export const requireValue = <T>(value: T | undefined, description: string): T => {
  if (value === undefined) {
    throw new Error(`The Stacktape service function is missing ${description}.`);
  }
  return value;
};

/** Returns an environment variable that the CLI always sets on the Stacktape service function. */
export const requireEnv = (name: string) => requireValue(process.env[name], `the ${name} environment variable`);
