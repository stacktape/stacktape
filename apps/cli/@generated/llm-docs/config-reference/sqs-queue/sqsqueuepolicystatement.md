# SqsQueuePolicyStatement API Reference

Resource type: `sqs-queue`

## TypeScript definition

```typescript
type SqsQueuePolicyStatement = {
  /** SQS actions to allow or deny. E.g., `["sqs:SendMessage"]` or `["sqs:*"]`. */
  Action: Array<string>;
  /** `Allow` or `Deny` access for the specified actions and principal. */
  Effect: string;
  /** Who gets access: AWS account ID, IAM ARN, or `"*"` for everyone. E.g., `{ "Service": "sns.amazonaws.com" }`. */
  Principal: unknown;
  /** Optional conditions for when this statement applies (e.g., restrict by source ARN or IP range). */
  Condition?: unknown;
};
```

## Property: `Action`

- Required: yes
- Type: `Array<string>`

SQS actions to allow or deny. E.g., `["sqs:SendMessage"]` or `["sqs:*"]`.

## Property: `Effect`

- Required: yes
- Type: `string`

`Allow` or `Deny` access for the specified actions and principal.

## Property: `Principal`

- Required: yes
- Type: `unknown`

Who gets access: AWS account ID, IAM ARN, or `"*"` for everyone. E.g., `{ "Service": "sns.amazonaws.com" }`.

## Property: `Condition`

- Required: no
- Type: `unknown`

Optional conditions for when this statement applies (e.g., restrict by source ARN or IP range).
