import { BuildpackImagePackaging, DynamoDbTable, WebService, defineConfig } from '../../__release-npm';

export default defineConfig(() => {
  const conversations = new DynamoDbTable({
    primaryKey: {
      partitionKey: {
        name: 'id',
        type: 'string',
      },
    },
  });
  const agent = new WebService({
    packaging: new BuildpackImagePackaging({
      startCommand: 'uvicorn app.main:app --host 0.0.0.0 --port $PORT',
    }),
    resources: {
      cpu: 0.25,
      memory: 512,
    },
    connectTo: [conversations],
    environment: {
      // The stronger `global.anthropic.claude-opus-5-5` has to be enabled in your AWS account first.
      AI_MODEL: 'global.amazon.nova-2-lite-v1:0',
      // Pydantic AI otherwise prints an advertisement to the logs and checks for its updates.
      PYDANTIC_AI_NO_BANNER: '1',
      PYDANTIC_AI_NO_VERSION_CHECK: '1',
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
      agent,
      conversations,
    },
  };
});
