# OpenSearch

An `OpenSearchDomain` deploys an AWS OpenSearch Service domain for full-text search, log analytics, and real-time dashboards. AWS bills continuously for provisioned nodes and EBS storage even when idle.

## When to use

Use OpenSearch for full-text search with relevance scoring, facets, fuzzy matching, geospatial queries, log analytics, or real-time dashboards over time-series data. It supports the Elasticsearch query DSL (check your client library version and AWS Signature V4 signing support).

## When NOT to use

Do not use OpenSearch as your primary transactional store, and try PostgreSQL's `tsvector` for occasional text search before paying for a dedicated search cluster.

| Need | Better fit |
|---|---|
| Key-value lookups | [DynamoDB](/resources/databases/dynamodb) |
| Relational queries with joins | [Relational database](/resources/databases/relational-database) |
| Caching or sessions | [Redis](/resources/databases/redis) |
| Simple or occasional text search | PostgreSQL full-text search |

## Basic example

A single-node cluster suitable for development or low-traffic search:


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
    resources: {
      search
    }
  };
});
```


If you omit `clusterConfig`, AWS chooses defaults. If you omit `storage` on EBS-backed instances, each data node gets `10` GiB.

## Engine version

`version` (default `2.17`; accepts `2.17`, `2.15`, `2.13`, `2.11`, `2.9`, `2.7`, `2.5`, `2.3`, `1.3`, `1.2`, `1.1`, `1.0`) is currently used only to validate instance storage support. The CLI does not emit `EngineVersion` on the generated domain.

To pin an engine version before the first deploy, set `EngineVersion` via [overrides](#overrides) and verify with [`stacktape synth`](/cli/synth). [Changing it later can replace the domain](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-opensearchservice-domain.html#cfn-opensearchservice-domain-engineversion).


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
    resources: {
      search
    }
  };
});
```


## Cluster configuration

`clusterConfig` sizes three node roles:

- **Data nodes (`instanceType`, `instanceCount`):** store indices and serve queries. Start with `t3.small.search` or `t3.medium.search` in dev; use memory-optimized nodes like `r6g.large.search` in production.
- **Dedicated master nodes (`dedicatedMasterType`, `dedicatedMasterCount`):** manage cluster state and shard allocation. [AWS recommends 3](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/managedomains-dedicatedmasternodes.html) in production for quorum.
- **UltraWarm nodes (`warmType`, `warmCount`):** lower-cost, higher-latency storage for historical logs or infrequently queried indices.

### Production example

Three data nodes and three dedicated masters across 3 AZs with Standby (qualifies for the [99.99% OpenSearch SLA](https://aws.amazon.com/opensearch-service/sla/)), plus GP3 storage above AWS's default 3,000 IOPS / 125 MiB/s baseline:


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
    resources: {
      search
    }
  };
});
```


### Multi-AZ and standby

With `instanceCount >= 2`, Stacktape enables zone awareness across 2 AZs (for 2 nodes) or 3 AZs (for 3+ nodes) unless `multiAzDisabled: true` is set. Configure index replicas so OpenSearch spreads copies across zones.

`standbyEnabled: true` enables [Multi-AZ with Standby](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/managedomains-multiaz.html) (one of 3 zones stays on standby). It requires OpenSearch `1.3+`, 3 dedicated masters, and a multiple of 3 data nodes.

The standby zone gets every write but answers no searches, so when an active zone fails it already has the data:


> Picture: The production example in three availability zones, each with one data node and one dedicated master. The web service api uses one domain endpoint. The data nodes in zones B and C answer its searches. The data node in zone A is the standby: it gets a copy of every write and answers searches only when zone B or C fails.


## Storage

For EBS-backed nodes, Stacktape selects `gp3` when supported (otherwise `gp2`), rejecting `storage` on non-EBS instances and rejecting `iops`/`throughput` when GP3 is unsupported. AWS charges extra above the [GP3 baseline](https://aws.amazon.com/blogs/big-data/lower-your-amazon-opensearch-service-storage-cost-with-gp3-amazon-ebs-volumes/).

| Property | Description |
|---|---|
| `size` | Required when `storage` is set. Volume size per data node in GiB ([limits vary by instance type](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/limits.html)). |
| `iops` | Provisioned IOPS per data node (GP3 only). |
| `throughput` | Throughput per data node in MiB/s (GP3 only). |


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
    resources: {
      search
    }
  };
});
```


## Networking

Set `accessibility.accessibilityMode` before first deploy. All modes require IAM-signed requests (AWS Signature V4).


> **Warning:** Switching between `internet` and `vpc`/`scoping-workloads-in-vpc` replaces the domain. Snapshot your data before changing this setting.


| Mode | Network access | When to use |
|---|---|---|
| `internet` (default) | Public endpoint, IAM SigV4 required | Dev or external callers |
| `vpc` | VPC-only, port 443 open to the whole VPC | Production without external access |
| `scoping-workloads-in-vpc` | VPC-only, port 443 restricted to `connectTo` workloads | Production with strict network isolation |

In `vpc` or `scoping-workloads-in-vpc` mode, Lambda functions must also set `joinDefaultVpc: true`.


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
    resources: {
      search,
      api
    }
  };
});
```


## Connecting to other resources

Adding the domain to `connectTo` grants `es:ESHttp*` on `${arn}/*`, opens port `443` in `scoping-workloads-in-vpc` mode, and injects `STP_[RESOURCE_NAME]_DOMAIN_ENDPOINT` and `STP_[RESOURCE_NAME]_ARN`. Use `search.domainEndpoint` if your app expects a custom variable name. Sign HTTP requests with AWS Signature V4.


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
      OPENSEARCH_ENDPOINT: search.domainEndpoint
    }
  });

  return {
    resources: {
      search,
      indexer
    }
  };
});
```


In the Console, open the OpenSearch domain and click **Connect** for ready-to-copy instructions (**From your app**, **From your laptop**, or **Run one query**).

From the CLI, run queries with [`stacktape query opensearch`](/cli/query-opensearch). See [connecting resources](/configuration/connecting-resources) for all injected variables.

## Logging

Stacktape creates all three CloudWatch log groups by default (set `disabled: true` on a type to skip its group). The current CLI configures the domain to publish only one enabled type, in precedence order: `errorLogs` > `searchSlowLogs` > `indexSlowLogs`. Disable `errorLogs` to publish `searchSlowLogs`, or disable both to publish `indexSlowLogs`.

| Log type | What it captures | Default retention |
|---|---|---|
| `errorLogs` | Script errors, invalid queries, indexing and snapshot failures | 30 days |
| `searchSlowLogs` | Queries exceeding OpenSearch index slow-log thresholds | 5 days |
| `indexSlowLogs` | Indexing exceeding OpenSearch index slow-log thresholds | 5 days |

Slow logs also require setting thresholds in OpenSearch index settings (for example, `index.search.slowlog.threshold.query.warn: 2s`).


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
    resources: {
      search
    }
  };
});
```


## OpenSearch Dashboards with Cognito

`userPool` references a [`user-auth-pool`](/resources/security/user-auth-pool) in your stack. The current CLI omits `IdentityPoolId` and supplies a policy ARN where [CloudFormation expects a role ARN](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-opensearchservice-domain-cognitooptions.html), so deploying `userPool` alone will not enable Cognito login.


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
    userPool: authPool
  });

  return {
    resources: {
      authPool,
      search
    }
  };
});
```


Omit `userPool` if only app code calls the domain. To enable Dashboards login, set `CognitoOptions.IdentityPoolId` and `CognitoOptions.RoleArn` through [overrides](#overrides).

## Overrides

Use [overrides](/configuration/overrides-and-escape-hatches) to set CloudFormation properties not exposed directly on `OpenSearchDomainProps`.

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

### Can I scale my cluster after creation?

Yes. Change instance types, node counts, or EBS sizes in config and redeploy. Only switching between `internet` and VPC accessibility modes requires replacing the domain.

### Do I need dedicated master nodes?

Skip them on single-node dev clusters. In production, use 3 dedicated master nodes so the cluster keeps quorum if one fails.

### How do I access OpenSearch from a Lambda function?

Add the domain to `connectTo` to grant `es:ESHttp*` and inject `STP_[RESOURCE_NAME]_DOMAIN_ENDPOINT` and `STP_[RESOURCE_NAME]_ARN`. Set `joinDefaultVpc: true` on the Lambda if the domain uses VPC mode, and sign requests with AWS Signature V4.

### Should I use internet or VPC accessibility mode?

Use `vpc` or `scoping-workloads-in-vpc` in production (`scoping-workloads-in-vpc` limits port `443` to `connectTo` workloads). Decide before first deploy because switching between `internet` and VPC requires a new domain.
