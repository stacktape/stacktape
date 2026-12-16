# Use your coding agent

Once you've connected AWS in the Console, your coding agent can set up your app and deploy `dev`, then work with your config, logs, and databases.

## Let it set up your app

1. Open **Projects → New project** in the Console and find **Let your coding agent do it**. No app yet? Choose a starter on the same page and the prompt creates the app from it.
2. Click **Copy prompt** (**Read full prompt** shows it all). It already names your organization and connected AWS account; with several accounts, the agent asks which.
3. Open your coding agent in your app's folder and paste. Any coding agent that runs terminal commands works.

The agent stops twice and waits for you: before anything is created, and for the secrets.


> Picture: 1: you paste the prompt into your coding agent. 2: the agent runs stacktape init, which writes the config from your code. 3: it checks the config against the code. 4: it shows you the resources and their monthly cost, and waits. 5: you approve. 6: you enter each secret in your own terminal with stacktape secret set. 7: the agent runs stacktape deploy with the stage dev. 8: the CLI creates the resources in your AWS account. 9: the agent reports your URLs.


If the CLI isn't signed in, the agent asks you to run `npx stacktape login`. It then runs `init`, checks the config against your code, and waits for your go-ahead on the resources and estimated monthly cost.

You enter secrets yourself with `npx stacktape secret set`, so the values stay out of the chat. After that the agent deploys a `dev` stage and reports your URLs and the project's page in the Console.

## Connect it to Stacktape

```bash
npx stacktape mcp add
```

It finds Claude Code, Codex, Cursor, VS Code, GitHub Copilot CLI, Windsurf, and OpenCode, asks which to connect, and checks that the connection works. Open a new session in your coding agent afterwards.

It gives the agent six tools (in preview) from a server on your machine using your CLI sign-in, so no keys go in the chat. The docs it searches are bundled with your CLI version. See [MCP server setup](/using-with-ai/mcp-server-setup), or [manual setup](/using-with-ai/mcp-server-setup#manual-setup) for other clients.

## What to ask it

| What to ask | What the agent does |
| --- | --- |
| "Add a Postgres database and connect it to `api`." | Edits the config using property names from the bundled docs. |
| "Show what would change in `dev` before deploying." | Runs a diff. |
| "Run the app in dev mode and fix the failing endpoint." | Rebuilds one service, reads its logs, and queries or resets the local database. |
| "Why did the last deploy fail?" or "Show errors in production logs from the last hour." | Checks the deploy status and reads the logs. |
| "Check rows in the database." | Runs read-only queries, on deployed databases too. |
| Paste an incident's URL from the Console. | Reads the incident's evidence and recent changes (see [AI incident investigation](/observability/incident-ai)). |

## What it can do without you

- **Runs without asking:** reading status, logs, metrics, and docs, checking the config, and running read-only database queries. Writes to deployed databases are rejected.
- **Deploys, secrets, and domains:** the tool tells the agent to show you the plan and get your approval first, then the agent confirms the call itself. Stacktape doesn't stop an agent that ignores this. For a hard stop, keep your agent's own approval prompt on for `stacktape_cli`.
- **Deletes (a stage or secret):** a form opens in your coding agent's app, and only your answer there runs the command. If the app has no such forms, nothing runs and the agent asks you to run the command in your terminal.

These rules cover Stacktape's tools. A command the agent runs directly in your terminal doesn't go through them.
