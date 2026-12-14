# ClassTransitionProps API Reference

Resource type: `bucket`

## TypeScript definition

```typescript
import type { KeyValuePair } from 'stacktape';

type ClassTransitionProps = {
  /** Move objects to a cheaper storage class this many days after upload. */
  daysAfterUpload: number;
  /** Target storage class. Cheaper classes have higher retrieval costs/latency. */
  storageClass: "DEEP_ARCHIVE" | "GLACIER" | "INTELLIGENT_TIERING" | "ONEZONE_IA" | "STANDARD_IA";
  /** Only apply this rule to objects with this key prefix (e.g., `logs/`, `uploads/`). */
  prefix?: string;
  /** Only apply this rule to objects with these tags. */
  tags?: Array<KeyValuePair>;
};
```

## Property: `daysAfterUpload`

- Required: yes
- Type: `number`

Move objects to a cheaper storage class this many days after upload.

## Property: `storageClass`

- Required: yes
- Type: `string: "DEEP_ARCHIVE" | "GLACIER" | "INTELLIGENT_TIERING" | "ONEZONE_IA" | "STANDARD_IA"`

Target storage class. Cheaper classes have higher retrieval costs/latency.

`STANDARD_IA` / `ONEZONE_IA`: Infrequent access, instant retrieval.
`INTELLIGENT_TIERING`: AWS auto-moves between tiers based on access patterns.
`GLACIER`: Archive, minutes to hours for retrieval.
`DEEP_ARCHIVE`: Cheapest, 12+ hours for retrieval.

## Property: `prefix`

- Required: no
- Type: `string`

Only apply this rule to objects with this key prefix (e.g., `logs/`, `uploads/`).

## Property: `tags`

- Required: no
- Type: `Array<KeyValuePair>`

Only apply this rule to objects with these tags.
