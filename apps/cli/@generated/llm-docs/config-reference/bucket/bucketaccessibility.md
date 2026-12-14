# BucketAccessibility API Reference

Resource type: `bucket`

## TypeScript definition

```typescript
import type { BucketPolicyIamRoleStatement } from 'stacktape';

type BucketAccessibility = {
  /** Configures pre-defined accessibility modes for the bucket. */
  accessibilityMode: "private" | "public-read" | "public-read-write";
  /** Advanced access configuration that leverages IAM policy statements. */
  accessPolicyStatements?: Array<BucketPolicyIamRoleStatement>;
};
```

## Property: `accessibilityMode`

- Required: yes
- Type: `string: "private" | "public-read" | "public-read-write"`
- Default: `private`

Configures pre-defined accessibility modes for the bucket.

This allows you to easily configure the most common access patterns.

Available modes:

`public-read-write`: Everyone can read from and write to the bucket.
`public-read`: Everyone can read from the bucket. Only compute resources and entities with sufficient IAM permissions can write to it.
`private` (default): Only compute resources and entities with sufficient IAM permissions can read from or write to the bucket.

For functions, batch jobs, and container workloads, you can grant the required IAM permissions using the `allowsAccessTo` or `iamRoleStatements` properties in their respective configurations.

## Property: `accessPolicyStatements`

- Required: no
- Type: `Array<BucketPolicyIamRoleStatement>`

Advanced access configuration that leverages IAM policy statements.

This gives you fine-grained access control over the bucket.
