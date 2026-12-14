# LbHeaderCondition API Reference

## TypeScript definition

```typescript
type LbHeaderCondition = {
  /** The name of the HTTP header. */
  headerName: string;
  /** A list of allowed values for the header. */
  values: Array<string>;
};
```

## Property: `headerName`

- Required: yes
- Type: `string`

The name of the HTTP header.

## Property: `values`

- Required: yes
- Type: `Array<string>`

A list of allowed values for the header.

The condition is met if the header's value in the incoming request matches any of the values in this list. The comparison is case-insensitive.
