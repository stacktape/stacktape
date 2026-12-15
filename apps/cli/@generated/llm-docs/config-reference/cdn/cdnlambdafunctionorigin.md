# CdnLambdaFunctionOrigin API Reference

Resource type: `cdn`

## TypeScript definition

```typescript
type CdnLambdaFunctionOrigin = {
  /** Name of the `function` resource to route to. The function must have `url.enabled: true`. */
  functionName: string;
};
```

## Property: `functionName`

- Required: yes
- Type: `string`

Name of the `function` resource to route to. The function must have `url.enabled: true`.
