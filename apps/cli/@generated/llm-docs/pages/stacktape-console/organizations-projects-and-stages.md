# Organizations, Projects, and Stages

The Stacktape Console organizes work into three levels: **organizations** contain **projects**, and **projects** contain **stages**. A project represents one application (typically one Git repository). A stage is a separate deployment of that project (such as `production`, `staging`, or `dev`), with its own application resources.

## How the hierarchy works

1. **Organization**: groups projects, connected AWS accounts, team members, billing, and shared settings.
2. **Project**: one application, usually mapped 1:1 to a Git repository.
3. **Stage**: one deployed instance of that project (`production`, `staging`, `dev`, or preview stages).

### Organizations

Switching organizations changes which projects, AWS accounts, costs, alarms, API keys, and team members you see. Your personal [account settings](/stacktape-console/account-settings) apply across organizations.

An organization's setup commands run before every deployment on a build runner, for every project. Manage organizations from the CLI with [`stacktape org create`](/cli/org-create), [`stacktape org list`](/cli/org-list), and [`stacktape org delete`](/cli/org-delete).

### Projects

The **Projects** page lists the projects you can access in the selected organization. On desktop, each row shows the project name and connected Git repository, stage status and pull-request previews, errors, last deployment activity, and this month's cost. The URL includes your search and status filter, so you can share a filtered list.

### Stages

A stage is a deployment environment with its own CloudFormation stack. Stages have separate application resources unless you explicitly share them. Non-production stages in the same AWS account and region usually share a VPC, and IAM credentials with account-wide permissions can reach every stage. See [Are stages fully isolated from each other?](/configuration/stages-and-environments#are-stages-fully-isolated-from-each-other).

Most projects use one `stacktape.ts` across all stages and vary sizing or settings by stage name (see [Stages and environments](/configuration/stages-and-environments)).

## Getting started

### Step 1 — Create a project

Run [`stacktape init`](/cli/init) in your repository. When you deploy through a connected account, the project appears in the Console. **New project** in the Console shows the CLI commands and opens the project once its first deployment starts.

You can also create an empty project with [`stacktape project create`](/cli/project-create).

### Step 2 — Create a stage

For an empty project, choose the first stage's name and region on the project page and run the command it shows. To add another stage, click **New stage** on desktop. With a connected repository, you can deploy from Git.

### Step 3 — Deploy

Deploy from the terminal with [`stacktape deploy`](/cli/deploy) or automatically on Git push with [GitOps](/ci-cd-and-gitops/gitops-with-console):

```bash
stacktape deploy --project my-app --stage production --region eu-west-1
```

The stage overview (`/projects/{project}/{stage}/overview`) updates automatically while a deployment runs.

## Common tasks

### Filtering and finding projects

Search by project name or repository URL, or click a status tab to filter by stage health. Star a project to pin it to the top. By default, projects with problems come first within each group, with the most recent activity first for each status.

### Viewing stage details

The stage row starts with production and staging, followed by other deployed stages, pull-request previews, dev-mode stacks, and stages that haven't deployed yet. The open stage stays visible even when the others move into the overflow menu.

Switching between deployed stages keeps the current tab open when possible. For example, if you're looking at production costs, selecting staging opens staging costs.

### Configuring build runners

The **Runners** page lists the build runner of each project. Its **Setup commands** button opens the commands that every project's deployments run before building; Owners and Admins (`org:manage-runner-settings`) edit them there. Each runner's **Settings** tab holds the project's own instance size, build cache limit, idle behavior, setup commands, and GitHub Actions settings.

See [Build runners](/ci-cd-and-gitops/build-runners) for runner lifecycle, sizing, and caching.

### Configuring project settings

From the project view, click the gear icon next to the project name (visible to users with `projects:update-settings`):

| Setting | When visible | What it does |
|---|---|---|
| **Configure Git deployments** | Git repository connected | Opens the project's [Git deployments](/ci-cd-and-gitops/gitops-with-console) configuration |
| **Manage runner** | Always | Opens the project's runner settings on `/runners` (including [GitHub Actions runner](/ci-cd-and-gitops/self-hosted-github-actions-runners) config) |
| **Delete project** | User also has `projects:delete` | Removes the project from the organization |

### Redeploying a stage

With a connected repository and a previous deploy from Git, click **Deploy stage**. The dialog defaults to the latest commit on the branch. To rerun the previous Git deploy, select its commit instead. Click **Deploy** to confirm. Once the deploy starts, the Console opens the [build runner](/ci-cd-and-gitops/build-runners) logs.

### Deleting a stage or project

Delete a deployed stage with [`stacktape delete`](/cli/delete). In the Console, open the stage's **Settings** and choose **Delete stage** for a Git-connected project or **Show terminal command** for a project without Git.

To delete a project in the Console, open the project settings menu (requires `projects:update-settings`) and select **Delete project** (requires `projects:delete`). If the project still has deployed stages, you have to type the project name to confirm. Those stages disappear from the Console but keep running and incurring charges in AWS.

You can also delete a project from the CLI with [`stacktape project delete`](/cli/project-delete), for example to clean up test projects. Unlike the Console, it refuses while the project still has deployed stages and prints the `stacktape delete` commands for them.

For a stage that never deployed, open its actions menu and choose **Remove stage**. This only removes the Console record. If the first deployment failed, check the logs before removing the stage because you'll lose that deployment history.

## Access control

| Permission | Controls |
|---|---|
| `projects:create` | Creating new projects (Owners and Admins) |
| `projects:delete` | Deleting a project (Owners and Admins; inside the settings menu) |
| `projects:update-settings` | Project settings menu (Git deployments, runner config) |
| `deployments:deploy` | Creating and redeploying stages |
| `deployments:delete-non-production` | Deleting non-production stages and showing **Remove stage** for undeployed stages |
| `deployments:delete-production` | Deleting production stages (Owners and Admins) |
| `org:manage-runner-settings` | Editing organization-wide runner setup commands (Owners and Admins) |

Owners and Admins can limit Developers and Viewers to specific projects and AWS accounts. See [Team and access control](/stacktape-console/team-and-access-control).

## Troubleshooting

### Failed first deployment

For a runner deployment, choose **View deploy log**. For a terminal deployment, check the output in your terminal. If there's no deployed stack, **Remove stage** clears the failed attempts since the last successful deletion. Earlier history stays in the Console.

### Stages that haven't been deployed

Open a saved stage to finish setting it up, or choose **Remove stage** from its actions menu. Removing a stage that never deployed leaves AWS resources untouched.

### Cost shows $0 for active stage

Cost data comes from AWS Cost and Usage Reports, which AWS delivers a few times a day and can take up to 24 hours after a new deploy to appear.

### Git repository not connected

A project created by a CLI deploy has no repository until you connect one. If you have `projects:update-settings`, click **Connect** beside **No Git repository** to choose a repository from your connected Git providers. Accepting the CLI's offer to deploy on push after a deploy connects the repository as well. Once connected, the project settings dropdown includes **Configure Git deployments**. Without a repository, new stages are deployed from the CLI.

## FAQ

### What is the difference between a project and a stage in Stacktape?

A project is an application (usually one Git repository). A stage is an isolated deployment of that project (`production`, `staging`, `dev`) with its own AWS resources.

### Should I use one configuration per project or one per stage?

Share one `stacktape.ts` across stages and branch on stage name for differences like smaller dev databases. If stages need different sets of resources, you can also pass a separate file with [`stacktape deploy --config`](/cli/deploy). See [Stages and environments](/configuration/stages-and-environments).

### Why does my active stage show $0 cost?

AWS Cost and Usage Reports can take up to a day to include a newly deployed stage.

### What is the difference between a Stacktape organization and an AWS account?

An organization is a Console boundary for projects, members, roles, and billing. An AWS account is where your infrastructure runs. You connect one or more AWS accounts to an organization (see [Connecting your AWS account](/stacktape-console/connecting-your-aws-account)).

### When should I create multiple organizations?

Create separate organizations when you need hard boundaries between clients, billing entities, or teams that should not share settings or billing. If everyone works on the same company's projects, one organization with per-project and per-account access on [Members](/stacktape-console/team-and-access-control) is simpler.

## Related features

- [Team and access control](/stacktape-console/team-and-access-control): invite members, assign roles, and scope project and AWS account access
- [GitOps with Console](/ci-cd-and-gitops/gitops-with-console): auto-deploy stages on Git push
- [Stacks per Git branch](/ci-cd-and-gitops/stacks-per-git-branch-pattern): map branches and PRs to stages
- [Build runners](/ci-cd-and-gitops/build-runners): EC2 runners for Console-managed deployments
- [Connecting your AWS account](/stacktape-console/connecting-your-aws-account): connect one or more AWS accounts to deploy stages
- [Billing and subscription](/stacktape-console/billing-and-subscription): plans and organization billing
- [Stages and environments](/configuration/stages-and-environments): configure stage-specific settings in `stacktape.ts`
