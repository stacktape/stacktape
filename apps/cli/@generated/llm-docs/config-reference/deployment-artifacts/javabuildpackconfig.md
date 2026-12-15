# JavaBuildpackConfig API Reference

Java options of the Lambda buildpack.

## TypeScript definition

```typescript
type JavaBuildpackConfig = {
  /** The path to your project's build file (`pom.xml` for Maven or `build.gradle` for Gradle). */
  packageManagerFile?: string;
  /** Specifies whether to use Maven instead of Gradle. */
  useMaven?: boolean;
};
```

## Property: `packageManagerFile`

- Required: no
- Type: `string`

The path to your project's build file (`pom.xml` for Maven or `build.gradle` for Gradle).

## Property: `useMaven`

- Required: no
- Type: `boolean`

Specifies whether to use Maven instead of Gradle.

By default, Stacktape uses Maven when the project's nearest build file is a `pom.xml`, and Gradle otherwise.
