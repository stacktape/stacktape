# BastionProps API Reference

Resource type: `bastion`

## TypeScript definition

```typescript
import type { BastionLoggingConfig } from 'stacktape';

type BastionProps = {
  /** EC2 instance type. `t3.micro` is sufficient for SSH tunneling and basic admin tasks. */
  instanceSize?: string;
  /** Log retention settings for system, security, and audit logs. Logs are sent to CloudWatch. */
  logging?: BastionLoggingConfig;
  /** Shell commands to run when the instance starts (as root — no `sudo` needed). */
  runCommandsAtLaunch?: Array<string>;
};
```

## Property: `instanceSize`

- Required: no
- Type: `string`
- Default: `t3.micro`

EC2 instance type. `t3.micro` is sufficient for SSH tunneling and basic admin tasks.

## Property: `logging`

- Required: no
- Type: `BastionLoggingConfig`

Log retention settings for system, security, and audit logs. Logs are sent to CloudWatch.

## Property: `runCommandsAtLaunch`

- Required: no
- Type: `Array<string>`

Shell commands to run when the instance starts (as root — no `sudo` needed).

Use to install CLI tools, database clients, or other dependencies.
**Warning:** changing this list after creation replaces the instance — any data on the old instance is lost.
