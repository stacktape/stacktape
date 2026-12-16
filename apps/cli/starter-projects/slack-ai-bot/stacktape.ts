import {
  $Secret,
  JsBundleLambdaPackaging,
  LambdaFunction,
  SqsIntegration,
  SqsQueue,
  defineConfig,
} from '../../__release-npm';

export default defineConfig(() => {
  const mentions = new SqsQueue({
    visibilityTimeoutSeconds: 180,
  });
  const receiveEvent = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/receive-event.ts',
    }),
    memory: 512,
    timeout: 10,
    connectTo: [mentions],
    environment: {
      SLACK_SIGNING_SECRET: $Secret('slack-signing-secret'),
    },
    url: {
      enabled: true,
    },
  });
  const answerMention = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/answer-mention.ts',
    }),
    memory: 1024,
    timeout: 120,
    environment: {
      SLACK_BOT_TOKEN: $Secret('slack-bot-token'),
      // The stronger `global.anthropic.claude-opus-5-5` has to be enabled in your AWS account first.
      AI_MODEL: 'global.amazon.nova-2-lite-v1:0',
    },
    iamRoleStatements: [
      {
        Resource: ['*'],
        Effect: 'Allow',
        Action: ['bedrock:InvokeModel'],
      },
    ],
    events: [
      new SqsIntegration({
        sqsQueueName: mentions,
        batchSize: 1,
      }),
    ],
  });

  return {
    resources: {
      receiveEvent,
      mentions,
      answerMention,
    },
  };
});
