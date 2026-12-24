import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type CliError, ExpectedError } from '@utils/errors';
import { normalizeCliError } from './index';

describe('normalizeCliError', () => {
  test('puts the plain explanation of a raw AWS failure first, once, and keeps the message', () => {
    const message =
      'Stack action update failed.\n\n  \u001B[31m1.\u001B[39m ApiLambda (in api)\n     Unzipped size must be smaller than 262144000 bytes\n';
    const error = new ExpectedError('STACK', message, ['You can monitor stack rollback progress in the AWS console.']);

    normalizeCliError(error);
    const normalized = normalizeCliError(error) as CliError;

    expect(normalized.message).toBe(message);
    expect(normalized.hints).toHaveLength(2);
    expect(normalized.hints[0]).toStartWith("Function `api` is over AWS Lambda's 250 MB unzipped limit");
    expect(normalized.hints[0]).toContain('https://docs.stacktape.com/packaging/function/js-bundle#');
    expect(normalized.hints[1]).toBe('You can monitor stack rollback progress in the AWS console.');
  });

  test('leaves an error no rule recognizes as it was', () => {
    const error = new ExpectedError('CONFIG', 'Resource `api` is not defined.', 'Check the resource name.');
    expect((normalizeCliError(error) as CliError).hints).toEqual(['Check the resource name.']);
  });
});

// A dev agent that failed with an error without a message reported only "Unknown error" (PR #638 canary). The name,
// code, wrapped errors and the place it was thrown say what failed.
test('an error without a message is reported by what else it carries, never as an unknown error', () => {
  const socketError = Object.assign(new Error(''), { code: 'ECONNRESET' });
  expect(normalizeCliError(socketError).message).toMatch(/^Error \(ECONNRESET\) without a message, thrown at /);
  const connectError = new AggregateError(
    [new Error('connect ECONNREFUSED 10.0.0.1:443'), new Error('connect ENETUNREACH ::1:443')],
    ''
  );
  expect(normalizeCliError(connectError).message).toStartWith(
    'AggregateError without a message: connect ECONNREFUSED 10.0.0.1:443; connect ENETUNREACH ::1:443'
  );
  expect(normalizeCliError(new Error('plain')).message).toBe('plain');
});

describe('a command that is interrupted', () => {
  const cli = join(import.meta.dir, '../../..');
  const source = (path: string) => JSON.stringify(join(cli, 'src', path));

  /** Runs `script` in a process of its own, whose cleanup takes `cleanUpMs`. `readAfterMs` delays reading its output. */
  const runInterrupted = async (script: string, { cleanUpMs = 0, readAfterMs = 0 } = {}) => {
    const home = mkdtempSync(join(tmpdir(), 'stp-interruption-'));
    const code = `
      import { applicationManager } from ${source('app/application-manager/index.ts')};
      import { tuiManager } from ${source('app/tui-manager/index.ts')};
      import { stopChildProcesses } from ${source('utils/process-tree.ts')};
      import { runCommand } from ${source('index.ts')};
      const childStopped = ${JSON.stringify(join(home, 'child-stopped'))};
      tuiManager.setOutputFormat('jsonl');
      await applicationManager.init();
      applicationManager.registerCleanUpHook(async () => {
        await Bun.sleep(${cleanUpMs});
        console.log('cleaned up');
      });
      ${script}
    `;
    const child = Bun.spawn(
      [process.execPath, '--no-env-file', '--preload', join(cli, 'scripts/test-preload.ts'), '-e', code],
      {
        cwd: cli,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          SKIP_LOADING_ENV: '1',
          STP_DISABLE_TELEMETRY: '1',
          // Without these, PowerShell finds no programs and starts slowly.
          ...(process.platform === 'win32' && {
            SystemRoot: process.env.SystemRoot,
            PATHEXT: process.env.PATHEXT,
            LOCALAPPDATA: process.env.LOCALAPPDATA
          })
        },
        stdout: 'pipe',
        stderr: 'inherit'
      }
    );
    try {
      if (readAfterMs) await Bun.sleep(readAfterMs);
      const [output, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
      return { output, exitCode, childStopped: existsSync(join(home, 'child-stopped')) };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };

  // Ctrl+C during a first deploy left its bucket and lock behind: the cleanup made a step of the command fail, the
  // command ended, and the process exited with the cleanup half done.
  test('waits for the cleanup when it fails meanwhile', async () => {
    const { output, exitCode } = await runInterrupted(
      `
      process.emit('SIGINT');
      await runCommand({ commands: [], args: {} }, new Error('a step failed'));
      process.exit();
      `,
      { cleanUpMs: 500 }
    );
    expect(output).toContain('cleaned up');
    expect(output.match(/USER_INTERRUPTION/g)).toHaveLength(1);
    expect(exitCode).toBe(130);
  }, 30_000);

  test('waits for the same cleanup when another step of it handles the interruption too', async () => {
    const { output, exitCode } = await runInterrupted(
      `
      process.emit('SIGINT');
      await applicationManager.handleExitSignal('SIGINT');
      process.exit();
      `,
      { cleanUpMs: 500 }
    );
    expect(output).toContain('cleaned up');
    expect(exitCode).toBe(130);
  }, 30_000);

  test('ends at once on a second signal, also when it waits for a cleanup that hangs', async () => {
    const { output, exitCode } = await runInterrupted(
      `
      process.emit('SIGINT');
      void runCommand({ commands: [], args: {} }, new Error('a step failed'));
      await Bun.sleep(400);
      process.emit('SIGTERM');
      `,
      { cleanUpMs: 60_000 }
    );
    expect(output).not.toContain('cleaned up');
    expect(output).toContain('something may be left behind');
    expect(output).toContain('USER_INTERRUPTION');
    expect(exitCode).toBe(143);
  }, 30_000);

  test('finishes its cleanup when npm passes the same Ctrl+C on, or its session is asked to stop as well', async () => {
    const { output, exitCode } = await runInterrupted(
      `
      process.emit('SIGINT');
      process.emit('SIGINT');
      await Bun.sleep(400);
      applicationManager.requestStop();
      `,
      { cleanUpMs: 800 }
    );
    expect(output).toContain('cleaned up');
    expect(exitCode).toBe(130);
  }, 30_000);

  test('writes its whole output before it exits, also when the reader is slow', async () => {
    const { output, exitCode } = await runInterrupted(
      `
      process.stdout.write('x'.repeat(4_000_000) + '\\n');
      process.emit('SIGINT');
      `,
      { readAfterMs: 1500 }
    );
    expect(output.length).toBeGreaterThan(4_000_000);
    expect(output).toContain('USER_INTERRUPTION');
    expect(exitCode).toBe(130);
  }, 30_000);

  test('stops its child processes, and exits with its own code', async () => {
    const { output, exitCode } = await runInterrupted(`
      const child = Bun.spawn([process.execPath, '-e', 'console.log("ready"); setInterval(() => {}, 1000)'], { stdout: 'pipe' });
      await child.stdout.getReader().read();
      void child.exited.then(() => console.log('child ended'));
      process.emit('SIGINT');
    `);
    expect(output).toContain('child ended');
    expect(exitCode).toBe(130);
  }, 30_000);

  // Windows ends processes at once.
  test.skipIf(process.platform === 'win32')(
    'gives its child processes time to end',
    async () => {
      const { childStopped } = await runInterrupted(`
      const child = Bun.spawn(
        ['sh', '-c', 'trap "sleep 0.5; touch \\"$0\\"; exit" TERM; echo ready; while :; do sleep 0.05; done', childStopped],
        { stdout: 'pipe' }
      );
      await child.stdout.getReader().read();
      process.emit('SIGINT');
    `);
      expect(childStopped).toBe(true);
    },
    30_000
  );

  test.skipIf(process.platform === 'win32')(
    'does not wait forever for a child process that ignores the signal',
    async () => {
      const { output } = await runInterrupted(`
      const child = Bun.spawn(['sh', '-c', 'trap "" TERM; echo ready; while :; do sleep 0.05; done'], { stdout: 'pipe' });
      await child.stdout.getReader().read();
      const startedAt = performance.now();
      await stopChildProcesses({ waitMs: 300 });
      console.log('waited', performance.now() - startedAt < 2000 && child.exitCode === null);
      child.kill('SIGKILL');
      process.exit();
    `);
      expect(output).toContain('waited true');
    },
    30_000
  );
});
