import { DynamoDbTable, JsBundleLambdaPackaging, LambdaFunction, defineConfig } from '../../__release-npm';

export default defineConfig(() => {
  const conversations = new DynamoDbTable({
    primaryKey: {
      partitionKey: {
        name: 'conversationId',
        type: 'string',
      },
      sortKey: {
        name: 'timestamp',
        type: 'string',
      },
    },
  });
  const agent = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/index.ts',
    }),
    memory: 1024,
    timeout: 120,
    connectTo: [conversations],
    environment: {
      // The stronger `global.anthropic.claude-opus-5-5` has to be enabled in your AWS account first.
      AI_MODEL: 'global.amazon.nova-2-lite-v1:0',
    },
    iamRoleStatements: [
      {
        Resource: ['*'],
        Effect: 'Allow',
        Action: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
      },
    ],
    url: {
      enabled: true,
      responseStreamEnabled: true,
    },
  });

  return {
    resources: {
      agent,
      conversations,
    },
  };
});
