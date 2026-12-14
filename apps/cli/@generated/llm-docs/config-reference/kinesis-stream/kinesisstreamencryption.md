# KinesisStreamEncryption API Reference

Resource type: `kinesis-stream`

## TypeScript definition

```typescript
type KinesisStreamEncryption = {
  /** Enable server-side encryption. */
  enabled: boolean;
  /** ARN of your own KMS key. If omitted, uses the AWS-managed `alias/aws/kinesis` key (no extra cost). */
  kmsKeyArn?: string;
};
```

## Property: `enabled`

- Required: yes
- Type: `boolean`
- Default: `false`

Enable server-side encryption.

## Property: `kmsKeyArn`

- Required: no
- Type: `string`

ARN of your own KMS key. If omitted, uses the AWS-managed `alias/aws/kinesis` key (no extra cost).
