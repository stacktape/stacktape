# OpenSearchDomainProps API Reference

Resource type: `open-search-domain`

## TypeScript definition

```typescript
import type { OpenSearchAccessibility, OpenSearchClusterConfig, OpenSearchLogConfiguration, OpenSearchStorage } from 'stacktape';

type OpenSearchDomainProps = {
  /** Network access mode: public internet (default), VPC-only, or VPC with security-group scoping. */
  accessibility?: OpenSearchAccessibility;
  /** Instance types, counts, and cluster topology (data nodes, master nodes, warm storage). */
  clusterConfig?: OpenSearchClusterConfig;
  /** Stacktape creates a CloudWatch log group for each enabled type but publishes only one. Error logs take precedence over search slow logs, then indexing slow logs. */
  logging?: OpenSearchLogConfiguration;
  /** EBS volume size, IOPS, and throughput per data node. Only for EBS-backed instance types. */
  storage?: OpenSearchStorage;
  /** Name of a `user-auth-pool` for OpenSearch Dashboards. */
  userPool?: string;
  /** Version for EBS compatibility checks. Stacktape omits `EngineVersion` from the domain, so this setting does not pin the deployed version. */
  version?: "1.0" | "1.1" | "1.2" | "1.3" | "2.11" | "2.13" | "2.15" | "2.17" | "2.3" | "2.5" | "2.7" | "2.9";
};
```

## Property: `accessibility`

- Required: no
- Type: `OpenSearchAccessibility`

Network access mode: public internet (default), VPC-only, or VPC with security-group scoping.

Even in `internet` mode, access requires IAM credentials. VPC modes add network-level isolation.
**Warning:** you cannot switch between `internet` and `vpc`/`scoping-workloads-in-vpc` after creation.

## Property: `clusterConfig`

- Required: no
- Type: `OpenSearchClusterConfig`

Instance types, counts, and cluster topology (data nodes, master nodes, warm storage).

Defaults to a single `m4.large.search` node if not specified.

## Property: `logging`

- Required: no
- Type: `OpenSearchLogConfiguration`

Stacktape creates a CloudWatch log group for each enabled type but publishes only one. Error logs take precedence over search slow logs, then indexing slow logs.

## Property: `storage`

- Required: no
- Type: `OpenSearchStorage`

EBS volume size, IOPS, and throughput per data node. Only for EBS-backed instance types.

`iops` and `throughput` settings only apply to GP3 volumes.

## Property: `userPool`

- Required: no
- Type: `string`

Name of a `user-auth-pool` for OpenSearch Dashboards.

To enable sign-in, override `CognitoOptions` with an identity pool ID and an IAM role ARN.
Stacktape omits the identity pool and supplies a policy ARN for the role.

## Property: `version`

- Required: no
- Type: `string: "1.0" | "1.1" | "1.2" | "1.3" | "2.11" | "2.13" | "2.15" | "2.17" | "2.3" | "2.5" | "2.7" | "2.9"`
- Default: `2.17`

Version for EBS compatibility checks. Stacktape omits `EngineVersion` from the domain, so this setting does not pin the deployed version.
