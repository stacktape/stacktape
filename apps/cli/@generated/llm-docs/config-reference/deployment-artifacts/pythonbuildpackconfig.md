# PythonBuildpackConfig API Reference

Python options of the Lambda buildpack.

## TypeScript definition

```typescript
type PythonBuildpackConfig = {
  /** The path to your project's dependency file. */
  packageManagerFile?: string;
  /** Only include these dependency groups from `pyproject.toml`. */
  uvOnlyGroups?: Array<string>;
  /** Optional dependency extras to include from `pyproject.toml`. */
  uvOptionalDependencies?: Array<string>;
  /** Dependency groups to include from `pyproject.toml`. */
  uvWithGroups?: Array<string>;
  /** Dependency groups to exclude from `pyproject.toml`. */
  uvWithoutGroups?: Array<string>;
};
```

## Property: `packageManagerFile`

- Required: no
- Type: `string`

The path to your project's dependency file.

This can be a `requirements.txt`, `Pipfile`, `pyproject.toml`, or `uv.lock` file. When both
`pyproject.toml` and `uv.lock` exist, Stacktape uses the lock file by default.

## Property: `uvOnlyGroups`

- Required: no
- Type: `Array<string>`

Only include these dependency groups from `pyproject.toml`.

Each value is passed to `uv pip compile` as `--only-group <name>`.
This omits the project dependencies and default groups, matching `uv` behavior.

## Property: `uvOptionalDependencies`

- Required: no
- Type: `Array<string>`

Optional dependency extras to include from `pyproject.toml`.

Each value is passed to `uv pip compile` as `--extra <name>`.

## Property: `uvWithGroups`

- Required: no
- Type: `Array<string>`

Dependency groups to include from `pyproject.toml`.

Each value is passed to `uv pip compile` as `--group <name>`.

## Property: `uvWithoutGroups`

- Required: no
- Type: `Array<string>`

Dependency groups to exclude from `pyproject.toml`.

Each value is passed to `uv pip compile` as `--no-group <name>`.
