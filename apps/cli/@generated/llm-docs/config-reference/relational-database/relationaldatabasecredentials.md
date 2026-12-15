# RelationalDatabaseCredentials API Reference

Resource type: `relational-database`

## TypeScript definition

```typescript
type RelationalDatabaseCredentials = {
  /** Admin password. Avoid special characters: `[]{}(),;?*=!@`. */
  masterUserPassword: string;
  /** Admin username. Avoid special characters: `[]{}(),;?*=!@`. */
  masterUserName?: string;
};
```

## Property: `masterUserPassword`

- Required: yes
- Type: `string`

Admin password. Avoid special characters: `[]{}(),;?*=!@`.

Use `$Secret()` to store it securely instead of hardcoding.

## Property: `masterUserName`

- Required: no
- Type: `string`
- Default: `db_master_user`

Admin username. Avoid special characters: `[]{}(),;?*=!@`.

**Warning:** Changing this after creation **replaces the database and deletes all data**.
