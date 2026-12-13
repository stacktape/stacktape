# AppSync API

An AppSync API is a managed, pay-per-request GraphQL endpoint. You provide a GraphQL schema and attach Lambda functions directly to fields. Stacktape creates the AppSync API, data sources, narrowly scoped invocation roles, resolvers, logs, and deployment dependencies.

There is no resolver language or pipeline concept to learn in the initial version. Each configured field has one Lambda owner. The Lambda receives the standard AppSync resolver event, including `arguments`, `identity`, `source`, and field information.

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

Then configure the API and field handler:

```yaml
resources:
  graphql:
    type: appsync-api
    properties:
      authentication:
        type: aws-iam

  getUser:
    type: function
    properties:
      packaging:
        type: js-bundle
        properties:
          entryfilePath: ./src/get-user.ts
      events:
        - type: appsync-api
          properties:
            appsyncApiName: graphql
            field: Query.user
```

`schemaFilePath` defaults to `schema.graphql`. Stacktape parses the file before deployment and verifies that every configured `Type.field` exists. AWS-specific directives and custom scalars remain available because Stacktape checks syntax and resolver ownership without imposing a separate GraphQL schema policy.

## Authentication

Authentication is always explicit:

- `aws-iam` is the safest default for calls from AWS workloads. Add the API to another resource's `connectTo` list to receive `appsync:GraphQL` permission scoped to this API's fields.
- `user-auth-pool` uses an existing Stacktape user auth pool for application users.
- `api-key` is suitable for deliberately public or short-lived access. It requires a fixed RFC 3339 `expiresAt` timestamp between 1 and 365 days in the future. Stacktape never silently extends it.

API keys are treated as sensitive outputs and are not printed during normal deployment output.

## Operational defaults

By default, AppSync records errors without verbose request content, retains logs for 30 days, limits query depth to 10 and resolver executions to 1000, allows introspection, and leaves X-Ray disabled. These settings can be changed individually. Verbose logging can contain headers, variables, or personal data, so enable it only for deliberate debugging.

CloudWatch Logs Infrequent Access is supported when logs are not forwarded. Log forwarding requires the standard log class because AWS does not support subscription filters on Infrequent Access log groups.

## Custom domains

Use `customDomain` when clients need a stable branded GraphQL endpoint. AppSync custom-domain certificates must be in `us-east-1`, even when the API runs in another region. By default, Stacktape creates the Route 53 DNS record and uses the `us-east-1` ACM certificate requested with [`stacktape domain add`](/cli/domain-add). For DNS managed outside Route 53, set both `disableDnsRecordCreation: true` and a `us-east-1` `customCertificateArn` (see [Custom domains](/resources/networking/custom-domains#external-dns)).

The resource exposes `url`, `realtimeUrl`, `apiId`, and `arn` (plus `customDomainUrl` when `customDomain` is set, and the sensitive `apiKey` value when using `api-key` authentication).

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
