# HighlightLogForwardingProps API Reference

## TypeScript definition

```typescript
type HighlightLogForwardingProps = {
  /** Your Highlight.io project ID (from the Highlight console). */
  projectId: string;
  /** Highlight.io endpoint. Override for self-hosted or regional endpoints. */
  endpointUrl?: string;
};
```

## Property: `projectId`

- Required: yes
- Type: `string`

Your Highlight.io project ID (from the Highlight console).

## Property: `endpointUrl`

- Required: no
- Type: `string`
- Default: `https://pub.highlight.io/v1/logs/firehose`

Highlight.io endpoint. Override for self-hosted or regional endpoints.
