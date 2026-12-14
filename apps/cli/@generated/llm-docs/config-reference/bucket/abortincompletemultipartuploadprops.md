# AbortIncompleteMultipartUploadProps API Reference

Resource type: `bucket`

## TypeScript definition

```typescript
import type { KeyValuePair } from 'stacktape';

type AbortIncompleteMultipartUploadProps = {
  /** Clean up incomplete multipart uploads after this many days. Prevents storage waste. */
  daysAfterInitiation: number;
  /** Only apply this rule to objects with this key prefix (e.g., `logs/`, `uploads/`). */
  prefix?: string;
  /** Only apply this rule to objects with these tags. */
  tags?: Array<KeyValuePair>;
};
```

## Property: `daysAfterInitiation`

- Required: yes
- Type: `number`

Clean up incomplete multipart uploads after this many days. Prevents storage waste.

## Property: `prefix`

- Required: no
- Type: `string`

Only apply this rule to objects with this key prefix (e.g., `logs/`, `uploads/`).

## Property: `tags`

- Required: no
- Type: `Array<KeyValuePair>`

Only apply this rule to objects with these tags.
