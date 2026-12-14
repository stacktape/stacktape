# PasswordPolicy API Reference

Resource type: `user-auth-pool`

## TypeScript definition

```typescript
type PasswordPolicy = {
  /** Minimum password length

The fewest characters a password can have. Longer passwords are generally more secure. */
  minimumLength?: number;
  /** Require at least one lowercase letter */
  requireLowercase?: boolean;
  /** Require at least one number */
  requireNumbers?: boolean;
  /** Require at least one symbol

Symbols are non‑alphanumeric characters such as `!`, `@`, or `#`. */
  requireSymbols?: boolean;
  /** Require at least one uppercase letter */
  requireUppercase?: boolean;
  /** Temporary password validity (days)

How long a temporary password issued to a new user is valid before it must be changed on first sign‑in. */
  temporaryPasswordValidityDays?: number;
};
```

## Property: `minimumLength`

- Required: no
- Type: `number`

Minimum password length

The fewest characters a password can have. Longer passwords are generally more secure.

## Property: `requireLowercase`

- Required: no
- Type: `boolean`

Require at least one lowercase letter

## Property: `requireNumbers`

- Required: no
- Type: `boolean`

Require at least one number

## Property: `requireSymbols`

- Required: no
- Type: `boolean`

Require at least one symbol

Symbols are non‑alphanumeric characters such as `!`, `@`, or `#`.

## Property: `requireUppercase`

- Required: no
- Type: `boolean`

Require at least one uppercase letter

## Property: `temporaryPasswordValidityDays`

- Required: no
- Type: `number`

Temporary password validity (days)

How long a temporary password issued to a new user is valid before it must be changed on first sign‑in.
