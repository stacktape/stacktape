# OpenSearch

An `OpenSearchDomain` provisions an AWS OpenSearch Service domain for full-text search, log analytics, and real-time dashboards. AWS charges for provisioned nodes and storage even when the domain is idle.

## When to use

Use OpenSearch when your application needs full-text search with relevance scoring, facets, fuzzy matching, geospatial queries, centralized log analytics, or real-time dashboards over time-series data.

OpenSearch supports the Elasticsearch query DSL, though compatibility depends on client version and AWS Signature V4 signing support.

## When NOT to use

Use a transactional database for your primary records. For occasional text search, try PostgreSQL’s `tsvector` before paying for a separate search cluster. A DynamoDB secondary index works for key lookups.

| Need | Better fit |
|------|-----------|
| Key-value lookups | [DynamoDB](/resources/databases/dynamodb) |
| Relational queries with joins | [Relational database](/resources/databases/relational-database) |
| Caching / sessions | [Redis](/resources/databases/redis) |
| Occasional simple text search | PostgreSQL full-text search |

## Basic example

A minimal OpenSearch domain with explicit cluster sizing and storage. This creates a single-node cluster suitable for development or low-traffic search.


Example (TypeScript):

```typescript
import { defineConfig, OpenSearchDomain } from 'stacktape';
export default defineConfig(() => {
  const search = new OpenSearchDomain({
    clusterConfig: {
      instanceType: 't3.medium.search',
      instanceCount: 1
    },
    storage: {
      size: 20
    }
  });

  return {
    resources: { search }
  };
});
```


Set `clusterConfig.instanceType` and `clusterConfig.instanceCount` explicitly to choose the size and number of nodes. With no `clusterConfig`, Stacktape leaves those choices to AWS. For EBS-backed instances, each data node gets `10` GiB if you omit `storage`.

## Engine version

Stacktape uses `version` (default `2.17`) to check instance storage support. The current CLI omits `EngineVersion` from the generated domain, so setting `version` alone does not pin the engine.

To pin the engine before the first deployment, set `EngineVersion` through [overrides](#overrides) and check the domain with [`stacktape synth`](/cli/synth). [Changing it later can replace the domain](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-opensearchservice-domain.html#cfn-opensearchservice-domain-engineversion). The `version` field accepts `2.17`, `2.15`, `2.13`, `2.11`, `2.9`, `2.7`, `2.5`, `2.3`, `1.3`, `1.2`, `1.1`, and `1.0`.


Example (TypeScript):

```typescript
import { defineConfig, OpenSearchDomain } from 'stacktape';
export default defineConfig(() => {
  const search = new OpenSearchDomain({
    version: '2.17',
    clusterConfig: {
      instanceType: 't3.medium.search',
      instanceCount: 1
    },
    storage: {
      size: 20
    }
  });

  return {
    resources: { search }
  };
});
```


## Cluster configuration

`clusterConfig` sets the node types and counts for data nodes, dedicated master nodes, and UltraWarm nodes.

### Data nodes

Data nodes store indices and serve search and indexing requests. Start with a single `t3.small.search` or `t3.medium.search` node for development, and use memory-optimized instances like `r6g.large.search` for production.

### Dedicated master nodes

Dedicated master nodes manage cluster state, including shard allocation and index creation. [AWS recommends three](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/managedomains-dedicatedmasternodes.html) for production so two can still form a quorum if one fails. Size them for the number of nodes and shards.

### Warm storage

UltraWarm nodes (`warmCount` and `warmType`) provide cheaper storage for infrequently queried logs or historical time-series data at higher query latency.

### Production example

This example uses 3 data nodes and 3 dedicated master nodes across 3 Availability Zones. Multi-AZ with Standby qualifies for the [99.99% OpenSearch SLA](https://aws.amazon.com/opensearch-service/sla/).


Example (TypeScript):

```typescript
import { defineConfig, OpenSearchDomain } from 'stacktape';
export default defineConfig(() => {
  const search = new OpenSearchDomain({
    version: '2.17',
    clusterConfig: {
      instanceType: 'r6g.large.search',
      instanceCount: 3,
      dedicatedMasterType: 'm6g.large.search',
      dedicatedMasterCount: 3,
      standbyEnabled: true
    },
    storage: {
      size: 100,
      iops: 5000,
      throughput: 250
    }
  });

  return {
    resources: { search }
  };
});
```


In this example, `r6g.large.search` handles data nodes, `m6g.large.search` handles 3 dedicated masters for quorum, and `standbyEnabled: true` enables Multi-AZ with standby. `iops: 5000` and `throughput: 250` raise GP3 performance above AWS's GP3 defaults (3,000 IOPS and 125 MiB/s).

### Multi-AZ and standby

For `instanceCount` of 2 or more, Stacktape enables zone awareness unless you set `multiAzDisabled: true`. It selects 2 Availability Zones for 2 data nodes and 3 zones for 3 or more. Configure replicas on each index so OpenSearch can spread copies across zones.

Set `standbyEnabled: true` for [Multi-AZ with Standby](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/managedomains-multiaz.html). One of three zones is on standby for failover. Use OpenSearch `1.3` or later, three dedicated master nodes, and a multiple of three data nodes. Check the instance, storage, and index replica requirements before deploying.

## Storage

For EBS-backed data nodes, Stacktape selects `gp3` when supported and `gp2` otherwise. If AWS reports that the selected instances lack EBS support, Stacktape rejects `storage`. If they lack GP3 support, it rejects `iops` and `throughput`. When instance limits are unavailable, Stacktape assumes GP3 support.

| Property | Description |
|----------|-------------|
| `size` | Required when you set `storage`. Volume size per data node in GiB. [Limits vary by instance type](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/limits.html). |
| `iops` | Provisioned IOPS per data node (GP3 only). |
| `throughput` | Throughput per data node in MiB/s (GP3 only). |

AWS charges for performance above the [GP3 baseline](https://aws.amazon.com/blogs/big-data/lower-your-amazon-opensearch-service-storage-cost-with-gp3-amazon-ebs-volumes/), which depends on volume size.


Example (TypeScript):

```typescript
import { defineConfig, OpenSearchDomain } from 'stacktape';
export default defineConfig(() => {
  const search = new OpenSearchDomain({
    clusterConfig: {
      instanceType: 'r6g.large.search',
      instanceCount: 2
    },
    storage: {
      size: 200,
      iops: 6000,
      throughput: 400
    }
  });

  return {
    resources: { search }
  };
});
```


## Networking

Set `accessibility.accessibilityMode` to choose which clients can reach the domain.


> **Warning:** Switching between `internet` and `vpc`/`scoping-workloads-in-vpc` requires creating a new domain. Snapshot your data before changing this setting.


| Mode | Network access | When to use |
|------|---------------|-------------|
| `internet` (default) | Public endpoint, IAM required | Development, external access needed |
| `vpc` | VPC-only, accessible from any resource in the VPC | Production, no external access |
| `scoping-workloads-in-vpc` | VPC-only, requires explicit `connectTo` from each consuming workload | Production, strict network isolation |

All modes require IAM-signed requests (AWS Signature V4). `vpc` allows port 443 from anywhere in your VPC (containers, batch jobs, and Lambda functions with `joinDefaultVpc: true`); `scoping-workloads-in-vpc` restricts port 443 to workloads that list this domain in `connectTo`.


Example (TypeScript):

```typescript
import {
  defineConfig,
  OpenSearchDomain,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const search = new OpenSearchDomain({
    clusterConfig: {
      instanceType: 'r6g.large.search',
      instanceCount: 2
    },
    storage: {
      size: 50
    },
    accessibility: {
      accessibilityMode: 'scoping-workloads-in-vpc'
    }
  });

  const api = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/handler.ts'
    }),
    joinDefaultVpc: true,
    connectTo: [search]
  });

  return {
    resources: { search, api }
  };
});
```


> **Info:** When using `vpc` or `scoping-workloads-in-vpc` mode, Lambda functions must have `joinDefaultVpc: true` to reach the domain.


## Connecting to other resources

Add an OpenSearch domain to a workload's `connectTo` list to grant `es:ESHttp*` IAM permissions on the domain (`${arn}/*`), open port `443` in `scoping-workloads-in-vpc` mode, and inject `STP_[RESOURCE_NAME]_DOMAIN_ENDPOINT` and `STP_[RESOURCE_NAME]_ARN` as environment variables. Use `$ResourceParam('search', 'domainEndpoint')` if your app expects a custom variable name such as `OPENSEARCH_ENDPOINT`:


Example (TypeScript):

```typescript
import {
  defineConfig,
  OpenSearchDomain,
  LambdaFunction,
  JsBundleLambdaPackaging
} from 'stacktape';
export default defineConfig(() => {
  const search = new OpenSearchDomain({
    clusterConfig: {
      instanceType: 't3.medium.search',
      instanceCount: 1
    },
    storage: {
      size: 20
    }
  });

  const indexer = new LambdaFunction({
    packaging: new JsBundleLambdaPackaging({
      entryfilePath: './src/indexer.ts'
    }),
    connectTo: [search],
    environment: {
      OPENSEARCH_ENDPOINT: "$ResourceParam('search', 'domainEndpoint')"
    }
  });

  return {
    resources: { search, indexer }
  };
});
```


Referenceable parameters are `domainEndpoint` (the HTTPS hostname) and `arn` (the domain ARN). Sign HTTP requests with AWS Signature V4 from your client library. See [connecting resources](/configuration/connecting-resources) for details.

## Logging

Stacktape creates all three CloudWatch log groups by default. Set `disabled: true` on a log type to skip its group. The current CLI configures the domain to publish only one enabled type. Error logs take precedence over search slow logs, which take precedence over index slow logs.

| Log type | What it captures | Default retention |
|----------|-----------------|-------------------|
| Error logs | Script compilation errors, invalid queries, indexing issues, snapshot failures | 30 days |
| Search slow logs | Queries exceeding thresholds configured in OpenSearch index settings | 5 days |
| Index slow logs | Indexing operations exceeding thresholds configured in OpenSearch index settings | 5 days |

To publish search slow logs, disable error logs. For index slow logs, disable both other types. In the example below, Stacktape creates the error and search slow log groups, but only publishes error logs. Set `retentionDays` to a supported CloudWatch retention period, such as `5`, `30`, or `90` days.


Example (TypeScript):

```typescript
import { defineConfig, OpenSearchDomain } from 'stacktape';
export default defineConfig(() => {
  const search = new OpenSearchDomain({
    clusterConfig: {
      instanceType: 't3.medium.search',
      instanceCount: 1
    },
    storage: {
      size: 20
    },
    logging: {
      errorLogs: {
        retentionDays: 90
      },
      searchSlowLogs: {
        retentionDays: 30
      },
      indexSlowLogs: {
        disabled: true
      }
    }
  });

  return {
    resources: { search }
  };
});
```


> **Info:** Slow logs also require setting slow-log thresholds inside OpenSearch index settings (for example, `index.search.slowlog.threshold.query.warn: 2s`).


To query an OpenSearch domain from the CLI, see [`stacktape query opensearch`](/cli/query-opensearch).

## OpenSearch Dashboards with Cognito

`userPool` names a [`user-auth-pool`](/resources/security/user-auth-pool) in your stack. The current CLI omits the identity pool ID and supplies a policy ARN where [CloudFormation expects a role ARN](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-opensearchservice-domain-cognitooptions.html). The example shows the reference syntax. Deploying it as written won’t enable Cognito login.


Example (TypeScript):

```typescript
import { defineConfig, OpenSearchDomain, UserAuthPool } from 'stacktape';
export default defineConfig(() => {
  const authPool = new UserAuthPool({});

  const search = new OpenSearchDomain({
    clusterConfig: {
      instanceType: 't3.medium.search',
      instanceCount: 1
    },
    storage: {
      size: 20
    },
    userPool: 'authPool'
  });

  return {
    resources: { authPool, search }
  };
});
```


If only application code calls the domain, omit `userPool`. For Dashboards login, supply the correct `CognitoOptions.IdentityPoolId` and `CognitoOptions.RoleArn` using [overrides](#overrides) and manage users in the [user auth pool](/resources/security/user-auth-pool).

## Overrides

If you need to configure AWS OpenSearch properties that Stacktape doesn't expose directly, use [overrides](/configuration/overrides-and-escape-hatches) to modify the underlying CloudFormation resources.

## Referenceable parameters


## Referenceable Parameters: `open-search-domain`
These values can be referenced with `$ResourceParam("<<resource-name>>", "<<parameter-name>>")`.

| Parameter | Description | Usage |
| --- | --- | --- |
| `domainEndpoint` | Endpoint used for communicating with your opensearch-domain | `$ResourceParam("<<resource-name>>", "domainEndpoint")` |
| `arn` | Arn of the domain | `$ResourceParam("<<resource-name>>", "arn")` |


## API Reference


### Definition: `OpenSearchDomainProps`

The complete property-level reference is included in `llms-api-reference.txt` and indexed under route `/config-reference/open-search-domain` with definition name `OpenSearchDomainProps`.

| Property | Required | Type | Default |
| --- | --- | --- | --- |
| `accessibility` | no | `OpenSearchAccessibility` | - |
| `clusterConfig` | no | `OpenSearchClusterConfig` | - |
| `logging` | no | `OpenSearchLogConfiguration` | - |
| `storage` | no | `OpenSearchStorage` | - |
| `userPool` | no | `string` | - |
| `version` | no | `string: "1.0" \| "1.1" \| "1.2" \| "1.3" \| "2.11" \| "2.13" \| "2.15" \| "2.17" \| "2.3" \| "2.5" \| "2.7" \| "2.9"` | `2.17` |


## FAQ

### When should I use OpenSearch instead of a relational database for search?

Use OpenSearch when you need full-text search with relevance scoring, faceted navigation, autocomplete, fuzzy matching, or aggregations across large datasets. Relational databases like PostgreSQL have basic full-text search via `tsvector`, but OpenSearch handles complex text analysis, multi-language support, and high-throughput search queries more effectively. If your search needs are simple (exact match or basic LIKE queries), a [relational database](/resources/databases/relational-database) is simpler and cheaper.

### How is OpenSearch priced on AWS?

AWS charges for instance hours, provisioned EBS storage, and data transfer. Check [OpenSearch Service pricing](https://aws.amazon.com/opensearch-service/pricing/) for your region. UltraWarm nodes offer lower-cost storage for infrequently queried data.

### Can I scale my cluster after creation?

Yes. You can change instance types, add or remove data or dedicated master nodes, and resize EBS volumes by updating your config and redeploying. Switching between `internet` and VPC accessibility modes cannot be done in place and requires a new domain.

### What is the difference between OpenSearch and Elasticsearch?

OpenSearch supports the Elasticsearch query DSL and OpenSearch Dashboards. Compatibility depends on the client library version and AWS Signature V4 signing support; point your client at `domainEndpoint` and sign requests with SigV4.

### Do I need dedicated master nodes?

Skip dedicated master nodes on single-node dev clusters. For production, three dedicated master nodes let the cluster keep a quorum if one fails.

### How do I access OpenSearch from a Lambda function?

Add the domain to the function's `connectTo` list so Stacktape grants `es:ESHttp*` permissions and injects `STP_[RESOURCE_NAME]_DOMAIN_ENDPOINT` and `STP_[RESOURCE_NAME]_ARN` (or bind a custom variable name with `$ResourceParam`). If the domain uses VPC accessibility, also set `joinDefaultVpc: true` on the Lambda. Sign requests with AWS Signature V4.

### Should I use internet or VPC accessibility mode?

Use `vpc` or `scoping-workloads-in-vpc` for production (`scoping-workloads-in-vpc` restricts port `443` to workloads with explicit `connectTo`). Use `internet` only for development or when external services must call the endpoint directly. Pick the right mode before first deploy because switching between internet and VPC requires a new domain.
