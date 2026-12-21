import { mkdir, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { existsSync } from 'node:fs';
import stripAnsi from 'strip-ansi';

/**
 * A compiled CLI runs a customer's `.ts` script with no Bun installed. Released executables have no Bun command line,
 * so the CLI runs the script itself (`src/utils/script-file-runner.ts`); before that, such a machine ran
 * `stacktape run <file>` and failed with "Unknown positional arguments".
 *
 * `stacktape script:run` runs a project's local scripts through the same code as deploy hooks. Its AWS calls go to a
 * loopback fake that knows one identity and no stacks. Every child gets a `PATH` without `bun`.
 */
export const verifyScriptFileRunner = async ({ binaryPath, directory }: { binaryPath: string; directory: string }) => {
  const project = join(directory, 'script-runner-project');
  const home = join(directory, 'script-runner-home');
  await mkdir(join(project, 'scripts'), { recursive: true });
  await mkdir(join(project, 'node_modules', 'greeting-fixture'), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(
    join(project, 'node_modules', 'greeting-fixture', 'package.json'),
    JSON.stringify({ name: 'greeting-fixture', version: '1.0.0', main: 'index.js' })
  );
  await writeFile(
    join(project, 'node_modules', 'greeting-fixture', 'index.js'),
    'module.exports = (name) => `hello ${name} from node_modules`;\n'
  );
  await writeFile(
    join(project, 'scripts', 'succeeds.ts'),
    [
      "import greet from 'greeting-fixture';",
      'const answer: number = await Promise.resolve(42);',
      'console.log(`${greet("script")} ${answer} cwd=${process.cwd()} args=${process.argv.length}`);',
      "console.error('written to stderr');",
      ''
    ].join('\n')
  );
  await writeFile(join(project, 'scripts', 'throws.ts'), "throw new Error('script failed on purpose');\n");
  await writeFile(
    join(project, 'scripts', 'exits.ts'),
    "setTimeout(() => { console.log('exiting with 3'); process.exit(3); }, 50);\n"
  );
  await writeFile(
    join(project, 'stacktape.yml'),
    ['succeeds', 'throws', 'exits']
      .map((name) => `  ${name}:\n    type: local-script\n    properties:\n      executeScript: scripts/${name}.ts\n`)
      .join('')
      .replace(/^/, 'resources: {}\nscripts:\n')
  );

  const pathWithoutBun = (process.env.PATH ?? process.env.Path ?? '')
    .split(delimiter)
    .filter((folder) => folder && !existsSync(join(folder, 'bun')) && !existsSync(join(folder, 'bun.exe')))
    .join(delimiter);
  const env = {
    PATH: pathWithoutBun,
    SystemRoot: process.env.SystemRoot,
    HOME: home,
    USERPROFILE: home,
    STP_DISABLE_TELEMETRY: '1',
    AWS_EC2_METADATA_DISABLED: 'true'
  };

  // The script runner by itself prints only what the script prints and exits with the script's code.
  const direct = Bun.spawnSync({
    cmd: [binaryPath, '__run-script-file', join(project, 'scripts', 'exits.ts')],
    cwd: project,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 30_000
  });
  const directOutput = `${direct.stdout.toString()}${direct.stderr.toString()}`;
  if (direct.exitCode !== 3 || directOutput !== 'exiting with 3\n') {
    throw new Error(`The script runner exited with ${direct.exitCode} and printed:\n${directOutput}`);
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      const action = new URLSearchParams(await request.text()).get('Action');
      if (action === 'GetCallerIdentity') {
        return new Response(
          '<GetCallerIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><GetCallerIdentityResult><Arn>arn:aws:iam::111111111111:user/ci</Arn><UserId>AIDAFAKE</UserId><Account>111111111111</Account></GetCallerIdentityResult><ResponseMetadata><RequestId>fake</RequestId></ResponseMetadata></GetCallerIdentityResponse>',
          { headers: { 'content-type': 'text/xml' } }
        );
      }
      // The stack was never deployed; a local script without `connectTo` needs nothing from it.
      return new Response(
        '<ErrorResponse xmlns="http://cloudformation.amazonaws.com/doc/2010-05-15/"><Error><Type>Sender</Type><Code>ValidationError</Code><Message>Stack with id fake does not exist</Message></Error><RequestId>fake</RequestId></ErrorResponse>',
        { status: 400, headers: { 'content-type': 'text/xml' } }
      );
    }
  });
  // Asynchronous: a synchronous spawn would block this process, and with it the fake the CLI is calling.
  const runScript = async (scriptName: string) => {
    const child = Bun.spawn({
      cmd: [
        binaryPath,
        'script:run',
        '--scriptName',
        scriptName,
        '--projectName',
        'script-runner',
        '--stage',
        'smoke',
        '--region',
        'eu-west-1'
      ],
      cwd: project,
      env: {
        ...env,
        AWS_ACCESS_KEY_ID: 'fake-script-runner-key',
        AWS_SECRET_ACCESS_KEY: 'fake',
        AWS_ENDPOINT_URL: `http://127.0.0.1:${server.port}`
      },
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 60_000
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited
    ]);
    return { exitCode, output: stripAnsi(`${stdout}${stderr}`) };
  };

  try {
    const succeeds = await runScript('succeeds');
    for (const expected of [`hello script from node_modules 42 cwd=${project} args=2`, 'written to stderr']) {
      if (succeeds.exitCode !== 0 || !succeeds.output.includes(expected)) {
        throw new Error(
          `The succeeding script exited with ${succeeds.exitCode} without "${expected}":\n${succeeds.output}`
        );
      }
    }
    const throws = await runScript('throws');
    if (throws.exitCode !== 1 || !throws.output.includes('script failed on purpose')) {
      throw new Error(`The throwing script exited with ${throws.exitCode}:\n${throws.output}`);
    }
    const exits = await runScript('exits');
    if (exits.exitCode !== 1 || !exits.output.includes('exit code 3')) {
      throw new Error(`The script that exits with 3 left the CLI with ${exits.exitCode}:\n${exits.output}`);
    }
  } finally {
    await server.stop(true);
  }
};
