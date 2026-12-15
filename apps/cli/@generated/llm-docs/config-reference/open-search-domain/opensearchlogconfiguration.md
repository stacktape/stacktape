# OpenSearchLogConfiguration API Reference

Resource type: `open-search-domain`

## TypeScript definition

```typescript
import type { OpenSearchLogRetentionSettings } from 'stacktape';

type OpenSearchLogConfiguration = {
  /** Error logs — script compilation errors, invalid queries, indexing issues, snapshot failures. */
  errorLogs?: OpenSearchLogRetentionSettings;
  /** Indexing slow logs — indexing operations exceeding thresholds you configure in OpenSearch index settings. */
  indexSlowLogs?: OpenSearchLogRetentionSettings;
  /** Search slow logs — queries exceeding thresholds you configure in OpenSearch index settings. */
  searchSlowLogs?: OpenSearchLogRetentionSettings;
};
```

## Property: `errorLogs`

- Required: no
- Type: `OpenSearchLogRetentionSettings`

Error logs — script compilation errors, invalid queries, indexing issues, snapshot failures.

## Property: `indexSlowLogs`

- Required: no
- Type: `OpenSearchLogRetentionSettings`

Indexing slow logs — indexing operations exceeding thresholds you configure in OpenSearch index settings.

## Property: `searchSlowLogs`

- Required: no
- Type: `OpenSearchLogRetentionSettings`

Search slow logs — queries exceeding thresholds you configure in OpenSearch index settings.
