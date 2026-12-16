# SubIntrinsic API Reference

## TypeScript definition

```typescript
import type { AndIntrinsic, Base64Intrinsic, JoinIntrinsic, SelectIntrinsic } from 'stacktape';

type SubIntrinsic = {
  "Fn::Sub": SubIntrinsicFnSub;
};

/** Union choices used by the properties above. */
type SubIntrinsicFnSub =
  | object
  | AndIntrinsic
  | Base64Intrinsic
  | JoinIntrinsic
  | SelectIntrinsic
  | SubIntrinsic
  | string;
```

## Property: `Fn::Sub`

- Required: yes
- Type: `{ Ref } | { Condition } | AndIntrinsic | { Fn::Equals } | { Fn::Not } | { Fn::Or } | Base64Intrinsic | { Fn::FindInMap } | { Fn::GetAtt } | { Fn::GetAZs } | { Fn::ImportValue } | JoinIntrinsic | SelectIntrinsic | { Fn::Split } | SubIntrinsic | { Fn::If } | object[] | string`

Choices:
- `{ Ref }`. Properties: `Ref: string`.
- `{ Condition }`. Properties: `Condition: string`.
- `AndIntrinsic` (`AndIntrinsic`). Properties: `Fn::And: Array<{ Condition } | AndIntrinsic | { Fn::Equals } | { Fn::Not } | { Fn::Or }>`.
- `{ Fn::Equals }`. Properties: `Fn::Equals: Array<unknown>`.
- `{ Fn::Not }`. Properties: `Fn::Not: Array<unknown>`.
- `{ Fn::Or }`. Properties: `Fn::Or: Array<{ Condition } | AndIntrinsic | { Fn::Equals } | { Fn::Not } | { Fn::Or }>`.
- `Base64Intrinsic` (`Base64Intrinsic`). Properties: `Fn::Base64: unknown`.
- `{ Fn::FindInMap }`. Properties: `Fn::FindInMap: Array<unknown>`.
- `{ Fn::GetAtt }`. Properties: `Fn::GetAtt: Array<unknown>`.
- `{ Fn::GetAZs }`. Properties: `Fn::GetAZs: unknown`.
- `{ Fn::ImportValue }`. Properties: `Fn::ImportValue: unknown`.
- `JoinIntrinsic` (`JoinIntrinsic`). Properties: `Fn::Join: Array<unknown>`.
- `SelectIntrinsic` (`SelectIntrinsic`). Properties: `Fn::Select: Array<unknown>`.
- `{ Fn::Split }`. Properties: `Fn::Split: Array<unknown>`.
- `SubIntrinsic` (`SubIntrinsic`). Properties: `Fn::Sub: { Ref } | { Condition } | AndIntrinsic | { Fn::Equals } | { Fn::Not } | { Fn::Or } | Base64Intrinsic | { Fn::FindInMap } | { Fn::GetAtt } | { Fn::GetAZs } | { Fn::ImportValue } | JoinIntrinsic | SelectIntrinsic | { Fn::Split } | SubIntrinsic | { Fn::If } | object[] | string`.
- `{ Fn::If }`. Properties: `Fn::If: Array<unknown>`.
- `object[]`
- `string`
