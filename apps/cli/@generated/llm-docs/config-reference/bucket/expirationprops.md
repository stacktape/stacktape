# ExpirationProps API Reference

Resource type: `bucket`

## TypeScript definition

```typescript
import type { KeyValuePair } from 'stacktape';

type ExpirationProps = {
  /** Delete objects this many days after upload. */
  daysAfterUpload: number;
  /** Only apply this rule to objects with this key prefix (e.g., `logs/`, `uploads/`). */
  prefix?: string;
  /** Only apply this rule to objects with these tags. */
  tags?: Array<KeyValuePair>;
};
```

## Property: `daysAfterUpload`

- Required: yes
- Type: `number`

Delete objects this many days after upload.

## Property: `prefix`

- Required: no
- Type: `string`

Only apply this rule to objects with this key prefix (e.g., `logs/`, `uploads/`).

## Property: `tags`

- Required: no
- Type: `Array<KeyValuePair>`

Only apply this rule to objects with these tags.
