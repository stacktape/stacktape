# Leaving Stacktape

Nothing has to be migrated on the day you leave. Your stacks are plain CloudFormation stacks in your AWS account and stay there untouched.

## Keep the CLI, leave the Console

1. While signed in, replace every `*.stacktape-app.com` address with your own domain, deploy, and check that traffic arrives there.
2. Remove Console-only features from your config. CLI validation names each one.
3. Run `npx stacktape logout`, remove `STACKTAPE_API_KEY` from CI, and give CI its own AWS role.
4. Deploy every stage once with your own AWS credentials, so its helper functions stop reporting to the Console.
5. Download the cost reports you want to keep from the `stacktape-cur-<connectionId>` bucket.
6. Turn off Git deployments and build runners, then disconnect your AWS account. This deletes our role and the cost report bucket.

The open-source CLI has no fee at any AWS spend. See [Use the CLI without an account](/without-an-account/overview).

## Leave Stacktape completely

Disconnect your AWS account; your stacks stay in AWS untouched. You can manage them directly in CloudFormation, or move resources to Terraform or AWS CDK in steps: set `DeletionPolicy: Retain` on a resource and update the stack, remove the resource from the stack in a second update, then import it into the new tool. Not every resource type can be imported. We haven't published a tested guide for moving to another tool, so plan it like any move between infrastructure tools. Download the deployed template from CloudFormation rather than relying on local `synth` output.

## What is specific to Stacktape

| Part | What it does | What replaces it |
| --- | --- | --- |
| Helper Lambda (`stacktapeServiceLambda`) | Does what CloudFormation can't, such as generated secrets and release commands; needed when updating or deleting the stack | Keep it until the stack is gone; its source is MIT |
| `STP_*` environment variables | Hold connection details injected by `connectTo` | Set the same names in your new tool, or update app code |
| Generated resource names and logical IDs | Identify Stacktape-created resources inside the CloudFormation template | Keep existing physical names when importing, or replace per resource |
| `stacktape.ts`/`stacktape.yml`, dev mode, and packaging | Define resources, local dev workflow, and code bundling | Your new tool's configuration, build scripts, and local setup |

## Export your data

Export the audit log as CSV or JSON (up to 50,000 rows at a time) and export metrics charts as CSV. There is no full export of an organization's Console data. Application logs, secrets, and templates are already in your AWS account. So are the cost reports of the last 30 days, until you disconnect.

## Delete your data

Disconnecting an account or deleting the organization doesn't erase its history. Ask us to [delete it](/for-ctos/what-leaves-your-aws-account#deletion).

## What is open source

The Console API and UI are proprietary, while the CLI, helper Lambda functions, packages, docs, init wizard, and VS Code extension are open source under the MIT license.
