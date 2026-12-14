# NamedScriptLifecycleHook API Reference

## TypeScript definition

```typescript
type NamedScriptLifecycleHook = {
  /** Script Name */
  scriptName: string;
  /** What happens when the script fails. */
  onFailure?: "continue" | "fail";
  /** Skip this hook in CI/CD environments (GitHub Actions, GitLab CI, and similar systems). */
  skipOnCI?: boolean;
  /** Skip this hook when running locally; only run in CI/CD. */
  skipOnLocal?: boolean;
};
```

## Property: `scriptName`

- Required: yes
- Type: `string`

Script Name

The name of the script to execute. The script must be defined in the `scripts` section of your configuration.

## Property: `onFailure`

- Required: no
- Type: `string: "continue" | "fail"`
- Default: `fail`

What happens when the script fails.

`fail`: the command stops and exits with an error, and the hooks listed after this one don't run. When an
`afterDeploy` hook fails, the deployment has already finished and stays live. The command still exits with an
error, so a CI job fails.
`continue`: the failure is printed as a warning and the command carries on.

Use `continue` for work that must not fail a deploy, such as sending a notification.

## Property: `skipOnCI`

- Required: no
- Type: `boolean`
- Default: `false`

Skip this hook in CI/CD environments (GitHub Actions, GitLab CI, and similar systems).

Useful for hooks that only make sense locally (e.g., opening a browser, interactive prompts).

## Property: `skipOnLocal`

- Required: no
- Type: `boolean`
- Default: `false`

Skip this hook when running locally; only run in CI/CD.

Useful for CI-only tasks (e.g., uploading test reports, notifying Slack).
