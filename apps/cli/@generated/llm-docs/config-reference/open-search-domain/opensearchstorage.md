# OpenSearchStorage API Reference

Resource type: `open-search-domain`

## TypeScript definition

```typescript
type OpenSearchStorage = {
  /** EBS volume size per data node in GiB. Min/max depends on instance type (typically 10–16,384 GiB). */
  size: number;
  /** Provisioned IOPS per data node. GP3 volumes only. */
  iops?: number;
  /** Provisioned throughput per data node in MiB/s. GP3 volumes only. */
  throughput?: number;
};
```

## Property: `size`

- Required: yes
- Type: `number`

EBS volume size per data node in GiB. Min/max depends on instance type (typically 10–16,384 GiB).

## Property: `iops`

- Required: no
- Type: `number`
- Default: `3000`

Provisioned IOPS per data node. GP3 volumes only.

## Property: `throughput`

- Required: no
- Type: `number`
- Default: `125`

Provisioned throughput per data node in MiB/s. GP3 volumes only.
