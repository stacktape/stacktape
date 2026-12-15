# DirectoryUploadFilter API Reference

Resource type: `bucket`

## TypeScript definition

```typescript
import type { KeyValuePair } from 'stacktape';

type DirectoryUploadFilter = {
  /** Glob pattern for files this rule applies to (e.g., `*.html`, `assets/**`). */
  includePattern: string;
  /** Glob pattern for files to exclude even if they match `includePattern`. */
  excludePattern?: string;
  /** HTTP headers (e.g., `Cache-Control`) for matching files. Forwarded through CDN to the browser. */
  headers?: Array<KeyValuePair>;
  /** Tags for matching files. Can be used to target files with `lifecycleRules`. */
  tags?: Array<KeyValuePair>;
};
```

## Property: `includePattern`

- Required: yes
- Type: `string`

Glob pattern for files this rule applies to (e.g., `*.html`, `assets/**`).

## Property: `excludePattern`

- Required: no
- Type: `string`

Glob pattern for files to exclude even if they match `includePattern`.

## Property: `headers`

- Required: no
- Type: `Array<KeyValuePair>`

HTTP headers (e.g., `Cache-Control`) for matching files. Forwarded through CDN to the browser.

## Property: `tags`

- Required: no
- Type: `Array<KeyValuePair>`

Tags for matching files. Can be used to target files with `lifecycleRules`.
