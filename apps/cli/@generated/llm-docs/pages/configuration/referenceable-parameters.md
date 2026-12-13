# Referenceable Parameters

The `$ResourceParam` [directive](/configuration/directives) reads deployment-time outputs (URLs, ARNs, hostnames, ports, connection strings) from resources in your stack. Use it in environment variables, stack outputs, or config properties that accept CloudFormation expressions when [`connectTo`](/configuration/connecting-resources) doesn't fit what you need.

## Syntax

Pass two arguments: the resource name (its key in `resources`) and the parameter name.


Example (TypeScript):

```typescript
import {
  defineConfig,
  LambdaFunction,
  HttpApiGateway,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    environment: {
      GATEWAY_URL: "$ResourceParam('gateway', 'url')"
    }
  });

  const gateway = new HttpApiGateway({});

  return {
    resources: { api, gateway }
  };
});
```


Use `$ResourceParam` in environment variables, script inputs, or [stack outputs](/configuration/configuration-files). Stacktape stores sensitive parameters such as database connection strings in SSM Parameter Store. [`stacktape param get`](/cli/param-get) hides them unless you pass `--show-secrets`. Keep credentials out of your own stack outputs.

Some parameters exist only when a feature is configured (for example, `customDomainUrl` appears only when you add a custom domain). Additional resources such as [Aurora DSQL](/resources/databases/dsql), [SQS queues](/resources/messaging/sqs-queue), [SNS topics](/resources/messaging/sns-topic), [Kafka clusters](/resources/messaging/kafka-cluster), [email senders](/resources/messaging/email-sender), [WebSocket API Gateways](/resources/networking/websocket-api-gateway), [AppSync APIs](/resources/networking/appsync-api), [durable workflows](/resources/compute/durable-workflow), and [edge functions](/resources/compute/edge-function) also expose parameters.

## Compute resources

Compute resources expose ARNs, URLs, domains, and log group ARNs through `$ResourceParam`.

### Lambda function


## Referenceable Parameters: `function`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `arn` | Arn of the function | `$ResourceParam("<<resource-name>>", "arn")` |
| `logGroupArn` | Arn of the log group aggregating logs from the function | `$ResourceParam("<<resource-name>>", "logGroupArn")` |


### Web service


## Referenceable Parameters: `web-service`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `domain` | Web service default domain name | `$ResourceParam("<<resource-name>>", "domain")` |
| `url` | Web service default URL | `$ResourceParam("<<resource-name>>", "url")` |
| `customDomains` | Comma-separated list of custom domain names assigned to the Web Service (only available if you use [custom domain names](/resources/networking/custom-domains/)) | `$ResourceParam("<<resource-name>>", "customDomains")` |
| `customDomainUrls` | Comma-separated list of custom domain name URLs (only available if you use [custom domain names](/resources/networking/custom-domains/)) | `$ResourceParam("<<resource-name>>", "customDomainUrls")` |
| `cdnDomain` | Default domain of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnDomain")` |
| `cdnUrl` | Default url of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnUrl")` |
| `cdnCustomDomains` | Comma-separated list of custom domain names assigned to the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomains")` |
| `cdnCustomDomainUrls` | Comma-separated list of custom domain name URLs of the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomainUrls")` |


### Private service


## Referenceable Parameters: `private-service`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `address` | service `host:port` pair accessible only to other resources of stack([web-services](/resources/compute/web-service/), [multi-container-workloads](/resources/compute/multi-container-workload/)) | `$ResourceParam("<<resource-name>>", "address")` |


### Batch job


## Referenceable Parameters: `batch-job`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `jobDefinitionArn` | Arn of the job definition resource | `$ResourceParam("<<resource-name>>", "jobDefinitionArn")` |
| `stateMachineArn` | Arn of the state machine controlling the execution flow of the batch job | `$ResourceParam("<<resource-name>>", "stateMachineArn")` |
| `logGroupArn` | Arn of the log group aggregating logs from the batch job | `$ResourceParam("<<resource-name>>", "logGroupArn")` |


### Worker service

Worker services do not currently expose referenceable parameters. Use [`connectTo`](/configuration/connecting-resources) for workload-to-resource wiring.

### Multi-container workload

Multi-container workloads do not currently expose referenceable parameters. Use [`connectTo`](/configuration/connecting-resources) for workload-to-resource wiring.

## Frontend resources

Frontend resources expose their URLs through `$ResourceParam`. Static [hosting buckets](/resources/frontend/static-hosting) also expose bucket names, ARNs, and CDN parameters.

A website's `url` is always one URL: the first of its `customDomains`, or its CDN URL when it has none. `customDomainUrls` lists every custom domain URL, comma-separated, in the order they are configured. It exists only when the website has custom domains.

### Next.js


## Referenceable Parameters: `nextjs-web`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `url` | Website URL | `$ResourceParam("<<resource-name>>", "url")` |


### Astro


## Referenceable Parameters: `astro-web`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `url` | Website URL | `$ResourceParam("<<resource-name>>", "url")` |


### Nuxt


## Referenceable Parameters: `nuxt-web`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `url` | Website URL | `$ResourceParam("<<resource-name>>", "url")` |


### SvelteKit


## Referenceable Parameters: `sveltekit-web`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `url` | Website URL | `$ResourceParam("<<resource-name>>", "url")` |


### SolidStart


## Referenceable Parameters: `solidstart-web`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `url` | Website URL | `$ResourceParam("<<resource-name>>", "url")` |


### TanStack Start


## Referenceable Parameters: `tanstack-web`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `url` | Website URL | `$ResourceParam("<<resource-name>>", "url")` |


### Remix


## Referenceable Parameters: `remix-web`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `url` | Website URL | `$ResourceParam("<<resource-name>>", "url")` |


### Hosting bucket (static sites)


## Referenceable Parameters: `hosting-bucket`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `name` | AWS (physical) name of the bucket | `$ResourceParam("<<resource-name>>", "name")` |
| `arn` | Arn of the bucket | `$ResourceParam("<<resource-name>>", "arn")` |
| `cdnDomain` | Default domain of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnDomain")` |
| `cdnUrl` | Default url of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnUrl")` |
| `cdnCustomDomains` | Comma-separated list of custom domain names assigned to the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomains")` |
| `cdnCustomDomainUrls` | Comma-separated list of custom domain name URLs of the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomainUrls")` |


## Databases

Database resources expose connection strings, hostnames, ports, and identifiers through `$ResourceParam`. Use them when you need a specific value (such as a reader connection string) under a custom environment variable name.

### Relational database

Standard [RDS engines](/resources/databases/relational-database) expose host, port, and connection strings. Aurora engines add reader endpoints (`readerHost`, `readerPort`, `readerConnectionString`, `readerJdbcConnectionString`), and read replica parameters appear when replicas are configured.


## Referenceable Parameters: `relational-database`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `connectionString` | Fully-formed connection string that can be used to access the primary instance. For aurora databases, this is connectionString to cluster endpoint, which can be used for both reads and writes. Includes **host**, **port**, **username**, **password** and **dbName**. | `$ResourceParam("<<resource-name>>", "connectionString")` |
| `jdbcConnectionString` | Fully-formed connection string in JDBC form that can be used to access the primary instance. Includes **host**, **port**, **username**, **password** and **dbName**. | `$ResourceParam("<<resource-name>>", "jdbcConnectionString")` |
| `host` | Hostname (address) of the primary instance that can be used for both reads and writes. For aurora databases, this is hostname of a cluster endpoint, which can be used for both reads and writes. | `$ResourceParam("<<resource-name>>", "host")` |
| `port` | Port of the database. | `$ResourceParam("<<resource-name>>", "port")` |
| `dbName` | Name of the automatically created database (can be configured using the `dbName` property). | `$ResourceParam("<<resource-name>>", "dbName")` |
| `readerHost` | Hostname (address) used for reads only. (only available for `aurora-postgresql` and `aurora-mysql` engines). If you have multiple instances, it is advised to use readerHost for reads to offload the primary (read/write) host. ReaderHost automatically balances requests between available instances. Connections are auto-balanced among available reader hosts. | `$ResourceParam("<<resource-name>>", "readerHost")` |
| `readerConnectionString` | Same as **connectionString** but targets readerHosts (only available for `aurora-postgresql` and `aurora-mysql` engines). Connections are auto-balanced among available reader hosts. | `$ResourceParam("<<resource-name>>", "readerConnectionString")` |
| `readerJdbcConnectionString` | Same as **readerConnectionString** but in JDBC format (only available for `aurora-postgresql` and `aurora-mysql` engines). | `$ResourceParam("<<resource-name>>", "readerJdbcConnectionString")` |
| `readReplicaHosts` | Comma-separated list of read replica hostnames (only available if read replicas are configured). Read replicas can only be used for read operations. | `$ResourceParam("<<resource-name>>", "readReplicaHosts")` |
| `readReplicaConnectionStrings` | Comma-separated list of connection strings (URLs) used to connect to read replicas (only available when read replicas are configured). Read replicas can only be used for read operations. | `$ResourceParam("<<resource-name>>", "readReplicaConnectionStrings")` |
| `readReplicaJdbcConnectionStrings` | Same as **readReplicaConnectionStrings** but in JDBC format (only available when read replicas are configured). | `$ResourceParam("<<resource-name>>", "readReplicaJdbcConnectionStrings")` |


### DynamoDB table


## Referenceable Parameters: `dynamo-db-table`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `name` | AWS (physical) name of the table | `$ResourceParam("<<resource-name>>", "name")` |
| `arn` | Arn of the table | `$ResourceParam("<<resource-name>>", "arn")` |
| `streamArn` | Arn of [DynamoDb stream](/resources/databases/dynamodb/#streams) (available only if `streamType` is configured) | `$ResourceParam("<<resource-name>>", "streamArn")` |


### Redis


## Referenceable Parameters: `redis`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `host` | In case of NON-sharded cluster(default), this is a hostname of the primary instance that can be used for both reads and writes. In case of sharded cluster, this is cluster's configuration endpoint that can be used for all operations. | `$ResourceParam("<<resource-name>>", "host")` |
| `readerHost` | Hostname (address) that can be used for reads only. (only available for NON-sharded clusters). If you use multiple replicas, it is advised to use readerHost for read operations to offload the primary host. ReaderHost automatically balances requests between available read replicas. | `$ResourceParam("<<resource-name>>", "readerHost")` |
| `port` | Port of the cluster. | `$ResourceParam("<<resource-name>>", "port")` |
| `sharding` | Indicates whether cluster is sharded. Available values: `enabled` or `disabled`. | `$ResourceParam("<<resource-name>>", "sharding")` |


### MongoDB Atlas cluster


## Referenceable Parameters: `mongo-db-atlas-cluster`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `connectionString` | Connection string (URL) that allows connecting to the cluster. | `$ResourceParam("<<resource-name>>", "connectionString")` |


### Upstash Redis


## Referenceable Parameters: `upstash-redis`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `host` | Hostname (address) of the Upstash Redis database. | `$ResourceParam("<<resource-name>>", "host")` |
| `port` | Port of the Upstash Redis database. | `$ResourceParam("<<resource-name>>", "port")` |
| `password` | Autogenerated password that can be used to authenticate towards the database. | `$ResourceParam("<<resource-name>>", "password")` |
| `restToken` | Rest token which can be used when reading/writing from/to the database using the REST API | `$ResourceParam("<<resource-name>>", "restToken")` |
| `readOnlyRestToken` | Rest token which can be used only for reading from the database using the REST API | `$ResourceParam("<<resource-name>>", "readOnlyRestToken")` |
| `restUrl` | Rest URL which can be used when communicating with the database using the REST API | `$ResourceParam("<<resource-name>>", "restUrl")` |
| `redisUrl` | Standard redis url (including password) which can be used for connecting using cli. | `$ResourceParam("<<resource-name>>", "redisUrl")` |


### OpenSearch domain


## Referenceable Parameters: `open-search-domain`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `domainEndpoint` | Endpoint used for communicating with your opensearch-domain | `$ResourceParam("<<resource-name>>", "domainEndpoint")` |
| `arn` | Arn of the domain | `$ResourceParam("<<resource-name>>", "arn")` |


## Storage

Buckets expose their name and ARN, plus CDN parameters when a CDN is attached.

### Bucket


## Referenceable Parameters: `bucket`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `name` | AWS (physical) name of the bucket | `$ResourceParam("<<resource-name>>", "name")` |
| `arn` | Arn of the bucket | `$ResourceParam("<<resource-name>>", "arn")` |
| `cdnDomain` | Default domain of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnDomain")` |
| `cdnUrl` | Default url of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnUrl")` |
| `cdnCustomDomains` | Comma-separated list of custom domain names assigned to the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomains")` |
| `cdnCustomDomainUrls` | Comma-separated list of custom domain name URLs of the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomainUrls")` |


## Networking

[HTTP API Gateways](/resources/networking/http-api-gateway) and [Application Load Balancers](/resources/networking/application-load-balancer) expose default domains, custom domain lists, and CDN parameters. [Network Load Balancers](/resources/networking/network-load-balancer) expose domain and custom domain parameters and do not support CDN attachment.

### HTTP API Gateway


## Referenceable Parameters: `http-api-gateway`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `domain` | Default domain name | `$ResourceParam("<<resource-name>>", "domain")` |
| `url` | Default URL | `$ResourceParam("<<resource-name>>", "url")` |
| `customDomains` | Comma-separated list of custom domain names assigned to the HTTP Api Gateway (only available if you use [custom domain names](/resources/networking/custom-domains/)) | `$ResourceParam("<<resource-name>>", "customDomains")` |
| `customDomainUrls` | Comma-separated list of custom domain name URLs (only available if you use [custom domain names](/resources/networking/custom-domains/)) | `$ResourceParam("<<resource-name>>", "customDomainUrls")` |
| `customDomainUrl` | URL of the first custom domain name connected to this resource (only available if you use [custom domain names](/resources/networking/custom-domains/)) | `$ResourceParam("<<resource-name>>", "customDomainUrl")` |
| `cdnDomain` | Default domain of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnDomain")` |
| `cdnUrl` | Default url of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnUrl")` |
| `cdnCustomDomains` | Comma-separated list of custom domain names assigned to the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomains")` |
| `cdnCustomDomainUrls` | Comma-separated list of custom domain name URLs of the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomainUrls")` |


### Application Load Balancer


## Referenceable Parameters: `application-load-balancer`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `domain` | default domain name of load balancer | `$ResourceParam("<<resource-name>>", "domain")` |
| `customDomains` | Comma-separated list of custom domain names assigned to the Load balancer (only available if you use [custom domain names](/resources/networking/custom-domains/)) | `$ResourceParam("<<resource-name>>", "customDomains")` |
| `cdnDomain` | Default domain of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnDomain")` |
| `cdnUrl` | Default url of the [CDN distribution](/resources/networking/cdn/) (only available if you DO NOT configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnUrl")` |
| `cdnCustomDomains` | Comma-separated list of custom domain names assigned to the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomains")` |
| `cdnCustomDomainUrls` | Comma-separated list of custom domain name URLs of the [CDN](/resources/networking/cdn/) (only available if you configure custom domain names for the CDN). | `$ResourceParam("<<resource-name>>", "cdnCustomDomainUrls")` |


### Network Load Balancer


## Referenceable Parameters: `network-load-balancer`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `domain` | default domain name of load balancer | `$ResourceParam("<<resource-name>>", "domain")` |
| `customDomains` | Comma-separated list of custom domain names assigned to the Load balancer (only available if you use [custom domain names](/resources/networking/custom-domains/)) | `$ResourceParam("<<resource-name>>", "customDomains")` |


## Messaging and orchestration

Event buses expose their ARN and, when configured, their archive ARN. State machines and Kinesis streams expose both a name and an ARN.

### Event bus


## Referenceable Parameters: `event-bus`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `arn` | Arn of the event bus | `$ResourceParam("<<resource-name>>", "arn")` |
| `archiveArn` | Arn of the event bus archive (available only if the archivation is enabled) | `$ResourceParam("<<resource-name>>", "archiveArn")` |


### State machine


## Referenceable Parameters: `state-machine`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `arn` | Arn of the state machine. | `$ResourceParam("<<resource-name>>", "arn")` |
| `name` | AWS (physical) name of the state machine. | `$ResourceParam("<<resource-name>>", "name")` |


### Kinesis stream


## Referenceable Parameters: `kinesis-stream`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `arn` | Arn of the Kinesis stream. | `$ResourceParam("<<resource-name>>", "arn")` |
| `name` | AWS (physical) name of the Kinesis stream. | `$ResourceParam("<<resource-name>>", "name")` |


## Security

Security resources expose pool IDs, client IDs, and firewall ARNs through `$ResourceParam`.

### User auth pool


## Referenceable Parameters: `user-auth-pool`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `id` | Id of the userpool | `$ResourceParam("<<resource-name>>", "id")` |
| `clientId` | Id of the userpool | `$ResourceParam("<<resource-name>>", "clientId")` |
| `domain` | Domain of the userpool | `$ResourceParam("<<resource-name>>", "domain")` |


### Web application firewall


## Referenceable Parameters: `web-app-firewall`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `arn` | Arn of the `web-app-firewall`. | `$ResourceParam("<<resource-name>>", "arn")` |
| `scope` | Scope of the `web-app-firewall` (`regional` or `cdn`). | `$ResourceParam("<<resource-name>>", "scope")` |


## Platform resources

### EFS filesystem

An [EFS filesystem](/resources/storage/efs-filesystem) exposes both `id` and `arn`. `connectTo` injects both values but does not mount the filesystem; configure an explicit EFS volume mount when the workload needs filesystem access.

### Convex

[Convex](/resources/compute/convex) exposes backend URLs, dashboard URL, and sensitive credentials through `$ResourceParam`. `adminKey` and `instanceSecret` are never auto-injected by `connectTo`; reference them explicitly with `$ResourceParam` when needed.


## Referenceable Parameters: `convex`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `url` | Cloud origin (CONVEX_CLOUD_ORIGIN) used by frontend clients. | `$ResourceParam("<<resource-name>>", "url")` |
| `siteUrl` | HTTP-actions origin (CONVEX_SITE_ORIGIN) where httpAction() routes live. | `$ResourceParam("<<resource-name>>", "siteUrl")` |
| `dashboardUrl` | Admin dashboard URL. Only available when the dashboard is enabled. | `$ResourceParam("<<resource-name>>", "dashboardUrl")` |
| `adminKey` | Sensitive root credentials for the deployment, resolved from AWS Secrets Manager. Reference explicitly with $ResourceParam; never auto-injected by connectTo. | `$ResourceParam("<<resource-name>>", "adminKey")` |
| `instanceSecret` | Sensitive boot secret stored in AWS Secrets Manager. Almost never needed by user code. | `$ResourceParam("<<resource-name>>", "instanceSecret")` |


### AgentCore

[AgentCore](/resources/ai/agentcore-runtime) resources expose these parameters through `$ResourceParam`:

- **AgentCore Runtime**: `id`, `arn`, `endpointName`, `endpointArn` ([docs](/resources/ai/agentcore-runtime))
- **AgentCore Memory**: `id`, `arn` ([docs](/resources/ai/agentcore-memory))
- **AgentCore Gateway**: `id`, `arn`, `url` ([docs](/resources/ai/agentcore-gateway))
- **AgentCore Browser**: `id`, `arn` ([docs](/resources/ai/agentcore-browser))
- **AgentCore Code Interpreter**: `id`, `arn` ([docs](/resources/ai/agentcore-code-interpreter))

## Using parameters in practice

### Environment variables

Use `$ResourceParam` in `environment` when you want your own variable name instead of the `STP_*` prefix injected by `connectTo`, or when you need a parameter that `connectTo` doesn't inject.

Here, `connectTo` grants `processor` IAM permissions on `uploads`, while `$ResourceParam` maps the bucket ARN to `UPLOAD_BUCKET_ARN`:


Example (TypeScript):

```typescript
import { defineConfig, LambdaFunction, Bucket, JsBundleLambdaPackaging } from 'stacktape';
export default defineConfig(() => {
  const uploads = new Bucket({});

  const processor = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/process.ts'
    }),
    environment: {
      UPLOAD_BUCKET_ARN: "$ResourceParam('uploads', 'arn')"
    },
    connectTo: [uploads]
  });

  return {
    resources: { uploads, processor }
  };
});
```


### Stack outputs

Use `$ResourceParam` in `stackConfig.outputs` to expose deployment values in the terminal, in the stack info file, or to other stacks.


Example (TypeScript):

```typescript
import { defineConfig, HttpApiGateway } from 'stacktape';
export default defineConfig(() => {
  const gateway = new HttpApiGateway({});

  return {
    resources: { gateway },
    stackConfig: {
      outputs: [
        {
          name: 'apiUrl',
          value: "$ResourceParam('gateway', 'url')"
        }
      ]
    }
  };
});
```


Set `export: true` on a stack output to make it readable from other stacks with `$CfStackOutput()` or `$StackOutput()`.

### Difference from connectTo

[`connectTo`](/configuration/connecting-resources) can grant IAM permissions, open security group rules for VPC-backed resources such as databases and Redis, and inject `STP_<RESOURCE_NAME>_<PARAM>` environment variables automatically.

`$ResourceParam` reads a single value with no side effects: no IAM permissions are granted and no security groups change. Use `$ResourceParam` when you need a custom environment variable name, a value outside `environment` (such as in stack outputs or another resource's properties), or a parameter that `connectTo` doesn't inject. Start with `connectTo` for normal workload wiring, and add `$ResourceParam` for specific values.

## FAQ

### How is $ResourceParam different from connectTo?

`connectTo` wires IAM permissions, VPC security groups, and `STP_*` environment variables for supported targets. `$ResourceParam` only resolves a single value without changing permissions or networking.

### Can I reference resources from other stacks?

No, `$ResourceParam` only targets resources in the same stack. To share values across stacks, export them in `stackConfig.outputs` with `export: true` and read them from the other stack using `$CfStackOutput()` (CloudFormation `ImportValue`) or `$StackOutput()` (CLI-time lookup).

### What happens if I reference a parameter that doesn't exist?

Validation fails with an error listing the resource's accepted parameter names.

### Are CDN parameters always available?

CDN parameters (`cdnUrl`, `cdnDomain`, `cdnCanonicalDomain`, `cdnCanonicalUrl`, `cdnCustomDomains`, `cdnCustomDomainUrls`) are available on resources with a CDN, such as [buckets](/resources/storage/s3-bucket), [hosting buckets](/resources/frontend/static-hosting), [Lambda functions](/resources/compute/lambda-function), [web services](/resources/compute/web-service), [Application Load Balancers](/resources/networking/application-load-balancer), and [HTTP API Gateways](/resources/networking/http-api-gateway). `cdnUrl` is exposed only when the CDN has no custom domains; `cdnCustomDomains` and `cdnCustomDomainUrls` exist only when custom domains are configured.

### How do relational database parameters differ between engine types?

PostgreSQL, MySQL, and MariaDB expose `host`, `port`, `dbName`, `connectionString`, and `jdbcConnectionString`. SQL Server omits `dbName`. Aurora engines add reader endpoint parameters (`readerHost`, `readerPort`, `readerConnectionString`, `readerJdbcConnectionString`) and `hosts`. Read replica parameters (`readReplicaHosts`, `readReplicaConnectionStrings`, `readReplicaJdbcConnectionStrings`, and one port per replica, starting at `readReplica0Port` and going up to `readReplica14Port`) appear only when read replicas are configured.

### Can I use $ResourceParam in hooks and scripts?

Yes. [Script](/configuration/hooks-and-scripts) `environment` blocks and deployment-script `parameters` accept `$ResourceParam()`, which resolves at deploy time (or from the deployed stack when running a local script). A service's [`releaseCommand`](/deployment-and-lifecycle/release-commands) inherits the service's own environment variables.
