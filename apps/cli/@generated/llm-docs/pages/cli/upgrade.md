# upgrade

`stacktape upgrade` updates the Stacktape CLI to the latest published version, or to a specific version you pass as an argument. It detects how Stacktape was installed and either runs the update directly or prints the exact command for you to run. No Stacktape account or AWS credentials are needed.

## Usage

```bash
stacktape upgrade
```

Without a version argument, Stacktape compares your installed version against the latest published release using semver and exits without changes if you are already up to date.

## How it works

When an update is needed, Stacktape inspects how the CLI is installed:

- **Native installation:** Downloads the platform installer to a temporary file and runs it (`powershell` on Windows, `sh` on macOS and Linux).
- **Global package install:** Runs `npm install -g stacktape@<version>`, or the `pnpm add -g` / `bun add -g` equivalent.
- **Local project dependency:** Prints the `npm install` / `pnpm add` / `bun add` command so you update `package.json` and the lockfile explicitly.
- **Python package (`uvx`, `uv`, `pipx`, or `pip`):** Prints the `uvx stacktape@<version>` command. If you pin `stacktape` in `pyproject.toml` or a requirements file, change the version there.
- **Unknown installation method:** Prints the platform installer command to run manually.

A preview version upgrades to the newest preview, or to a stable release once one is newer.

## Flags


## CLI Options: `stacktape upgrade`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `--new-version (positional 1)` | no | `string` | New Version — The version of Stacktape to install. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |


You can include a leading `v` in the version argument (for example `v4.0.1`).

## Examples

Upgrade to the latest version:

```bash
stacktape upgrade
```

Request a specific version, including an older one:

```bash
stacktape upgrade 4.0.1
```

## Related commands

- [`version`](/cli/version): print the installed Stacktape version.
- [`login`](/cli/login): sign in to the Stacktape Console.
- [`help`](/cli/help): display available commands and options.

## FAQ

### Does `stacktape upgrade` require an API key or AWS credentials?

No. It reads local version metadata, checks the latest published release, and runs or prints the install command.

### What happens if I'm already on the latest version?

Stacktape prints that you are already on the latest version (or already on the requested version) and exits without changing anything.

### Why does the command print a command for local installs instead of running it?

Stacktape detects five installation types: `native`, `package-global`, `package-local`, `python-package`, and `unknown`. Native and global package installs update in place. For a local dependency, run the printed command in your project to update its manifest and lockfile. For Python, the printed `uvx` command runs the requested version without changing a project pin.

### Can I downgrade or pin a specific Stacktape version?

Yes. `stacktape upgrade 4.0.1` targets that version even if it's older. For local, Python, or unrecognized installations, follow the printed instructions to make the change.
