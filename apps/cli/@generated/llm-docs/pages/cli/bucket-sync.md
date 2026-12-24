# bucket sync

`stacktape bucket sync` mirrors a local directory into an S3 bucket and deletes bucket objects that no longer exist locally. Target either a bucket resource in your deployed stack or any S3 bucket by ID.


> **Warning:** This is a one-way mirror, not an additive upload: objects in the bucket that are not in the local directory are deleted.


## Usage

**From your Stacktape config:** pass `<resource-name>` and `--stage`. Stacktape resolves the bucket and uses `directoryUpload.directoryPath`, `excludeFilesPatterns`, `fileOptions`, `headersPreset`, and `disableS3TransferAcceleration` from your config:

```bash
stacktape bucket sync myHostingBucket --stage production --region eu-west-1
```

**By bucket ID directly:** pass `--bucket-id` and `--source-path` (no config file needed; cannot be combined with `--stage` or `<resource-name>`):

```bash
stacktape bucket sync --bucket-id my-app-assets-bucket --source-path ./dist --region eu-west-1
```

## Argument reference


## CLI Options: `stacktape bucket sync`

| Option | Required | Type | Description | Values |
| --- | --- | --- | --- | --- |
| `-r, --region` | yes | `string` | AWS Region — The AWS region for the operation. For a list of available regions, see the [AWS documentation](https://docs.aws.amazon.com/general/latest/gr/rande.html). For commands such as `deploy`, this flag overrides the project's configured region. If you omit it, Stacktape checks the project's config, `AWS_DEFAULT_REGION`, the default saved with `defaults set`, then the AWS profile. | `us-east-2`, `us-east-1`, `us-west-1`, `us-west-2`, `ap-east-1`, `ap-south-1`, `ap-northeast-3`, `ap-northeast-2`, `ap-southeast-1`, `ap-southeast-2`, `ap-northeast-1`, `ca-central-1`, `eu-central-1`, `eu-west-1`, `eu-west-2`, `eu-west-3`, `eu-north-1`, `me-south-1`, `sa-east-1`, `af-south-1`, `eu-south-1` |
| `--aws-account` | no | `string` | AWS Account — The name of the AWS account to use for the operation. The account must first be connected in the [Stacktape Console](https://console.stacktape.com/aws-accounts). Without it, the account is chosen by `--profile`, `AWS_PROFILE` or AWS credentials in environment variables, then by your saved default, then by your organization's only connected account. `--aws-account` takes precedence over all of them, but AWS credentials in environment variables must then belong to that account. | - |
| `--bucket-id` | no | `string` | Bucket ID — The identifier of the destination bucket (either the AWS physical resource ID or the bucket name). | - |
| `-c, --config` | no | `string` | Config File Path — The path to your Stacktape configuration file, relative to the current working directory. Without it, Stacktape uses the one `stacktape.ts`, `stacktape.yml`, `stacktape.yaml` or `stacktape.js` in the working directory. When there are several, the command stops and asks you to choose one with this option. | - |
| `--cwd` | no | `string` | Current Working Directory — The working directory for the operation. All file paths in your configuration will be resolved relative to this directory. By default, this is the directory containing the configuration file. | - |
| `--headers-preset` | no | `string` | Headers Preset — Configures HTTP headers of uploaded files based on a selected preset. • `static-website`: Caches all content on the CDN. Browsers revalidate everything except scripts, styles and fonts in framework folders such as `_astro/` and `_nuxt/`. • `gatsby-static-website`: Optimized for static websites built with Gatsby. • `single-page-app`: Optimized for Single-Page Applications. Browsers revalidate HTML and keep `static/**` and scripts, styles and fonts in framework folders for a year. Other files get no cache header. • `astro-static-website`: Optimized for Astro static sites. `_astro/**` assets are immutable. • `sveltekit-static-website`: Optimized for SvelteKit static sites. `_app/immutable/**` assets are immutable. • `nuxt-static-website`: Optimized for Nuxt static sites. `_nuxt/**` assets are immutable, except `_nuxt/builds/**`. | `static-website`, `gatsby-static-website`, `single-page-app`, `astro-static-website`, `sveltekit-static-website`, `nuxt-static-website` |
| `-h, --help` | no | `string` | Show Help — If provided, the command will not execute and will instead print help information. | - |
| `--invalidate-cdn-cache` | no | `boolean` | Invalidate CDN Cache — If `true`, invalidates the cache of the CDN connected to the bucket. | - |
| `--log-level` | no | `string` | Log Level — The level of logs to print to the console. • `info`: Basic information about the operation. • `error`: Only errors. • `debug`: Detailed information for debugging. | `info`, `debug`, `error` |
| `-p, --profile` | no | `string` | AWS Profile — The AWS profile to use for the command. You can manage profiles using the `aws-profile:*` commands and set a default profile with `defaults set`. For commands that use a connected AWS account, `--profile` (or `AWS_PROFILE`) selects the connected account the profile belongs to, unless `--aws-account` is set. The command fails if that account is not connected. | - |
| `--project` | no | `string` | Project Name — The name of the Stacktape project for this operation. Commands that target a stack take it from `projectName` in the project's config when the flag is absent. | - |
| `--quiet` | no | `boolean` | Quiet — Hide progress, banners, success messages and hints. Command output, warnings and errors are still printed. | - |
| `--resource-name (positional 1)` | no | `string` | Resource Name — The name of the resource as defined in your Stacktape configuration. | - |
| `--source-path` | no | `string` | Source Path — The path to the directory to synchronize with the bucket. This can be an absolute path or relative to the current working directory. | - |
| `-s, --stage` | no | `string` | Stage — The stage for the operation (e.g., `production`, `staging`, `dev-john`). You can set a default stage using the `defaults set` command. Stage names use lowercase letters, numbers and dashes, with at least 2 characters. The project name, a dash and the stage form the CloudFormation stack name, which can have at most 128 characters. Stacktape shortens an AWS resource name that would be too long and adds a hash. | - |


## Important flags

### `--invalidate-cdn-cache`

Invalidates `/*` on CloudFront distributions connected to the bucket (propagation takes a few seconds):

```bash
stacktape bucket sync website --stage production --region eu-west-1 --invalidate-cdn-cache
```

### `--headers-preset`

Applies HTTP cache headers to uploaded files (overrides `directoryUpload.headersPreset` in config mode):

| Preset | Behavior |
|--------|----------|
| `static-website` | Browsers revalidate every request, except for scripts, styles, and fonts in framework folders such as `_astro/` and `_nuxt/`; shared caches keep files for a year. |
| `single-page-app` | Browsers revalidate HTML; files under `static/` and scripts, styles, and fonts in framework folders are immutable for a year. Other files get no cache header. |
| `gatsby-static-website` | Browsers revalidate HTML and page data; files under `static/` are immutable for a year. |
| `astro-static-website` | `_astro/**` assets marked immutable. |
| `sveltekit-static-website` | `_app/immutable/**` assets marked immutable. |
| `nuxt-static-website` | `_nuxt/**` assets marked immutable, except `_nuxt/builds/**`. |

```bash
stacktape bucket sync --bucket-id my-spa-bucket --source-path ./build --region us-east-1 --headers-preset single-page-app
```

### `--source-path`

Local directory to mirror (valid only with `--bucket-id`; passing it without `--bucket-id` fails with `CLI_BUCKET_SYNC_INPUT_INVALID`). In config mode, the directory always comes from `directoryUpload.directoryPath`.

### `<resource-name>`

Bucket resource key from your Stacktape config, used with `--stage` to load the bucket and its `directoryUpload` settings.

## Examples

Sync a React SPA build folder and invalidate its CDN cache:

```bash
stacktape bucket sync frontend --stage prod --region eu-west-1 --invalidate-cdn-cache
```

Sync directly to an S3 bucket with the Astro preset (`excludeFilesPatterns` and `fileOptions` apply only in config mode):

```bash
stacktape bucket sync --bucket-id my-astro-site-bucket --source-path ./dist --region us-east-1 --headers-preset astro-static-website
```

Sync using a specific local AWS profile:

```bash
stacktape bucket sync assets --stage staging --region eu-central-1 --profile my-aws-profile
```

## Related commands

- [`deploy`](/cli/deploy): deploys the stack and runs each bucket's `directoryUpload`.
- [`delete`](/cli/delete): deletes the stack and its resources.
- [`diff`](/cli/diff): previews stack changes before deploying.
