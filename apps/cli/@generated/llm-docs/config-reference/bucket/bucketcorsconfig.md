# BucketCorsConfig API Reference

Resource type: `bucket`

## TypeScript definition

```typescript
import type { BucketCorsRule } from 'stacktape';

type BucketCorsConfig = {
  /** Enable CORS. When `true` with no rules, uses permissive defaults (`*` origins, all methods). */
  enabled: boolean;
  /** Custom CORS rules. First matching rule wins for each preflight request. */
  corsRules?: Array<BucketCorsRule>;
};
```

## Property: `enabled`

- Required: yes
- Type: `boolean`

Enable CORS. When `true` with no rules, uses permissive defaults (`*` origins, all methods).

## Property: `corsRules`

- Required: no
- Type: `Array<BucketCorsRule>`

Custom CORS rules. First matching rule wins for each preflight request.
