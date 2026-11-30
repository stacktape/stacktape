import {
  DurableWorkflow,
  HttpApiGateway,
  HttpApiIntegration,
  JsBundleLambdaPackaging,
  LambdaFunction,
  defineConfig
} from '../../__release-npm';

export default defineConfig(() => {
  const apiGateway = new HttpApiGateway({
    cors: {
      enabled: true
    }
  });
  const onboarding = new DurableWorkflow({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/workflows/onboarding.ts'
    }),
    historyRetentionDays: 30
  });
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/api.ts',
      bundleAwsSdk: true
    }),
    memory: 512,
    connectTo: [onboarding],
    events: [
      new HttpApiIntegration({
        httpApiGatewayName: 'apiGateway',
        path: '/users/{userId}/onboarding',
        method: 'POST'
      }),
      new HttpApiIntegration({
        httpApiGatewayName: 'apiGateway',
        path: '/users/{userId}/onboarding',
        method: 'GET'
      }),
      new HttpApiIntegration({
        httpApiGatewayName: 'apiGateway',
        path: '/approvals',
        method: 'POST'
      })
    ]
  });

  return {
    resources: { apiGateway, onboarding, api }
  };
});
