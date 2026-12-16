# defaults set

`stacktape defaults set` saves per-user defaults for flags such as `--region`, `--stage`, and `--aws-account` across projects so you can omit them on commands like [`deploy`](/cli/deploy), [`delete`](/cli/delete), and [`logs`](/cli/logs).

## Usage

Run without arguments for the interactive walkthrough:

```bash
stacktape defaults set
```

Set a single value without touching other defaults (passing only a key fails with `CLI_DEFAULT_VALUE_REQUIRED`):

```bash
stacktape defaults set region eu-west-1
```

In the interactive walkthrough (which overwrites saved defaults; check [`defaults list`](/cli/defaults-list) first):

- **Leave a field blank** to omit it from saved settings (can clear an existing value).
- **Enter a value** to update it.
- **Enter a single space** to reset to the built-in default.

API key input is masked (`<< not-set >>` when unset; keys longer than 4 characters display only the last 4).

## Configurable defaults

`defaults set <key> <value>` accepts either the CLI key or internal key name:

### CLI argument defaults

| Key (internal name) | Built-in default | Description |
|---|---|---|
| `region` | unset | Default AWS region (`--region`) |
| `stage` | unset | Default stage name (`--stage`) |
| `project` (`projectName`) | unset | Default project name (`--project`) |
| `aws-account` (`awsAccount`) | unset | Default Console-connected AWS account (`--aws-account`) |
| `profile` | `default` | Default local AWS credentials profile (`--profile`) |

### Other defaults

| Key (internal name) | Built-in default | Description |
|---|---|---|
| `api-key` (`apiKey`) | unset | Legacy API key setting (use [`login`](/cli/login) instead) |
| `executable-python` (`executablePython`) | `python` | Python executable path |
| `executable-javascript` (`executableJavascript`) | `node` | Node.js executable path |

Most setups only need `region`, `stage`, and optionally `aws-account`.

## How defaults interact with CLI flags

Explicit flags override saved defaults for that command only without modifying stored settings:

```bash
stacktape deploy --region us-east-1 --stage production
```

Defaults are stored in `~/.stacktape/persisted-state.json` (printed after saving). Keep the file private because it can contain your API key.

## Examples

Configure defaults interactively:

```bash
stacktape defaults set
```

Inspect currently saved defaults:

```bash
stacktape defaults list
```

## Flags reference


## CLI Options: `stacktape defaults set`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--key (positional 1)` | no | `string` | Default setting to update: region, stage, profile, project, aws-account, api-key, executable-python or executable-javascript. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--value (positional 2)` | no | `string` | New value for the selected default setting. | - |


## Related commands

- [`defaults list`](/cli/defaults-list): print currently configured defaults.
- [`login`](/cli/login): sign in to Stacktape Console.
- [`deploy`](/cli/deploy): deploy a stack using your configured defaults.

## FAQ

### How do I clear a single configured default?

Run `stacktape defaults set` interactively and enter a single space for the setting you want to reset, re-entering any other saved values you want to keep.

### Can I set defaults per project, or only globally?

CLI defaults apply globally for your local user. For project-specific `projectName` and `region`, declare them in your `stacktape.ts` config instead and pass `--stage` when switching environments.
