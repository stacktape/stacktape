# MongoDbAtlasProvider API Reference

## TypeScript definition

```typescript
import type { MongoDbAtlasAccessibility } from 'stacktape';

type MongoDbAtlasProvider = {
  /** Network connectivity settings for all MongoDB Atlas clusters in this stack. */
  accessibility?: MongoDbAtlasAccessibility;
  /** Your MongoDB Atlas Organization ID. */
  organizationId?: string;
  /** Your MongoDB Atlas private API key. Store as `$Secret()` for security. */
  privateKey?: string;
  /** Your MongoDB Atlas public API key. */
  publicKey?: string;
};
```

## Property: `accessibility`

- Required: no
- Type: `MongoDbAtlasAccessibility`

Network connectivity settings for all MongoDB Atlas clusters in this stack.

Stacktape auto-creates a MongoDB Atlas Project for your clusters. These accessibility settings
apply at the project level — all clusters in the stack share the same network config.

## Property: `organizationId`

- Required: no
- Type: `string`

Your MongoDB Atlas Organization ID.

Found in the MongoDB Atlas console under Organization Settings.

## Property: `privateKey`

- Required: no
- Type: `string`

Your MongoDB Atlas private API key. Store as `$Secret()` for security.

Create API keys in the MongoDB Atlas console under Organization Settings > API Keys.

## Property: `publicKey`

- Required: no
- Type: `string`

Your MongoDB Atlas public API key.

Create API keys in the MongoDB Atlas console under Organization Settings > API Keys.
