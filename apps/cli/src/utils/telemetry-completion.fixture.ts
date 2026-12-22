import type { StacktapeArgs, StacktapeCommand } from 'src/config/cli/types';
import { reportErrorToPostHog, reportTelemetryEvent } from './telemetry';
import { recordFailedStackResources } from './telemetry-context';

// Each invocation has fresh import-time opt-out and SDK state.
const run = async () => {
  // The command to report, which can be a mistyped one: the CLI stores it before it validates it.
  const givenCommand: StacktapeCommand | undefined = JSON.parse(process.env.FIXTURE_COMMAND ?? 'null') ?? undefined;
  if (process.argv[2] === 'exception') {
    const error = new Error(
      'Failed for user@example.com in account 123456789012 with token=secret-value at /home/synthetic-user/app'
    );
    // The frames of a compiled executable. The SDK rewrites absolute paths relative to the working directory, which
    // the report must undo so the frames match the uploaded source map from any directory.
    error.stack = `${error.name}: ${error.message}\n    at run (/$bunfs/root/stacktape:10:5)\n    at main (/$bunfs/root/stacktape:20:3)`;
    const id = await reportErrorToPostHog({ error, command: 'aws:call', mechanism: 'command_handler' });
    console.log(JSON.stringify({ id }));
  } else if (process.argv[2] === 'hint') {
    const { tuiManager } = await import('@application-services/tui-manager');
    const { showConsoleHintsAfterDeploy } = await import('../commands/_utils/console-hints');
    Object.defineProperty(process.stdout, 'isTTY', { value: true });
    tuiManager.setOutputFormat('tty');
    // The second deploy of the project has nothing left to suggest.
    await showConsoleHintsAfterDeploy({ projectName: 'synthetic-private-project-value' });
    await showConsoleHintsAfterDeploy({ projectName: 'synthetic-private-project-value' });
  } else {
    if (process.argv[2] === 'failure') {
      recordFailedStackResources([
        'AWS::ECS::Service',
        'AWS::ECS::Service',
        'PrivateCompany::Billing::Queue',
        undefined
      ]);
    }
    await reportTelemetryEvent({
      outcome:
        process.argv[2] === 'failure'
          ? 'DEPLOY_FAILED'
          : process.argv[2] === 'config-failure'
            ? 'CONFIG_SCHEMA_INVALID'
            : 'SUCCESS',
      ...(process.argv[2] === 'config-failure'
        ? {
            error: {
              category: 'CONFIG_VALIDATION',
              message: 'Invalid environment entry: {name: DB_PASSWORD, value: synthetic-plaintext-password}'
            }
          }
        : {}),
      ...(process.argv[2] === 'failure'
        ? {
            error: {
              category: 'STACK',
              message:
                '\u001B[31mStack synthetic-stack failed\u001B[39m for user@example.com\n  in account 123456789012 with token=secret-value',
              phase: 'DEPLOY',
              // An AWS SDK error as `createAwsErrorHandler` wraps it.
              thrown: new Error('wrapped private message', {
                cause: Object.assign(new Error('private role is not authorized'), {
                  name: 'AccessDenied',
                  $metadata: { requestId: 'private-request' }
                })
              })
            }
          }
        : {}),
      command: givenCommand ?? (process.argv[2] === 'failure' ? 'deploy' : 'version'),
      invocationId: 'synthetic-invocation',
      args: {
        apiKey: 'synthetic-api-key-value',
        projectName: 'synthetic-private-project-value',
        stage: 'synthetic-private-stage-value'
      } as StacktapeArgs,
      waitForDelivery: true
    });
    console.log('command-completed');
  }
};
void run().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
