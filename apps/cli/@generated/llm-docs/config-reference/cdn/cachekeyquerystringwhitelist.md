# CacheKeyQueryStringWhitelist API Reference

Resource type: `cdn`

## TypeScript definition

```typescript
type CacheKeyQueryStringWhitelist = {
  /** Only the listed query parameters are included in the cache key. */
  whitelist: Array<string>;
};
```

## Property: `whitelist`

- Required: yes
- Type: `Array<string>`

Only the listed query parameters are included in the cache key.
