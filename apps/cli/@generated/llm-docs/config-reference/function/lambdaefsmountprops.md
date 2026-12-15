# LambdaEfsMountProps API Reference

Resource type: `function`

## TypeScript definition

```typescript
type LambdaEfsMountProps = {
  /** Name of the `efs-filesystem` resource defined in your config. */
  efsFilesystemName: string;
  /** Path inside the function where the volume appears. Must start with `/mnt/` (e.g., `/mnt/data`). */
  mountPath: string;
  /** Subdirectory within the EFS filesystem to mount. Omit for full access. */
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

Path inside the function where the volume appears. Must start with `/mnt/` (e.g., `/mnt/data`).

## Property: `rootDirectory`

- Required: no
- Type: `string`
- Default: `/`

Subdirectory within the EFS filesystem to mount. Omit for full access.
