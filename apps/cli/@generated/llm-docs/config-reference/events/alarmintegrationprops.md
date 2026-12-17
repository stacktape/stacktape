# AlarmIntegrationProps API Reference

## TypeScript definition

```typescript
type AlarmIntegrationProps = {
  /** The alarm path in this stack. Use `api.alarms.0` for the first inline alarm on `api`. */
  alarmName: string;
};
```

## Property: `alarmName`

- Required: yes
- Type: `string`

The alarm path in this stack. Use `api.alarms.0` for the first inline alarm on `api`.

Include the child resource for nested alarms, for example `api.loadBalancer.alarms.0`.
For an organization-wide alarm, replace the index with its name. For a built-in workflow alarm,
use `workflowName.alarms.built-in.triggerType`.
