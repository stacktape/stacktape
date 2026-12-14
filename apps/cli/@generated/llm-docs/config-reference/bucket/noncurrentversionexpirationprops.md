# NonCurrentVersionExpirationProps API Reference

Resource type: `bucket`

## TypeScript definition

```typescript
import type { KeyValuePair } from 'stacktape';

type NonCurrentVersionExpirationProps = {
  /** Delete old versions this many days after they become non-current. Requires `versioning: true`. */
  daysAfterVersioned: number;
  /** Only apply this rule to objects with this key prefix (e.g., `logs/`, `uploads/`). */
  prefix?: string;
  /** Only apply this rule to objects with these tags. */
  tags?: Array<KeyValuePair>;
};
```

## Property: `daysAfterVersioned`

- Required: yes
- Type: `number`

Delete old versions this many days after they become non-current. Requires `versioning: true`.

## Property: `prefix`

- Required: no
- Type: `string`

Only apply this rule to objects with this key prefix (e.g., `logs/`, `uploads/`).

## Property: `tags`

- Required: no
- Type: `Array<KeyValuePair>`

Only apply this rule to objects with these tags.
