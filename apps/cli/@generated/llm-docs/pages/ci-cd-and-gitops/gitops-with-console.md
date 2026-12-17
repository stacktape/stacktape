# GitOps with Console

Stacktape Console deploys a stage automatically when someone pushes to a branch, and creates an isolated preview stage for every pull request. It works with GitHub, GitLab, and Bitbucket with no pipeline files to maintain. Deployments run on a dedicated [build runner](/ci-cd-and-gitops/build-runners) in your AWS account.

In the Console, these rules are called **Git deployments**:

- **Push to a branch:** deploys a fixed stage (such as `production`) on every push to one branch.
- **Pull request opened:** deploys a `pr-<number>` preview stage for every pull request (merge request on GitLab) into one branch, redeploys on new commits, and deletes it when the pull request closes by default.


> Picture: GitHub sends a webhook to Stacktape for every push and pull request. Stacktape starts the project's build runner in your AWS account, which deploys two stages there: production from a push to main, and pr-42 from pull request 42.


## When to use

Use Git deployments for push-to-deploy and pull request previews without maintaining CI config files.

Use [custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) when you need tests, approval gates, or custom steps before deploying, or when your code lives on another Git host. You can also keep tests in your provider's CI and use branch protection so only tested code merges into a deploying branch.

## Before you start

- An organization **Owner** or **Admin** connects the Git provider once under **Configuration → Git connections**.
- **Owners**, **Admins**, and **Developers** can link a project to a repository and manage Git deployments.

## Connect your Git provider

In the Console sidebar, open **Configuration → Git connections**. Click **Connect Git provider** (or pick a provider button on an empty page).

Each connection shows one of three statuses:

| Status | What it means |
|--------|---------------|
| **Connected** | Stacktape receives pushes and can deploy. |
| **Not deploying** | GitLab or Bitbucket revoked or expired Stacktape's access. Pushes stop deploying until an Owner or Admin clicks **Reconnect**; running stages aren't affected. |
| **Needs approval** | GitHub write access for security-fix pull requests isn't approved yet. Pushes still deploy; approving the permissions in GitHub clears it. |

### GitHub

1. Choose **GitHub**, then click **Continue to GitHub** to open the Stacktape GitHub App installation page.
2. Pick the GitHub account or organization and choose which repositories Stacktape can access.
3. Authorize Stacktape to confirm the installation (Stacktape removes this temporary authorization afterwards).

One GitHub App installation connects to one Stacktape organization. Disconnecting GitHub in the Console also uninstalls the Stacktape GitHub App from that GitHub account.

### GitLab

GitLab connections work with top-level groups on `gitlab.com` that you own (repositories in subgroups are included).

1. Choose **GitLab**, click **Continue to GitLab**, sign in, and approve the `api` scope.
2. In **Choose a GitLab group**, select the group and click **Connect group**.

Runners clone repositories with a read-only group deploy token (`Stacktape read-only …`) that Stacktape rotates automatically before it expires. If the group owner revokes access, the connection shows **Not deploying** until reconnected.

### Bitbucket

Bitbucket connects through the Stacktape Forge app for Bitbucket Cloud (installed by a workspace admin).

1. Choose **Bitbucket**, click **Continue to Bitbucket**, install the app in your workspace, and approve its permissions.
2. In Bitbucket, open **Workspace settings → Forge Apps → Stacktape deployments** and click **Continue to Stacktape**.
3. Back in the Console, choose your Stacktape organization and click **Connect workspace** (requires Owner or Admin).

If the pairing link expires, repeat step 2. One Bitbucket workspace connects to one Stacktape organization. Disconnecting Bitbucket in the Console does not remove the app from Bitbucket; uninstall it in Bitbucket workspace settings if you want to revoke access there too.

### Connections from Stacktape v3

v3 GitLab token connections and legacy Bitbucket OAuth connections are removed in v4, so projects that used them stop deploying on push until reconnected with the steps above. GitHub App connections keep working. If a project still does not deploy after reconnecting, email [support@stacktape.com](mailto:support@stacktape.com).

## Link a project to its repository

Projects created from the CLI have no linked repository yet. Open the project in the Console, click **Connect** next to **No Git repository**, select the repository, and click **Connect and set up**. Deployments use the Stacktape config committed in that repository.

After the first successful `stacktape deploy` of a new stage in an interactive terminal, the CLI also offers to link the repository and create a **Push to a branch** Git deployment for your current branch.

## Create a Git deployment

1. Open the project, click the gear icon (**Project settings**) next to its name, and choose **Configure Git deployments**.
2. Click **New Git deployment** (or click **Set up** on a suggested rule if none exist yet).
3. Select **Push to a branch** or **Pull request opened**.
4. Fill in the fields:

| Field | What it does |
|-------|--------------|
| **Branch** / **Pull requests into** | Exact branch name to watch (for pull requests, the target branch they merge into). Patterns are not supported. |
| **Deploys stage** | Stage to deploy (for example `production` or `staging`). Shown only for **Push to a branch**; previews always use `pr-<number>`. |
| **Delete preview stage when the pull request closes** | Shown only for **Pull request opened** (on by default). Deletes the preview stack when the pull request closes or merges. |
| **Stacktape config** | Shown when the branch contains more than one Stacktape config file. |
| **Deploys to** | Defaults to the project's newest stage's AWS account and region. Click **Change** to pick another connected account or region. |

5. Click **Create Git deployment**.

The **Git deployments** page lists each rule with its trigger, target stage, AWS account and region, and recent deploy outcomes. You can **Edit** a rule's trigger, branch, stage, config file, or preview cleanup setting from its row menu. To deploy to a different AWS account or region, create a new rule and delete the old one.

Deleting a Git deployment stops future automatic deploys; stages it already deployed keep running. To remove a stage, open its **Settings** tab in the Console and click **Delete stage**, or run [`stacktape delete`](/cli/delete).

## What triggers a deployment

| Event | Result |
|-------|--------|
| Push to a branch with a **Push to a branch** rule | Deploys that rule's stage with the pushed commit (creates the stage if it doesn't exist). |
| Pull request opened or reopened into a watched branch | Deploys `pr-<number>`. |
| New commits pushed to that pull request | Redeploys `pr-<number>` with the latest commit. |
| Pull request merged or closed | Deletes `pr-<number>` if cleanup is enabled; otherwise the stage keeps running. |

A preview costs little while nobody looks at it: it [goes to sleep after 30 minutes without use](/ci-cd-and-gitops/stacks-per-git-branch-pattern#sleep-and-spot-for-previews) and wakes on the next visit.


> Picture: An example pull request. It opens on Monday at 9:00 and Stacktape deploys the stage pr-42. The stage is awake while people use it, asleep over lunch and overnight, and awake again on Tuesday morning. When the pull request is merged on Tuesday at 13:00, Stacktape deletes pr-42 and production gets the new version.


If a preview includes a database with `deletionProtection: true`, cleanup fails until you [turn off protection for that stage](/ci-cd-and-gitops/stacks-per-git-branch-pattern#auto-delete-on-pr-close).

Ignored events:

- Tag pushes and branch deletions.
- Pull requests from forks (so external code never runs with your project's credentials).
- On GitLab, merge request edits that don't add commits (such as title or reviewer changes).
- On GitHub, pull requests opened by Stacktape from `stacktape/fix-` branches.

On Bitbucket, any update to an open pull request (including a title change) redeploys its preview.

### Several rules and several pushes

- **Multiple matching rules:** one push can trigger several rules at once (for example, deploying `main` to two regions or two AWS accounts).
- **Concurrency:** each project has one runner per AWS account and region with two deployment slots; extra deploys wait for a free slot.
- **Same-stage locking:** two operations never run on the same stage simultaneously; a second push waits for the active deploy to finish.

## Following a deployment

Every Git deployment appears in the stage's **Activity** tab with live logs, just like a manual deploy.

- **Pull request comments:** Stacktape comments on the pull request (merge request on GitLab) when a preview starts, updates the comment with the outcome or failure reason, and comments again when deleted.
- **GitHub Deployments:** each deploy also appears in the repository's **Deployments** view with its pass/fail status.
- **Alerts:** add a [notification rule](/observability/notifications) for **Git deployments** events (preview deploy and Git push deploy, succeeded or failed) to send updates to Slack, email, or another channel.

## Runner cost

Creating the first Git deployment for an AWS account and region prepares a runner in the background, then stops it until the first push arrives (unless you set it to stay running).

- **Compute:** you pay AWS for EC2 compute only while the runner is active (including brief initial setup).
- **Storage:** stopped runners still bill EBS disks: about **$8.80/month in Ireland** (`eu-west-1`) for the default 50 GiB root + 50 GiB gp3 cache disks. Prices vary by region and cache size; check **Configuration → Runners** for regional estimates.
- **Cleanup:** deleting the project or the last Git deployment in that account and region removes the runner, its disks, cache, and IAM role once active work finishes (unless self-hosted GitHub Actions uses the same runner).
- **Previews:** each live preview stage bills AWS for its own resources until deleted. Keep **Delete preview stage when the pull request closes** checked unless you need previews after merge.

## Provider permissions for security fix pull requests

When you ask Stacktape to prepare a security fix (`security:manage` permission required), Stacktape creates a `stacktape/*` branch, commits the changes, and opens a pull request. It never force-pushes, writes directly to the default branch, closes PRs, or sets commit statuses.

| Provider | Write access required | If not yet approved |
|----------|-----------------------|---------------------|
| **GitHub** | Read/write on repository **Contents** and **Pull requests** | Connection shows **Needs approval** until a GitHub account owner approves the permissions; deploys keep working |
| **GitLab** | Covered by the group connection's `api` scope (deploy token stays read-only) | Reconnect the group if access expired or was revoked |
| **Bitbucket** | Read/write on repositories and pull requests | A workspace admin approves the app upgrade in Bitbucket; deploys keep working meanwhile |

## Typical setup

| Rule | Trigger | Branch | Stage | Purpose |
|------|---------|--------|-------|---------|
| Production | Push to a branch | `main` | `production` | Deploys every merge to `main` |
| Staging | Push to a branch | `develop` | `staging` | Deploys every push to `develop` |
| Previews | Pull request opened | `main` | `pr-<number>` | Preview per PR into `main`, deleted on close |

See [Stacks per Git branch pattern](/ci-cd-and-gitops/stacks-per-git-branch-pattern) for preview naming, sleep/Spot defaults, and cleanup tips.

## FAQ

### How is this different from custom CI/CD?

Git deployments need no pipeline file: you configure rules in the Console and Stacktape runs them on your AWS runner. [Custom CI/CD](/ci-cd-and-gitops/custom-ci-cd) lets you run tests, manual approvals, and custom steps in GitHub Actions, GitLab CI, or another CI tool before calling the Stacktape CLI.

### Can I run tests before deploying?

Not inside a Git deployment. Run tests in your Git provider's CI and require passing checks via branch protection before merging, or use [custom CI/CD](/ci-cd-and-gitops/custom-ci-cd).

### A push did not deploy. What should I check?

Check these five things in order:

1. Under **Configuration → Git connections**, the connection shows **Connected** (not **Not deploying**).
2. The project header shows the repository rather than **No Git repository**.
3. A Git deployment rule watches the exact branch name you pushed to (or merged into, for previews).
4. The event isn't a tag push, branch deletion, or pull request from a fork.
5. On GitHub, the Stacktape GitHub App has access to that repository in your GitHub account or organization settings.
