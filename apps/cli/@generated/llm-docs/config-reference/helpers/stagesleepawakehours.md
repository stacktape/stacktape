# StageSleepAwakeHours API Reference

## TypeScript definition

```typescript
type StageSleepAwakeHours = {
  /** When the stage wakes up, as `HH:MM` on a 24-hour clock, for example `08:00`. */
  from: string;
  /** The time zone of `from` and `to`, as an IANA name such as `Europe/Prague` or `America/New_York`. */
  timezone: string;
  /** When the stage goes to sleep, as `HH:MM` on a 24-hour clock, for example `19:00`. */
  to: string;
  /** The days the stage is awake on. Monday to Friday when omitted. */
  days?: Array<"friday" | "monday" | "saturday" | "sunday" | "thursday" | "tuesday" | "wednesday">;
};
```

## Property: `from`

- Required: yes
- Type: `string`

When the stage wakes up, as `HH:MM` on a 24-hour clock, for example `08:00`.

The stage starts waking at this time. Containers take a minute or two; a stopped database takes several
minutes. Set it early enough for the first person.

## Property: `timezone`

- Required: yes
- Type: `string`

The time zone of `from` and `to`, as an IANA name such as `Europe/Prague` or `America/New_York`.

The hours follow the clock people in that zone see, daylight saving time included. On the day the clocks go
forward, a time that does not exist takes effect that much later (`02:30` becomes `03:30`). On the day they go
back, a time that happens twice takes effect the first time.

## Property: `to`

- Required: yes
- Type: `string`

When the stage goes to sleep, as `HH:MM` on a 24-hour clock, for example `19:00`.

A time earlier than `from` is on the next day. Use `24:00` for the end of the day: `from: '00:00'` with
`to: '24:00'` keeps the stage awake for the whole of each listed day.

## Property: `days`

- Required: no
- Type: `Array<string: "friday" | "monday" | "saturday" | "sunday" | "thursday" | "tuesday" | "wednesday">`
- Default: `["monday","tuesday","wednesday","thursday","friday"]`

The days the stage is awake on. Monday to Friday when omitted.

A day is the day the awake hours start on. With `from: '22:00'` and `to: '06:00'`, `friday` means Friday 22:00
to Saturday 06:00.
