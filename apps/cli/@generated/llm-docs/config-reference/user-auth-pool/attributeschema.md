# AttributeSchema API Reference

Resource type: `user-auth-pool`

## TypeScript definition

```typescript
type AttributeSchema = {
  /** Attribute data type

The value type stored for this attribute (`String`, `Number`, etc.).
This is passed to Cognito's `AttributeDataType`. */
  attributeDataType?: string;
  /** Developer-only attribute

If true, the attribute is only readable/writable by privileged backend code and not exposed to end users directly. */
  developerOnlyAttribute?: boolean;
  /** Mutable after sign-up

Controls whether the attribute can be changed after it has been initially set. */
  mutable?: boolean;
  /** Attribute name

The logical name of the attribute as it appears on the user (for example `given_name`, `plan`, or `tenantId`). */
  name?: string;
  /** Maximum numeric value */
  numberMaxValue?: number;
  /** Minimum numeric value */
  numberMinValue?: number;
  /** Required at sign-up

If true, users must supply this attribute when creating an account. */
  required?: boolean;
  /** Maximum string length */
  stringMaxLength?: number;
  /** Minimum string length */
  stringMinLength?: number;
};
```

## Property: `attributeDataType`

- Required: no
- Type: `string`

Attribute data type

The value type stored for this attribute (`String`, `Number`, etc.).
This is passed to Cognito's `AttributeDataType`.

## Property: `developerOnlyAttribute`

- Required: no
- Type: `boolean`

Developer-only attribute

If true, the attribute is only readable/writable by privileged backend code and not exposed to end users directly.

## Property: `mutable`

- Required: no
- Type: `boolean`

Mutable after sign-up

Controls whether the attribute can be changed after it has been initially set.

## Property: `name`

- Required: no
- Type: `string`

Attribute name

The logical name of the attribute as it appears on the user (for example `given_name`, `plan`, or `tenantId`).

## Property: `numberMaxValue`

- Required: no
- Type: `number`

Maximum numeric value

## Property: `numberMinValue`

- Required: no
- Type: `number`

Minimum numeric value

## Property: `required`

- Required: no
- Type: `boolean`

Required at sign-up

If true, users must supply this attribute when creating an account.

## Property: `stringMaxLength`

- Required: no
- Type: `number`

Maximum string length

## Property: `stringMinLength`

- Required: no
- Type: `number`

Minimum string length
