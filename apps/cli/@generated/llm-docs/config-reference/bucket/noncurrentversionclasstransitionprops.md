# NonCurrentVersionClassTransitionProps API Reference

Resource type: `bucket`

## TypeScript definition

```typescript
import type { KeyValuePair } from 'stacktape';

type NonCurrentVersionClassTransitionProps = {
  /** Move old versions to a cheaper storage class this many days after becoming non-current. */
  daysAfterVersioned: number;
  /** Target storage class for non-current versions. */
  storageClass: "DEEP_ARCHIVE" | "GLACIER" | "INTELLIGENT_TIERING" | "ONEZONE_IA" | "STANDARD_IA";
  /** Only apply this rule to objects with this key prefix (e.g., `logs/`, `uploads/`). */
  prefix?: string;
  /** Only apply this rule to objects with these tags. */
  tags?: Array<KeyValuePair>;
};
```

## Property: `daysAfterVersioned`

- Required: yes
- Type: `number`

Move old versions to a cheaper storage class this many days after becoming non-current.

## Property: `storageClass`

- Required: yes
- Type: `string: "DEEP_ARCHIVE" | "GLACIER" | "INTELLIGENT_TIERING" | "ONEZONE_IA" | "STANDARD_IA"`

Target storage class for non-current versions.

## Property: `prefix`

- Required: no
- Type: `string`

Only apply this rule to objects with this key prefix (e.g., `logs/`, `uploads/`).

## Property: `tags`

- Required: no
- Type: `Array<KeyValuePair>`

Only apply this rule to objects with these tags.
