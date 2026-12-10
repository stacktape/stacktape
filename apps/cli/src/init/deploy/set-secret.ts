import { spawn, type ChildProcess } from 'node:child_process';
import {
  childCliAccountEnvironment,
  type AccountFreeRun
} from '@application-services/global-state-manager/runner-credentials';
import { terminateChild } from '../terminate-child';
import { resolveSelfCommand } from './run-deploy';

/**
 * Stores one secret from the init wizard the way `stacktape secret set` does, by running that command.
 *
 * The value travels on the child's stdin, which the command reads when it is not a terminal. It is never an argument
 * (visible to every process on the machine), never logged, and never sent to Stacktape: the command writes it to AWS
 * Secrets Manager in the user's own account. A secret that already exists is replaced only when the user asked for that:
 * otherwise the command refuses, and the answer says it `exists`.
 */
export const setSecretWithCli = async ({
  name,
  value,
  region,
  replace = false,
  profile,
  awsAccount,
  accountFreeRun,
  spawnChild = spawn,
  timeoutMs = 60_000,
  terminate = terminateChild
}: {
  name: string;
  value: string;
  region: string;
  /** The user chose to replace the value that exists. */
  replace?: boolean;
  profile?: string;
  awsAccount?: string;
  /** Run as without a Stacktape account, although this machine may have an API key. */
  accountFreeRun?: AccountFreeRun;
  spawnChild?: typeof spawn;
  timeoutMs?: number;
  terminate?: (child: ChildProcess) => void;
}): Promise<{ ok: boolean; detail: string; exists?: true }> => {
  const self = resolveSelfCommand();
  const child = spawnChild(
    self.command,
    [
      ...self.args,
      'secret:set',
      '--secretName',
      name,
      '--region',
      region,
      ...(profile === undefined ? [] : ['--profile', profile]),
      ...(awsAccount === undefined ? [] : ['--awsAccount', awsAccount]),
      ...(replace ? ['--forceUpdate'] : []),
      '--agent'
    ],
    {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: {
        ...process.env,
        ...childCliAccountEnvironment(accountFreeRun),
        STACKTAPE_INIT_MCP: '',
        FORCE_COLOR: '0'
      },
      ...(process.platform === 'win32' && !self.command.includes('\\') ? { shell: true } : {})
    }
  );
  child.stdin?.end(value);

  let output = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    output = `${output}${chunk.toString('utf8')}`.slice(-64_000);
  });

  const exitCode = await new Promise<number>((resolveFinished) => {
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolveFinished(code);
    };
    const timeout = setTimeout(() => {
      terminate(child);
      finish(1);
    }, timeoutMs);
    child.on('error', () => finish(1));
    child.on('close', (code) => finish(code ?? 1));
  });

  // The command's own result line says what went wrong. It names the secret at most, never its value.
  let message: string | undefined;
  let resultCode: unknown;
  for (const line of output.split(/\r?\n/)) {
    try {
      const event = JSON.parse(line) as { type?: unknown; code?: unknown; message?: unknown };
      if (event.type === 'result' && typeof event.message === 'string') {
        message = event.message;
        resultCode = event.code;
      }
    } catch {
      // Not JSONL.
    }
  }
  if (exitCode !== 0 && resultCode === 'SECRET_ALREADY_EXISTS') {
    return { ok: false, exists: true, detail: 'This secret already exists in AWS. Stacktape kept the existing value.' };
  }
  return exitCode === 0
    ? { ok: true, detail: `Saved in AWS Secrets Manager in ${region}.` }
    : {
        ok: false,
        detail: message?.slice(0, 400) ?? "Couldn't save this secret. Check your AWS credentials and permissions."
      };
};
