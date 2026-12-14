# ForwardQueryStringWhitelist API Reference

Resource type: `cdn`

## TypeScript definition

```typescript
type ForwardQueryStringWhitelist = {
  /** Only the listed query parameters are forwarded to the origin. */
  whitelist: Array<string>;
};
```

## Property: `whitelist`

- Required: yes
- Type: `Array<string>`

Only the listed query parameters are forwarded to the origin.
