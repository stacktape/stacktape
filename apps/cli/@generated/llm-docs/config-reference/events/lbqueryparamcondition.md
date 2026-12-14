# LbQueryParamCondition API Reference

## TypeScript definition

```typescript
type LbQueryParamCondition = {
  /** The name of the query parameter. */
  paramName: string;
  /** A list of allowed values for the query parameter. */
  values: Array<string>;
};
```

## Property: `paramName`

- Required: yes
- Type: `string`

The name of the query parameter.

## Property: `values`

- Required: yes
- Type: `Array<string>`

A list of allowed values for the query parameter.

The condition is met if the query parameter's value in the incoming request matches any of the values in this list. The comparison is case-insensitive.
