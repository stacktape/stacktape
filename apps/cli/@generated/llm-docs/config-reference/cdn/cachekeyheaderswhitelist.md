# CacheKeyHeadersWhitelist API Reference

Resource type: `cdn`

## TypeScript definition

```typescript
type CacheKeyHeadersWhitelist = {
  /** Only the listed headers are included in the cache key. */
  whitelist: Array<string>;
};
```

## Property: `whitelist`

- Required: yes
- Type: `Array<string>`

Only the listed headers are included in the cache key.

If this list is the only caching option on a route to an API, function, load balancer or custom origin, Stacktape
adds `Authorization` to it, so that users with different credentials never share a cached response.
