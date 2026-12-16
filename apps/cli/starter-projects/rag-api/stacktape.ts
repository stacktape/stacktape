import {
  $Secret,
  HttpApiGateway,
  HttpApiIntegration,
  JsBundleLambdaPackaging,
  LambdaFunction,
  LocalScript,
  RdsEnginePostgres,
  RelationalDatabase,
  defineConfig,
} from '../../__release-npm';

export default defineConfig(() => {
  const apiGateway = new HttpApiGateway({
    cors: {
      enabled: true,
    },
  });
  const database = new RelationalDatabase({
    credentials: {
      masterUserPassword: $Secret('database.password'),
    },
    engine: new RdsEnginePostgres({
      version: '18',
      primaryInstance: {
        instanceSize: 'db.t4g.micro',
      },
    }),
  });
  const ingest = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/ingest.ts',
    }),
    memory: 1024,
    timeout: 30,
    connectTo: [database],
    iamRoleStatements: [
      {
        Resource: ['*'],
        Effect: 'Allow',
        Action: ['bedrock:InvokeModel'],
      },
    ],
    events: [
      new HttpApiIntegration({
        httpApiGatewayName: apiGateway,
        path: '/documents',
        method: 'POST',
        payloadFormat: '2.0',
      }),
    ],
  });
  const ask = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/ask.ts',
    }),
    memory: 1024,
    timeout: 30,
    connectTo: [database],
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
      new HttpApiIntegration({
        httpApiGatewayName: apiGateway,
        path: '/ask',
        method: 'POST',
        payloadFormat: '2.0',
      }),
    ],
  });

  const setUpDatabase = new LocalScript({
    executeCommand: 'node scripts/set-up-database.mjs',
    connectTo: [database],
  });

  return {
    resources: {
      apiGateway,
      database,
      ingest,
      ask,
    },
    scripts: {
      setUpDatabase,
    },
    hooks: {
      afterDeploy: [
        {
          scriptName: 'setUpDatabase',
        },
      ],
    },
  };
});
