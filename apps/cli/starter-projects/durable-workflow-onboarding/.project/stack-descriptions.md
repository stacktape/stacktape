### 1.1 HTTP API Gateway

Receives HTTP requests and routes them to the `api` function.

```yml
resources:
  apiGateway:
    type: http-api-gateway
    properties:
      cors:
        enabled: true
```

### 1.2 Durable workflow

Runs `src/workflows/onboarding.ts` on AWS Lambda durable functions. The code uses AWS's SDK,
`@aws/durable-execution-sdk-js`. AWS saves the result of each finished step, so a run continues where it stopped after a
wait, a crash or a deploy. A run keeps the code and environment of the deploy that started it.

`historyRetentionDays` keeps the history of finished runs for 30 days. A run can last up to 366 days by default.

```yml
onboarding:
  type: durable-workflow
  properties:
    packaging:
      type: js-bundle
      properties:
        entryfilePath: ./src/workflows/onboarding.ts
    historyRetentionDays: 30
```

### 1.3 API function

Starts runs and answers the approval with `@stacktape/workflows`:

- `POST /users/{userId}/onboarding` starts the onboarding run of a user.
- `POST /approvals` answers the approval step with the callback ID from the approval email.

The API has no sign-in, to keep the example short; put it behind your app's auth before real use. It does not return
runs, because a run holds its input and result. Follow runs with `stacktape workflow show` or in the Stacktape Console.

`connectTo` gives the function the workflow's address in `STP_ONBOARDING_ARN` and the permissions to start runs, read
them and answer callbacks. `bundleAwsSdk` bundles the Lambda client this project pins, because the client in the Lambda
runtime can be too old for durable workflows.

```yml
api:
  type: function
  properties:
    packaging:
      type: js-bundle
      properties:
        entryfilePath: ./src/api.ts
        bundleAwsSdk: true
    memory: 512
    connectTo:
      - onboarding
    events:
      - type: http-api-gateway
        properties:
          httpApiGatewayName: apiGateway
          path: /users/{userId}/onboarding
          method: POST
      - type: http-api-gateway
        properties:
          httpApiGatewayName: apiGateway
          path: /approvals
          method: POST
```
