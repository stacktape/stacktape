# ForwardHeadersWhitelist API Reference

Resource type: `cdn`

## TypeScript definition

```typescript
type ForwardHeadersWhitelist = {
  /** Only the listed headers are forwarded to the origin. */
  whitelist: Array<string>;
};
```

## Property: `whitelist`

- Required: yes
- Type: `Array<string>`

Only the listed headers are forwarded to the origin.
