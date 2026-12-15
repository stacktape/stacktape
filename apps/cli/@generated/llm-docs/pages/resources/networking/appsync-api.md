# AppSync API

Creates a managed, pay-per-request AWS AppSync GraphQL endpoint backed by Lambda resolvers. Provide a `schema.graphql` file and attach Lambda functions directly to fields; Stacktape creates the API, data sources, scoped IAM roles, resolvers, and logs.

Each configured field maps directly to one Lambda function (no VTL or pipeline resolvers to learn). The handler receives the standard AppSync event with `arguments`, `identity`, `source`, and field metadata.


## Basic example

Create `schema.graphql` in the project root:

```graphql
type Query {
  user(id: ID!): User
}

type User {
  id: ID!
  name: String!
}
```

Configure the API and attach a Lambda resolver to `Query.user`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  AppSyncApi,
  AppSyncIamAuthentication,
  LambdaFunction,
  JsBundleLambdaPackaging,
  AppSyncApiIntegration
} from 'stacktape';

export default defineConfig(() => {
  const graphql = new AppSyncApi({
    authentication: new AppSyncIamAuthentication()
  });

  const getUser = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/get-user.ts'
    }),
    events: [
      new AppSyncApiIntegration({
        appsyncApiName: graphql,
        field: 'Query.user'
      })
    ]
  });

  return {
    resources: {
      graphql,
      getUser
    }
  };
});
```


`schemaFilePath` defaults to `schema.graphql`. Stacktape validates syntax and verifies every `Type.field` exists before deployment while still allowing AWS directives and custom scalars.

## Authentication

Every AppSync API requires an explicit `authentication` mode:

| Mode | Use for | Notes |
|---|---|---|
| `aws-iam` | Calls from AWS workloads | Add the API to `connectTo` to grant scoped `appsync:GraphQL` permission |
| `user-auth-pool` | Signed-in app users | Uses an existing Stacktape [user auth pool](/resources/security/user-auth-pool) |
| `api-key` | Public or short-lived access | Requires an RFC 3339 `expiresAt` 1–365 days ahead; never auto-extended |

API keys are marked sensitive and hidden from normal deploy output.

## Operational defaults

- **Logs**: errors only (no verbose request payloads), 30-day retention. Enable verbose logging only while debugging, since it can record headers, variables, or personal data.
- **Log class**: `infrequent-access` is supported when log forwarding is off (AWS doesn't allow subscription filters on Infrequent Access log groups).
- **Guardrails**: query depth capped at `10`, resolver executions capped at `1000`, introspection on, X-Ray off. Override any setting individually.

## Custom domains

Use `customDomain` for a branded GraphQL URL. Add the root domain under **Configuration → Domains** in the Console (or run [`stacktape domain add`](/cli/domain-add) in the CLI) so Stacktape creates the Route 53 record and attaches the issued `us-east-1` ACM certificate.

AppSync custom-domain certificates must be in `us-east-1`, even when the API deploys to another region. For DNS managed outside Route 53, set both `disableDnsRecordCreation: true` and a `us-east-1` `customCertificateArn` (see [Custom domains](/resources/networking/custom-domains#external-dns)).

Referenceable parameters: `url`, `realtimeUrl`, `apiId`, `arn`, plus `customDomainUrl` (when `customDomain` is set) and sensitive `apiKey` (when using `api-key` auth).

## API reference


### Definition: `AppSyncApiProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/appsync-apis` with definition name `AppSyncApiProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `authentication` | yes | `aws-iam \| user-auth-pool \| api-key` | - |
| `customDomain` | no | `DomainConfiguration` | - |
| `introspectionEnabled` | no | `boolean` | `true` |
| `logging` | no | `AppSyncApiLogging` | - |
| `queryDepthLimit` | no | `number` | `10` |
| `resolverCountLimit` | no | `number` | `1000` |
| `schemaFilePath` | no | `string` | `schema.graphql` |
| `xrayEnabled` | no | `boolean` | `false` |
