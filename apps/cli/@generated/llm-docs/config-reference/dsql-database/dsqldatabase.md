# DsqlDatabase API Reference

Serverless PostgreSQL-compatible database powered by Amazon Aurora DSQL.

Resource type: `dsql-database`

## TypeScript definition

```typescript
import type { DsqlDatabaseProps } from 'stacktape';

type DsqlDatabase = {
  /** Escape hatch to modify the underlying CloudFormation resources Stacktape creates. */
  overrides?: unknown;
  properties?: DsqlDatabaseProps;
};
```

## Property: `overrides`

- Required: no
- Type: `unknown`

Escape hatch to modify the underlying CloudFormation resources Stacktape creates.

Each key is the logical ID of one of the resource's CloudFormation child resources, as it appears in the template
(`stacktape synth` writes it). Each path inside it is relative to that child resource's `Properties`: write
`StorageEncrypted`, not `Properties.StorageEncrypted`. Use dot-notation for nested properties.

For example, to reach `Resources.MainTableGlobalTable.Properties.TimeToLiveSpecification.Enabled` in the
synthesized template, use the logical ID `MainTableGlobalTable` and the path `TimeToLiveSpecification.Enabled`.

## Property: `properties`

- Required: no
- Type: `DsqlDatabaseProps`
