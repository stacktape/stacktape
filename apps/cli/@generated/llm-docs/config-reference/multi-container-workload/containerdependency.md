# ContainerDependency API Reference

Resource type: `multi-container-workload`

## TypeScript definition

```typescript
type ContainerDependency = {
  /** The condition that the dependency container must meet. */
  condition: "COMPLETE" | "HEALTHY" | "START" | "SUCCESS";
  /** The name of the container that this container depends on. */
  containerName: string;
};
```

## Property: `condition`

- Required: yes
- Type: `string: "COMPLETE" | "HEALTHY" | "START" | "SUCCESS"`

The condition that the dependency container must meet.

Available conditions:

`START`: The dependency has started.
`COMPLETE`: The dependency has finished executing (regardless of success).
`SUCCESS`: The dependency has finished with an exit code of `0`.
`HEALTHY`: The dependency has passed its first health check.

## Property: `containerName`

- Required: yes
- Type: `string`

The name of the container that this container depends on.
