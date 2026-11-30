# Stacktape

**Deploy your app to your own AWS account, without writing CloudFormation or hiring a DevOps team.**

Stacktape is an open-source CLI (MIT). It reads your repository, proposes the AWS setup your app needs, shows what it
will cost and deploys it with your own AWS credentials. You get one config file you own and can change by hand. No
Stacktape account is needed to deploy.

[Website](https://stacktape.com) · [Docs](https://docs.stacktape.com) · [GitHub](https://github.com/stacktape/stacktape)

This package installs the Stacktape CLI for Python users. You don't need Node.js.

## Get started

Run this in your project directory:

```sh
uvx stacktape init
```

It opens a wizard in your browser. You review the proposed resources and their estimated monthly AWS cost, then deploy.

To pin the CLI version in your project, add it as a development dependency:

```sh
uv add --dev stacktape
uv run stacktape deploy --project my-api --stage dev --region eu-west-1
```

`pipx run stacktape` and `pip install stacktape` work too.

## How this package works

The package contains a small launcher, not the CLI itself. The first time you run `stacktape`, the launcher downloads
the CLI build for your operating system from the [GitHub release](https://github.com/stacktape/stacktape/releases) of
the same version. It checks the download against the SHA-256 checksums shipped in this package and keeps it in
`~/.stacktape/pypi/<version>/<platform>`. Later runs start it directly.

Prerelease versions such as `4.1.0rc1` match the CLI's `4.1.0-preview.1` releases.

## Help

- [Documentation](https://docs.stacktape.com)
- [Issues](https://github.com/stacktape/stacktape/issues)
- support@stacktape.com
