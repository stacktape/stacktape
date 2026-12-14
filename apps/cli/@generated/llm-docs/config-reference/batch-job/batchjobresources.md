# BatchJobResources API Reference

Resource type: `batch-job`

## TypeScript definition

```typescript
type BatchJobResources = {
  /** Number of vCPUs for the job (e.g., 1, 2, 4). */
  cpu: number;
  /** Memory in MB. Use slightly less than powers of 2 for efficient instance sizing. */
  memory: number;
  /** Number of GPUs. The job will run on a GPU instance (NVIDIA A100, A10G, etc.). */
  gpu?: number;
};
```

## Property: `cpu`

- Required: yes
- Type: `number`

Number of vCPUs for the job (e.g., 1, 2, 4).

## Property: `memory`

- Required: yes
- Type: `number`

Memory in MB. Use slightly less than powers of 2 for efficient instance sizing.

AWS reserves some memory for system processes. Requesting exactly 8192 MB (8 GB) may provision
a larger instance than needed. Use 7680 MB instead to fit on a standard 8 GB instance.

## Property: `gpu`

- Required: no
- Type: `number`

Number of GPUs. The job will run on a GPU instance (NVIDIA A100, A10G, etc.).

Omit for CPU-only workloads.
