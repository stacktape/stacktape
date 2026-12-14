# CustomResourceInstanceProps API Reference

Resource type: `custom-resource`

## TypeScript definition

```typescript
type CustomResourceInstanceProps = {
  /** Name of the `custom-resource-definition` in your config that provides the backing Lambda. */
  definitionName: string;
  /** Key-value pairs passed to the Lambda function during create/update/delete events. */
  resourceProperties: unknown;
};
```

## Property: `definitionName`

- Required: yes
- Type: `string`

Name of the `custom-resource-definition` in your config that provides the backing Lambda.

## Property: `resourceProperties`

- Required: yes
- Type: `unknown`

Key-value pairs passed to the Lambda function during create/update/delete events.
