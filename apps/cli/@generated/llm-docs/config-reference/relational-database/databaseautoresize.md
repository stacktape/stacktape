# DatabaseAutoResize API Reference

Resource type: `relational-database`

## TypeScript definition

```typescript
type DatabaseAutoResize = {
  /** The largest size Stacktape may move the database to, for example `db.t4g.xlarge`. */
  largest: string;
  /** The smallest size Stacktape may move the database to, for example `db.t4g.small`. */
  smallest: string;
  /** Whether a person approves each move before it happens. */
  approval?: "always" | "never" | "production";
};
```

## Property: `largest`

- Required: yes
- Type: `string`

The largest size Stacktape may move the database to, for example `db.t4g.xlarge`.

The same family as `smallest`. A larger size costs more: Stacktape moves up only when the database needs it.

## Property: `smallest`

- Required: yes
- Type: `string`

The smallest size Stacktape may move the database to, for example `db.t4g.small`.

The same family as `largest` (`db.t4g`, `db.m7g`, `db.r7g`, …). The database's `instanceSize` must be between
`smallest` and `largest`.

## Property: `approval`

- Required: no
- Type: `string: "always" | "never" | "production"`
- Default: `production`

Whether a person approves each move before it happens.

`production`: a person approves each move on a stage that is not known to be non-production. On a stage marked
non-production (`stackConfig.stageType`, the Console, or a name such as `dev` or `staging`), moves need no
approval.
`always`: a person approves every move, on every stage.
`never`: no approval, also on production.

Approve or refuse in the Stacktape Console or with `stacktape database approve`. An approval covers that one move
and, after a move down, the move back if the database gets worse. A move nobody approves before its time does not
happen; Stacktape proposes it again later.
