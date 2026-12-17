# Organizations, Projects, and Stages

The Stacktape Console organizes your infrastructure into three levels:

1. **Organization**: owns projects, connected AWS accounts, team members, billing, and organization-wide runner setup commands.
2. **Project**: one application, usually mapped 1:1 to a Git repository.
3. **Stage**: one deployed instance of a project (`production`, `staging`, `dev`, or PR previews), backed by its own CloudFormation stack.

A stage can go to any AWS account of the organization, so production can have its own:


> Picture: The project acme-shop has three stages. staging and the pull request preview pr-142 are in the AWS account dev, and production is in the AWS account production. Every stage is its own CloudFormation stack.


Switching organizations changes the projects, AWS accounts, costs, alarms, API keys, and members you see; your personal [Account settings](/stacktape-console/account-settings) follow you across organizations.

Stages keep separate application resources unless you share them explicitly (non-production stages in the same account and region usually share a VPC; see [Are stages fully isolated from each other?](/configuration/stages-and-environments#are-stages-fully-isolated-from-each-other)). Most projects share one `stacktape.ts` across all stages and use `isProd` for production sizing.

## Creating projects and stages

### In the Console

- **New project**: open **Projects** (`/projects`) and click **New project** (`/create-new-project`). Follow the steps to start from your repository or a starter; the project opens automatically once its first deploy starts.
- **New stage**: open a project and click **New stage** (desktop) to add a stage and deploy from Git or copy the CLI command. For a project with no Git repository connected yet, click **Connect** beside **No Git repository** in the project header (requires `projects:update-settings`).
- **Redeploy a stage**: open the stage and click **Deploy stage** (requires a connected repository and a prior Git deploy). Pick **Deploy latest commit** or redeploy the previous Git commit, then click **Deploy** to watch build runner logs live.


### From the CLI

```bash
stacktape init
stacktape deploy --project my-app --stage production --region eu-west-1
```

You can also manage projects and organizations from the terminal with [`stacktape project create`](/cli/project-create), [`stacktape project delete`](/cli/project-delete), and [`stacktape org create`](/cli/org-create) / [`list`](/cli/org-list) / [`delete`](/cli/org-delete).

## Navigating projects, stages, and runners

- **Projects list (`/projects`)**: search by project name or repository URL, filter by stage status tab, and star projects to pin them to the top. Problem stages sort first; the URL stores your search and status filter so you can share views.
- **Stage row**: orders `production` and `staging` first, followed by other deployed stages, PR previews, dev stacks, and undeployed stages. Switching stages keeps your active tab (for example production Costs → staging Costs).
- **Project settings** (gear icon next to the project name, requires `projects:update-settings`):
  - **Configure Git deployments** (when a repo is connected) → [GitOps with Console](/ci-cd-and-gitops/gitops-with-console)
  - **Manage runner** → opens the project's runner on **Runners** (`/runners`, under **Configuration**)
  - **Delete project** (also requires `projects:delete`)
- **Build runners (`/runners`)**: click **Setup commands** (`org:manage-runner-settings`, Owners and Admins) to set commands that run before every project's build; open a runner's **Settings** tab for per-project instance size, cache limit, idle timeout, setup commands, and GitHub Actions settings. See [Build runners](/ci-cd-and-gitops/build-runners).

## Deleting a stage or project

- **Delete a deployed stage**: open the stage's **Settings** tab (`/projects/{project}/{stage}/settings`) and click **Delete stage** (Git-connected projects) or **Show terminal command** (non-Git projects). From the CLI, run [`stacktape delete`](/cli/delete).
- **Remove an undeployed stage**: open its actions menu and click **Remove stage**. This removes only the Console record (check failed deploy logs first if you still need them); AWS resources are untouched.
- **Delete a project**: click the project settings gear icon → **Delete project**.


> **Warning:** Deleting a project in the Console while it still has deployed stages removes it from the Console only—those stages keep running and billing in AWS. (The CLI [`stacktape project delete`](/cli/project-delete) refuses while deployed stages exist.)


## Permissions

| Permission | Controls |
|---|---|
| `projects:create` | Create projects (Owners, Admins) |
| `projects:delete` | Delete projects (Owners, Admins) |
| `projects:update-settings` | Project settings menu (Git deployments, runner config) |
| `deployments:deploy` | Create and redeploy stages |
| `deployments:delete-non-production` | Delete non-production stages; **Remove stage** for undeployed stages |
| `deployments:delete-production` | Delete production stages (Owners, Admins) |
| `org:manage-runner-settings` | Organization-wide runner **Setup commands** (Owners, Admins) |

Owners and Admins can scope Developers and Viewers to specific projects and AWS accounts on [Members](/stacktape-console/team-and-access-control).

## Troubleshooting

- **Active stage shows $0 cost**: AWS Cost and Usage Reports deliver a few times per day and can take up to 24 hours after a new deploy.
- **First deployment failed**: click **View deploy log** for runner deploys (or check terminal output). If no stack exists, **Remove stage** clears the failed attempts since the last deletion while keeping earlier history.

## FAQ

### What is the difference between a project and a stage?

A project is one application (usually one Git repository). A stage is an isolated deployment of that project (`production`, `staging`, `dev`) with its own CloudFormation stack and AWS resources.

### Should I use one config per project or one per stage?

Use one `stacktape.ts` per project and branch on stage name for differences like smaller dev databases (see [Stages and environments](/configuration/stages-and-environments)). Pass `--config` to [`stacktape deploy`](/cli/deploy) only if stages need completely different configs.

### When should I create multiple organizations?

Create separate organizations when you need hard boundaries between clients, billing entities, or teams. Within one company, a single organization with per-project and per-account access on [Members](/stacktape-console/team-and-access-control) is simpler.

## Related features

- [Team and access control](/stacktape-console/team-and-access-control)
- [GitOps with Console](/ci-cd-and-gitops/gitops-with-console)
- [Build runners](/ci-cd-and-gitops/build-runners)
- [Connecting your AWS account](/stacktape-console/connecting-your-aws-account)
- [Stages and environments](/configuration/stages-and-environments)
