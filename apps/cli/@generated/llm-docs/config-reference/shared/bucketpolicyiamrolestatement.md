# BucketPolicyIamRoleStatement API Reference

## TypeScript definition

```typescript
type BucketPolicyIamRoleStatement = {
  Principal: unknown;
  /** ARNs of the AWS resources this statement applies to. Use `"*"` for all resources. */
  Resource: Array<string>;
  /** AWS actions to allow or deny (e.g., `s3:GetObject`, `sqs:SendMessage`). */
  Action?: Array<string>;
  /** Conditions under which this statement applies (e.g., IP restrictions, tag-based access). */
  Condition?: unknown;
  /** Whether to allow or deny the specified actions. */
  Effect?: string;
  /** Optional identifier for this statement (for readability). */
  Sid?: string;
};
```

## Property: `Principal`

- Required: yes
- Type: `unknown`

## Property: `Resource`

- Required: yes
- Type: `Array<string>`

ARNs of the AWS resources this statement applies to. Use `"*"` for all resources.

## Property: `Action`

- Required: no
- Type: `Array<string>`

AWS actions to allow or deny (e.g., `s3:GetObject`, `sqs:SendMessage`).

## Property: `Condition`

- Required: no
- Type: `unknown`

Conditions under which this statement applies (e.g., IP restrictions, tag-based access).

## Property: `Effect`

- Required: no
- Type: `string`
- Default: `Allow`

Whether to allow or deny the specified actions.

## Property: `Sid`

- Required: no
- Type: `string`

Optional identifier for this statement (for readability).
