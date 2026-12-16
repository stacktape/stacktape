import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';

// Signs requests with the function's IAM role, so there is no API key to manage.
const bedrock = createAmazonBedrock({ credentialProvider: fromNodeProviderChain() });

/** Returns vectors with 1024 numbers, the size of the `embedding` column. */
export const embeddingModel = bedrock.embedding('amazon.titan-embed-text-v2:0');

export const chatModel = () => bedrock(process.env.AI_MODEL!);
