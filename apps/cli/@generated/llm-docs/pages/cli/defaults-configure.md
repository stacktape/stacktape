# defaults set

`stacktape defaults set` saves defaults for flags such as `--region`, `--stage` and `--profile` across projects. You can then omit those flags on commands like [`deploy`](/cli/deploy), [`delete`](/cli/delete) and [`logs`](/cli/logs). You don't need to sign in.

## Usage

Run without arguments for the interactive walkthrough:

```bash
stacktape defaults set
```

To change just one setting and keep the others, use `stacktape defaults set <key> <value>`, for example `stacktape defaults set region eu-west-1`. Passing only a key fails with `CLI_DEFAULT_VALUE_REQUIRED`.

The interactive walkthrough replaces your saved defaults. It masks API key input. In the prompt description, `<< not-set >>` means the value is unset. Saved keys longer than four characters show only the last four. Keys of four characters or fewer appear in full.

- **Leave a field blank** to omit it from the saved settings. This can clear an existing value.
- **Enter a value** to update it.
- **Enter a single space** to reset the setting to its built-in default.

Run [`defaults list`](/cli/defaults-list) first if you need to check which settings to keep.

## Configurable defaults

`defaults set <key> <value>` accepts either the CLI key name or the internal key name shown below.

### CLI argument defaults

| Key (internal name) | Built-in default | Description |
|---|---|---|
| `region` | unset | Default AWS region (`--region`) |
| `profile` | `default` | Default AWS credentials profile (`--profile`) |
| `stage` | unset | Default stage name (`--stage`) |
| `project` (`projectName`) | unset | Default project name (`--project`) |
| `aws-account` (`awsAccount`) | unset | Default Console-connected AWS account (`--aws-account`) |

### Other defaults

| Key (internal name) | Built-in default | Description |
|---|---|---|
| `api-key` (`apiKey`) | unset | Legacy production API key setting. Use [`login`](/cli/login) to sign in. |
| `executable-python` (`executablePython`) | `python` | Python executable path |
| `executable-javascript` (`executableJavascript`) | `node` | Node.js executable path |

Most setups only need `region`, `stage`, and optionally `profile`. Executable paths are only needed if your binaries live outside `PATH`.

## How defaults interact with CLI flags

Defaults apply only when a command does not receive that flag explicitly. With a default region of `eu-west-1`, this command targets `us-east-1` for that run without changing the stored default:

```bash
stacktape deploy --region us-east-1 --stage production
```

## Where defaults are stored

Stacktape stores defaults in `~/.stacktape/persisted-state.json` and prints the path after saving. Keep the file private because it can contain your API key.

## Examples

Configure defaults interactively:

```bash
stacktape defaults set
```

Inspect currently saved defaults with [`defaults list`](/cli/defaults-list):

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

- [`defaults list`](/cli/defaults-list): print all currently configured defaults.
- [`login`](/cli/login): sign in to Stacktape Console.
- [`deploy`](/cli/deploy): deploy a stack using your configured defaults.

## FAQ

### Do explicit CLI flags override configured defaults?

Yes. Any explicit flag overrides the stored default for that invocation only, leaving the saved default unchanged.

### How do I clear a single configured default?

In the interactive walkthrough, enter a single space for the setting you want to reset. Re-enter any other saved values you want to keep. Leaving a field blank can remove its saved value.

### Do I need to be logged in to run defaults set?

No. `defaults set` works without a Stacktape account or API key.

### Can I set defaults per project, or only globally?

Defaults apply across all projects for your local user. For project-specific `projectName` and `region`, declare them in your `stacktape.ts` (or YAML) config file instead, and pass `--stage` per invocation when switching environments.
