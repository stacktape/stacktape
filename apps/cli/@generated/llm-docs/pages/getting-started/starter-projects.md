# Starter projects

Each starter includes source code and a TypeScript or YAML config. Use the picker or a card’s `--starter-id` command. Choose a new or empty folder. Confirming **Delete all files and continue?** removes everything in it, including hidden files.

```bash
npx stacktape init --starter-project
```


Browse the current starter projects at https://docs.stacktape.com/getting-started/starter-projects or scaffold one with `npx stacktape init --starter-id <starter-id>`.


Downloading a starter creates no AWS resources. In the folder the CLI prints, install the project’s dependencies and run any secret commands it lists. The printed dev and deploy commands can both incur AWS charges. See the [Hono example](/getting-started/quickstart#try-a-sample-app-instead) to specify the folder and config format on the command line.
