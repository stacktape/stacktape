# ForwardHeadersAllViewerAndWhitelistCloudFront API Reference

Resource type: `cdn`

## TypeScript definition

```typescript
type ForwardHeadersAllViewerAndWhitelistCloudFront = {
  /** Forward all viewer headers plus the listed CloudFront-specific headers (e.g., `CloudFront-Viewer-Country`). */
  allViewerAndWhitelistCloudFront: Array<string>;
};
```

## Property: `allViewerAndWhitelistCloudFront`

- Required: yes
- Type: `Array<string>`

Forward all viewer headers plus the listed CloudFront-specific headers (e.g., `CloudFront-Viewer-Country`).
