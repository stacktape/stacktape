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

On a route to an API, function, load balancer or custom origin, `Authorization` is added to the list unless another
option, such as `defaultTTL`, also changes how the route is cached.
