# AI Assessment, Investigation and Fixes

Stacktape applies AI to [incidents](/observability/incidents) in three ways, all accessible from an incident's **AI assessment** tab in the Console:

- **Automatic briefing:** Every incident gets a short assessment once an Owner or Admin connects an organization AI API key (Anthropic, OpenAI, or xAI).
- **Investigate with AI:** Runs your chosen coding agent (Claude Code, Codex, Grok, or OpenCode) on your project's runner in your AWS account, against your code and read-only AWS state. Reports findings only.
- **Fix with AI:** Same isolated runner workflow, plus edits code, runs tests, pushes a branch, and opens a draft GitHub pull request. Nothing is merged or deployed.

| | Automatic briefing | Investigate with AI | Fix with AI |
|---|---|---|---|
| Starts | Automatically for every incident | On demand from the incident page | On demand from the incident page |
| Paid by | Organization's AI API key | Organization's AI API key or your subscription | Organization's AI API key or your subscription |
| Runs on | Stacktape (via your key's provider) | Your project's runner in your AWS account | Your project's runner in your AWS account |
| Reads | Stored incident snapshot | Snapshot, checked-out commit, read-only AWS, web | Same as Investigate |
| Output | Briefing on incident page and Slack card | Findings report and step log | Findings report, step log, and draft PR |
| Changes | None | None outside the runner | Pushes `stacktape/fix-<run>`, opens one PR, deploys nothing |

## Automatic briefing

An Owner or Admin connects an Anthropic, OpenAI, or xAI API key from **Connect AI key** on any incident's **AI assessment** tab (or from **Configuration -> AI settings**). Once connected, Stacktape generates a briefing when an incident opens and updates it when a new signal joins, severity escalates, or the incident reopens. Briefings usually arrive within two minutes; alerts and pages never wait for them.

Without an organization API key, incidents have no briefing. A member's personal coding-agent sign-in funds only their own Investigate and Fix runs, never automatic briefings.

| Provider | Model |
|---|---|
| Anthropic | Claude Sonnet 4.6 (`claude-sonnet-4-6`) |
| OpenAI | GPT-5.4 mini (`gpt-5.4-mini`) |
| xAI | Grok 4.20 (`grok-4.20-non-reasoning`) |

When multiple keys are connected, briefings use the first available in priority order: Anthropic, OpenAI, xAI. If the provider refuses a key (revoked, out of credit, or rate-limited), the panel shows one status line with a **Reconnect key** button for Owners and Admins.

### What a briefing contains

The **AI assessment** panel opens with a short summary and **Suggested next step**. Expanding **Full assessment** reveals:

- **Observed impact**
- **Why it may need attention now** (notes if the model thinks severity is understated or overstated)
- **Hypotheses, most likely first**, each with a confidence level
- **Not known** (what stored evidence could not establish)
- **Likely remedy (a hypothesis)**, shown only when evidence supports one
- **Evidence cited**, linking back to signals, error groups, uptime checks, live releases, deploys, alerts, and related earlier incidents

Briefings are hypotheses from stored evidence, not verified diagnoses. They never change an incident's status, severity, or alert routing. After resolution, the heading changes to **AI assessment while open**.

### Where briefings appear and limits

- On the incident's **AI assessment** tab (and summary row on **Overview**).
- On the incident's [Stacktape Slack app](/observability/alert-channels#slack-stacktape-app) card, updated in place when a new briefing arrives.
- Inside the [agent handoff](/observability/incidents#agent-handoff-bundle) returned by **Copy details for agent** and `stacktape incident show`.

Each briefing is one model call (~3,000 input tokens, ~1,000 output tokens) billed to your organization's key, built from a scrubbed snapshot without raw logs, source code, or live AWS reads. Stacktape caps preparation at 30 briefings per organization per hour and drops briefings delayed more than a day. Monitoring and alerts are unaffected.

## Investigate with AI

Click **Investigate with AI** on an incident page (or from its Slack card, which opens the Console dialog) to run a [coding agent](#coding-agents) on your project's [runner](/ci-cd-and-gitops/build-runners) in your AWS account. If the runner is stopped or not created yet, Stacktape starts or provisions it first.

When a GitHub, GitLab, or Bitbucket repository is connected (or public) and Stacktape recorded the full commit of the live release, the runner checks out that exact commit, never a branch head. The agent works in the checkout with its built-in tools: reading and editing files, installing packages, running tests, and fetching web docs without interactive approval (Claude Code also reads `CLAUDE.md`). Without source access, it investigates from incident and AWS data and says so in the report.

Stacktape exposes read-only MCP tools to the agent:

- **Incident context:** the incident and related project incidents, signals, evidence, releases, timelines, and briefings.
- **`aws_call`:** any operation in Stacktape's reviewed read-only catalog (the same allowlist as [`stacktape aws call`](/cli/aws-call)). Operations outside the allowlist are refused, and Secrets Manager values, SSM parameter values, and compute environment variable values are never returned.
- **Stack diagnostics:** resources, CloudWatch Logs Insights queries, metrics, alarms, and runtime config by Stacktape resource name.
- **Stacktape documentation search.**

Stacktape executes every AWS call for the agent under your AWS account role with a run-specific CloudTrail session name and masks sensitive patterns (secrets, tokens, emails, IPs, card numbers, home paths) before returning results. The agent has no AWS credentials, Stacktape API keys, deployment tokens, or Git write tokens.

### Investigation output and limits

When the run finishes, the incident page displays the summary and a **Full report** with:

- **What the agent reports seeing** (with cited sources)
- **Agent conclusions** (with confidence levels, to be verified)
- **Not known**
- **What the agent did** (ordered, masked step log from the runner's own capture; keeps up to 300 steps and counts the rest)

An investigation changes nothing in AWS or Git, and discards all checkout edits when it exits.

Limits:

- One queued or running AI run per incident at a time.
- 60-minute wall-clock timeout per run; 30-minute wait limit for runner capacity.
- Organization-key runs also stop at $20 USD spend where the agent reports spend (Claude Code stops itself; Stacktape stops OpenCode; Codex and Grok report no spend and are bounded by the 60-minute timeout).

## Coding agents

The runner installs the Stacktape-pinned agent version and verifies its checksum before loading any credential:

| Agent | Provider | Personal subscription | Organization API key | Command sandbox |
|---|---|---|---|---|
| Claude Code 2.1.281 | Anthropic | `claude setup-token` token | Anthropic API key | Yes (bubblewrap + socat); commands cannot read credential or run files |
| Codex 0.157.0 | OpenAI | Codex CLI ChatGPT sign-in | OpenAI API key | Yes; commands cannot read credential, sign-in file, or run files |
| Grok 1.0.41 | xAI | Grok CLI sign-in | xAI API key | No; commands run as Grok's user and can read the sign-in and run files |
| OpenCode 1.18.32 | Chosen provider | `opencode auth login` sign-in | Anthropic, OpenAI, or xAI key | No; commands can read the sign-in/key file and run files (repo OpenCode config/plugins ignored) |

Every agent receives the same prompt, the same Stacktape MCP server (the only MCP server loaded), and the same run limits. Sign-in files are deleted when the agent exits. Choose **Claude Code** or **Codex** when agent-executed shell commands must stay isolated from the credential and run files.

## Fix with AI

Click **Fix with AI** to run the same workflow, plus apply code changes, run relevant tests, and open a pull request for human review.

### Requirements

- A GitHub repository (private or public) connected through the Stacktape GitHub App with **Contents** and **Pull requests** write permissions.
- A live release with a recorded full commit that exists in that repository (not archived).

If any requirement is missing (for example, GitLab/Bitbucket repos or missing App permissions), Stacktape shows **Fix with AI** as unavailable with the reason, or refuses the request before starting or charging anything.

### How a fix runs

Stacktape gives the runner a Git token only after the agent has exited:


1. The runner checks out the live release's recorded commit. The agent investigates, edits files, and runs tests.
2. After the agent exits, the runner collects all Git-tracked and untracked non-ignored changes (including binary files, up to 20 MB; nested Git directories are refused).
3. Stacktape mints a single-repository GitHub Contents token and passes it to the runner via an SSM parameter only the runner role can read; the runner reads and deletes it so the agent never sees it.
4. The runner commits on the recorded commit and pushes a new branch `stacktape/fix-<run>`.
5. Stacktape opens a **draft pull request** (or a regular PR if your GitHub plan does not support drafts on that repo) targeting the deployed branch (or default branch if deleted).
   - **Private repos:** PR description includes the agent's summary, incident title and link, requester, recorded commit, what the agent says it ran, and a notice that nothing was deployed or merged.
   - **Public repos:** PR description omits incident details and includes only the change title, a login-gated incident link, the recorded commit, and the same notice.
6. The incident page shows the PR link, changed files, **What the agent says it ran** beside **What the agent did**, and confirms nothing was merged or deployed.

Stacktape never pushes to your main branch, never merges the PR, and skips preview deployments for fix PRs (your own repository CI workflows still run as configured). Uncommitted local changes from the original deploy are not in the recorded commit and will not appear in the PR. If pushing or opening the PR fails, the incident page keeps the changed file list and a downloadable patch (up to 256 KB) so the work is not lost.

## Who pays and which credential

Every run asks you to choose both the agent and who pays; nothing is preselected.

- **Organization's API key:** Connected once by an Owner or Admin in **Configuration -> AI settings** or from an incident's **AI assessment** tab. Stacktape verifies the key with the provider before saving it. Members can use it without seeing it.
- **Personal subscription:** Connect your own provider sign-in with [`stacktape ai connect`](/cli/ai-connect) (or paste a `claude setup-token` directly in the run dialog). Only runs you request use it, counting against your own plan limits. Personal sign-ins are deleted if you leave the organization.

Stacktape never falls back to another credential if the chosen one fails, expires, or hits quota. For Codex, Grok, or OpenCode sign-ins that rotate refresh tokens, a run refreshing its copy can invalidate your local or stored sign-in; reconnect with [`stacktape ai connect`](/cli/ai-connect#sign-ins-that-refresh).

Credentials are stored encrypted in Stacktape's AWS Secrets Manager and passed to a run through a short-lived encrypted SSM parameter in your AWS account, deleted as soon as the runner reads it (an administrator of that AWS account could read it before deletion). Runner EC2 compute is billed to your AWS account.

## What leaves your AWS account

| Feature | Sent to | Contents |
|---|---|---|
| Automatic briefing | Your org key's provider | Scrubbed snapshot of stored incident metadata, signal excerpts, error frames, deploy/uptime facts, and related incidents. No raw logs, source code, or live AWS state. |
| Investigate & Fix | Chosen agent's provider | Incident handoff, masked Stacktape tool responses, **unmasked** source code, **unmasked** command output, and fetched web pages. |
| Fix push / PR | GitHub (your repo) | New branch `stacktape/fix-<run>` and PR metadata (redacted on public repos). Stacktape stores changed file list and, on push failure, a patch up to 256 KB. |
| All runs | Stacktape Console | Masked step log, agent report, what the agent says it ran, and PR link. |

Stacktape masks secrets, tokens, sensitive key names (`password`, `authorization`), emails, IPs, card numbers, and user home paths in tool answers and stored logs, but free-text application logs can still contain personal data.

## Roles

| Action | Allowed roles |
|---|---|
| View briefings and run results | All roles (including Viewer) with project access |
| Start Investigate or Fix | Owner, Admin, Developer (`incidents:manage`) with project access |
| Connect or remove org AI API keys | Owner, Admin |
| Connect or remove own subscription sign-in | Any member (for their own sign-in, via CLI or run dialog) |

See [Team and access control](/stacktape-console/team-and-access-control#roles) for role assignments.

## Using your own coding agent instead

Click **Copy details for agent** on the incident page, run [`stacktape incident show`](/cli/incidents-show), or call the MCP [`stacktape_incident`](/using-with-ai/mcp-server-setup#incident-tool) tool to get the same [handoff bundle](/observability/incidents#agent-handoff-bundle) (including the briefing and any hosted run reports). Use it locally when your repo is on GitLab/Bitbucket (no Fix with AI), no hosted credential is connected, or you prefer your own local tools.

## FAQ

### Does Investigate or Fix deploy anything?

No. Investigations discard all runner edits on exit, and fixes only push a `stacktape/fix-<run>` branch and open a draft pull request. Stacktape never merges, deploys, or starts a preview deployment for a fix PR.

### Can the agent change my AWS resources?

No. The agent has no AWS credentials and can read AWS only through Stacktape's read-only `aws_call` allowlist. Any operation outside that catalog is refused.

### Can I use it without connecting a Git repository?

Yes for automatic briefings (with an org API key) and **Investigate with AI**, which diagnoses from incident data and read-only AWS reads without source code. **Fix with AI** requires a GitHub repository connected through the Stacktape GitHub App.

### Is my source code sent to the AI provider?

Only during **Investigate with AI** and **Fix with AI** runs when a repository is connected and the live release has a recorded commit. Unlike Stacktape tool responses, source code and command output sent by the agent are not masked; automatic briefings never read source code.

### Which agent should I choose?

Pick the one your team already pays for. If commands run by the agent must not be able to read the credential or run files, choose **Claude Code** or **Codex** (both sandbox shell commands). On an organization API key, Claude Code and OpenCode also enforce the $20 per-run spend cap.
