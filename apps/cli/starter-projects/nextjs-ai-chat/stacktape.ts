import { DynamoDbTable, NextjsWeb, defineConfig } from '../../__release-npm';

export default defineConfig(() => {
  const chats = new DynamoDbTable({
    primaryKey: {
      partitionKey: {
        name: 'id',
        type: 'string',
      },
    },
  });
  const web = new NextjsWeb({
    appDirectory: './',
    streamingEnabled: true,
    connectTo: [chats],
    environment: {
      // The stronger `global.anthropic.claude-opus-5-5` has to be enabled in your AWS account first.
      AI_MODEL: 'global.amazon.nova-2-lite-v1:0',
    },
    serverLambda: {
      timeout: 30,
    },
    iamRoleStatements: [
      {
        Resource: ['*'],
        Effect: 'Allow',
        Action: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
      },
    ],
  });

  return {
    resources: {
      web,
      chats,
    },
  };
});
