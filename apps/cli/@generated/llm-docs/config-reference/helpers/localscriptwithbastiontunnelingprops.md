# LocalScriptWithBastionTunnelingProps API Reference

## TypeScript definition

```typescript
import type { EnvironmentVar } from 'stacktape';

type LocalScriptWithBastionTunnelingProps = {
  /** Assume Role of Resource */
  assumeRoleOfResource?: string;
  /** Bastion Resource Name */
  bastionResource?: string;
  /** Connect To */
  connectTo?: Array<string>;
  /** Working Directory */
  cwd?: string;
  /** Environment Variables */
  environment?: Array<EnvironmentVar>;
  /** Execute Command */
  executeCommand?: string;
  /** Execute Commands */
  executeCommands?: Array<string>;
  /** Execute Script */
  executeScript?: string;
  /** Execute Scripts */
  executeScripts?: Array<string>;
  /** Standard I/O Mode */
  stdioMode?: "capture" | "ignore" | "inherit";
};
```

## Property: `assumeRoleOfResource`

- Required: no
- Type: `string`

Assume Role of Resource

The name of a deployed resource whose IAM role the script should assume. This grants the script the same permissions as the specified resource.

The resource must be deployed before the script is executed. Stacktape injects temporary AWS credentials as environment variables, which are automatically used by most AWS SDKs and CLIs.

**Supported Resource Types:**

`function`
`batch-job`
`worker-service`
`web-service`
`private-service`
`multi-container-workload`
`nextjs-web`
`astro-web`
`nuxt-web`
`sveltekit-web`
`solidstart-web`
`tanstack-web`
`remix-web`

## Property: `bastionResource`

- Required: no
- Type: `string`

Bastion Resource Name

The name of the bastion resource to use for tunneling to protected resources.

## Property: `connectTo`

- Required: no
- Type: `Array<string>`

Connect To

A list of resources the script needs to interact with. Stacktape automatically injects environment variables with connection details for each specified resource.

Environment variable names are in the format `STP_[RESOURCE_NAME]_[VARIABLE_NAME]` (e.g., `STP_MY_DATABASE_CONNECTION_STRING`).

**Injected Variables by Resource Type:**

**`Bucket`**: `NAME`, `ARN`
**`DynamoDbTable`**: `NAME`, `ARN`, `STREAM_ARN`
**`MongoDbAtlasCluster`**: `CONNECTION_STRING`
**`RelationalDatabase`**: `CONNECTION_STRING`, `JDBC_CONNECTION_STRING`, `HOST`, `PORT`. For Aurora clusters, `READER_CONNECTION_STRING`, `READER_JDBC_CONNECTION_STRING`, and `READER_HOST` are also included.
**`Redis`**: `HOST`, `READER_HOST`, `PORT`
**`EventBus`**: `ARN`
**`Function`**: `ARN`
**`BatchJob`**: `JOB_DEFINITION_ARN`, `STATE_MACHINE_ARN`
**`UserAuthPool`**: `ID`, `CLIENT_ID`, `ARN`
**`SnsTopic`**: `ARN`, `NAME`
**`SqsQueue`**: `ARN`, `NAME`, `URL`
**`UpstashKafkaTopic`**: `TOPIC_NAME`, `TOPIC_ID`, `USERNAME`, `PASSWORD`, `TCP_ENDPOINT`, `REST_URL`
**`UpstashRedis`**: `HOST`, `PORT`, `PASSWORD`, `REST_TOKEN`, `REST_URL`, `REDIS_URL`
**`PrivateService`**: `ADDRESS`
**`WebService`**: `URL`

## Property: `cwd`

- Required: no
- Type: `string`
- Default: `The directory where the Stacktape command was executed.`

Working Directory

The directory where the script or command will be executed.

## Property: `environment`

- Required: no
- Type: `Array<EnvironmentVar>`

Environment Variables

A list of environment variables to pass to the script or command.

Values can be:

A static string, number, or boolean.
The result of a [custom directive](https://docs.stacktape.com/configuration/variables-and-reuse/#custom-directives).
A reference to another resource's parameter using the [`$ResourceParam` directive](https://docs.stacktape.com/configuration/referenceable-parameters/).
A value from a [secret](https://docs.stacktape.com/configuration/secrets/) using the [`$Secret` directive](https://docs.stacktape.com/configuration/directives/#secret).

## Property: `executeCommand`

- Required: no
- Type: `string`

Execute Command

A single terminal command to execute in a separate shell process.

The command runs on the machine executing the Stacktape command. Be aware of potential differences between local and CI environments (e.g., OS, shell). You can only use one of `executeScript`, `executeScripts`, `executeCommand`, or `executeCommands`.

## Property: `executeCommands`

- Required: no
- Type: `Array<string>`

Execute Commands

A list of terminal commands to execute sequentially. Each command runs in a separate shell process.

The commands run on the machine executing the Stacktape command. Be aware of potential differences between environments. You can only use one of `executeScript`, `executeScripts`, `executeCommand`, or `executeCommands`.

## Property: `executeScript`

- Required: no
- Type: `string`

Execute Script

The path to a script file to execute. The script can be written in JavaScript, TypeScript, or Python and runs in a separate process.

JavaScript and TypeScript files run with `bun` when it is on `PATH`, and otherwise with the runtime built into Stacktape, so they need nothing installed. Python files run with `python` or `python3`, or with the executable set by `stacktape defaults set`. You can only use one of `executeScript`, `executeScripts`, `executeCommand`, or `executeCommands`.

## Property: `executeScripts`

- Required: no
- Type: `Array<string>`

Execute Scripts

A list of script files to execute sequentially. Each script runs in a separate process.

The scripts can be written in JavaScript, TypeScript, or Python, and run as described for `executeScript`. You can only use one of `executeScript`, `executeScripts`, `executeCommand`, or `executeCommands`.

## Property: `stdioMode`

- Required: no
- Type: `string: "capture" | "ignore" | "inherit"`
- Default: `capture`

Standard I/O Mode

Controls how Stacktape connects the script process to the terminal.

`capture` streams stdout and stderr through Stacktape's progress UI and does not give the script terminal input.
`inherit` temporarily hands the terminal to the script, including stdin. Use this for interactive programs.
`ignore` suppresses all script standard I/O.

`inherit` temporarily hides the dashboard and restores it after the script exits.
