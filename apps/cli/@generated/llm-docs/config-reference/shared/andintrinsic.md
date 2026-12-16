# AndIntrinsic API Reference

## TypeScript definition

```typescript
type AndIntrinsic = {
  "Fn::And": Array<AndIntrinsicFnAnd>;
};

/** Union choices used by the properties above. */
type AndIntrinsicFnAnd =
  | object
  | AndIntrinsic;
```

## Property: `Fn::And`

- Required: yes
- Type: `Array<{ Condition } | AndIntrinsic | { Fn::Equals } | { Fn::Not } | { Fn::Or }>`

Choices:
- `{ Condition }`. Properties: `Condition: string`.
- `AndIntrinsic` (`AndIntrinsic`). Properties: `Fn::And: Array<ConditionExpression>`.
- `{ Fn::Equals }`. Properties: `Fn::Equals: Array<unknown>`.
- `{ Fn::Not }`. Properties: `Fn::Not: Array<unknown>`.
- `{ Fn::Or }`. Properties: `Fn::Or: Array<ConditionExpression>`.
