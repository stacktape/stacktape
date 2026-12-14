# Starter projects

Each starter includes working source code and a TypeScript or YAML config. Pick a starter from the **New project** page in the Console (**Pick a starter**), run the interactive CLI picker below, or copy a card's `--starter-id` command.

Use a new or empty folder — confirming **Delete all files and continue?** removes everything in it, including hidden files.

```bash
npx stacktape init --starter-project
```


Browse the current starter projects at https://docs.stacktape.com/getting-started/starter-projects or scaffold one with `npx stacktape init --starter-id <starter-id>`.


Downloading a starter creates no AWS resources. In the folder the CLI prints, install dependencies and run any secret commands it lists. Both `dev` and `deploy` can incur AWS charges. See the [Hono example](/getting-started/quickstart#try-a-sample-app-instead) to pass the target folder and config format on the command line.
