# If Stacktape is down

Your apps keep serving traffic if the Console is down. What stops is deploying through the Console or with an API key, and the features the Console runs.

## What keeps working and what stops

| Part | While the Console is down | If Stacktape closed for good |
| --- | --- | --- |
| Apps, databases, queues, schedules | Keep running | Keep running |
| Secrets, your own domains and certificates | Keep working | Keep working |
| Alarms with an `email`, `slack`, `ms-teams`, `discord`, or `webhook` channel in your config | Keep arriving | Keep arriving |
| `*.stacktape-app.com` addresses | Keep working | Stop, so give production its own domain |
| Deploy, roll back, or delete with an API key | Fails until the Console is back | Use the CLI without an account |
| Git deployments and pull request previews | Don't start; check for missed pushes afterwards | Stop; deploy from your own CI |
| Uptime checks, error tracking, incidents, `slack-app` and `console-channel` alerts | Results and alerts from the outage can be lost | Stop |
| Build runners in your account | A running one can stay on until the Console is back | Terminate it in EC2 |
| The CLI | Works without an account | Source and npm package are public (MIT); stacks with MongoDB Atlas, Upstash, or ECS blue/green also need our public extension packages |

## Deploy while the Console is down

Run `npx stacktape logout` and unset `STACKTAPE_API_KEY`, then deploy from your machine or your own CI. Use the same project, stage, region, and AWS account as the existing stack, because a different one creates a new stack:

```bash
npx stacktape deploy --project my-app --stage production --region eu-west-1 --profile my-prod-account
```

This fallback works when three conditions hold:

- You have AWS credentials that don't come from the Console.
- The deployed stack uses your own [custom domains](/resources/networking/custom-domains). An API, CDN, or load balancer without one gets a `*.stacktape-app.com` address when you deploy signed in, and the CLI then refuses to deploy the stack without an account. Changing the config during the outage is too late.
- The config has no Console-only features, such as uptime checks, explicit error tracking, or `slack-app` and `console-channel` alarms. Remove them for that deploy.

That deploy skips guardrails and removes error tracking from the stage until the next signed-in deploy.

## Prepare once

- Give every public API, CDN, and load balancer in production your own domain, and deploy that change.
- Keep a break-glass IAM role in AWS that your team can use without the Console.
- Run the fallback deploy once on a staging stage so you know it works.

## Uptime

There is no uptime guarantee on the standard plans, and the Console depends on a database in one availability zone. Check current status at [status.stacktape.com](https://status.stacktape.com). Your deployed apps run in your own AWS account and don't depend on the Console.
