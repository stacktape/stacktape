# ContainerEfsMountProps API Reference

Resource type: `multi-container-workload`

## TypeScript definition

```typescript
type ContainerEfsMountProps = {
  /** Name of the `efs-filesystem` resource defined in your config. */
  efsFilesystemName: string;
  /** Absolute path inside the container where the volume is mounted (e.g., `/data`). */
  mountPath: string;
  /** Mount the volume read-only, so the container can read its files but not change them. */
  readOnly?: boolean;
  /** Subdirectory within the EFS filesystem to mount. Restricts access to that directory. */
  rootDirectory?: string;
};
```

## Property: `efsFilesystemName`

- Required: yes
- Type: `string`

Name of the `efs-filesystem` resource defined in your config.

## Property: `mountPath`

- Required: yes
- Type: `string`

Absolute path inside the container where the volume is mounted (e.g., `/data`).

## Property: `readOnly`

- Required: no
- Type: `boolean`
- Default: `false`

Mount the volume read-only, so the container can read its files but not change them.

Use it for a container that only consumes files another workload writes to the same filesystem.

## Property: `rootDirectory`

- Required: no
- Type: `string`
- Default: `/`

Subdirectory within the EFS filesystem to mount. Restricts access to that directory.
