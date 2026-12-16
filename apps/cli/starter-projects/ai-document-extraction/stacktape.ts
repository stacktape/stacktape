import {
  Bucket,
  DynamoDbTable,
  HttpApiGateway,
  HttpApiIntegration,
  JsBundleLambdaPackaging,
  LambdaFunction,
  S3Integration,
  defineConfig,
} from '../../__release-npm';

export default defineConfig(() => {
  const apiGateway = new HttpApiGateway({
    cors: {
      enabled: true,
    },
  });
  const uploads = new Bucket({
    cors: {
      enabled: true,
    },
  });
  const documents = new DynamoDbTable({
    primaryKey: {
      partitionKey: {
        name: 'id',
        type: 'string',
      },
    },
  });
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts',
    }),
    memory: 512,
    connectTo: [uploads, documents],
    events: [
      new HttpApiIntegration({
        httpApiGatewayName: apiGateway,
        path: '/{proxy+}',
        method: '*',
        payloadFormat: '2.0',
      }),
    ],
  });
  const extract = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/extract.ts',
    }),
    memory: 1024,
    timeout: 180,
    connectTo: [uploads, documents],
    environment: {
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
      new S3Integration({
        bucketArn: uploads.arn,
        s3EventType: 's3:ObjectCreated:*',
      }),
    ],
  });

  return {
    resources: {
      apiGateway,
      uploads,
      documents,
      api,
      extract,
    },
  };
});
