# Starter projects

Starter projects are working applications with source code and a Stacktape configuration (TypeScript or YAML) ready to deploy to your AWS account.

Choose a new or empty destination folder. Confirming **Delete all files and continue?** removes everything in a non-empty folder, including hidden files.

Run the interactive picker to choose a project and keep its TypeScript or YAML config.

```bash
npx stacktape init --starter-project
```

Or download the Hono API directly into a new `hello-hono` folder with a TypeScript config.

```bash
npx stacktape init --starter-id hono-api --initialize-project-to hello-hono --config-format typescript
```

The CLI prints the project folder, any required secret commands and commands to run dev mode or deploy. Install the project's dependencies first. The download creates no AWS resources. Both dev mode and deployment can incur AWS charges.


Browse the current starter projects at https://docs.stacktape.com/getting-started/starter-projects or scaffold one with `npx stacktape init --starter-id <starter-id>`.
