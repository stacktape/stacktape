/**
 * Signing in to AWS from the wizard: `aws sso login` for the profile the deploy uses, run by the CLI on this machine.
 * The AWS CLI opens the browser itself; what it prints is read for the address to open by hand and the code to compare.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { terminateChild } from '../terminate-child';

export type AwsSsoPrompt = {
  /** The page to approve the sign-in on, for a machine where no browser opened. */
  url?: string;
  /** The code that page shows, for the device flow. */
  code?: string;
};

/** Only an AWS sign-in address is ever handed to the page as a link. */
const isAwsSignInUrl = (candidate: string): boolean => {
  try {
    const url = new URL(candidate);
    return url.protocol === 'https:' && /(^|\.)(amazonaws\.com|amazonaws\.com\.cn|awsapps\.com)$/.test(url.hostname);
  } catch {
    return false;
  }
};

/** What the AWS CLI's output so far says to do in a browser. */
export const readSsoPrompt = (output: string): AwsSsoPrompt => {
  const url = [...output.matchAll(/https:\/\/[^\s"'<>]+/g)].map((match) => match[0]).find(isAwsSignInUrl);
  const code = /^\s*([A-Z0-9]{4}-[A-Z0-9]{4})\s*$/m.exec(output)?.[1];
  return { ...(url === undefined ? {} : { url }), ...(code === undefined ? {} : { code }) };
};

export const startAwsSsoLogin = ({
  profile,
  onPrompt,
  spawnChild = spawn,
  terminate = terminateChild,
  timeoutMs = 10 * 60_000
}: {
  profile: string;
  onPrompt: (prompt: AwsSsoPrompt) => void;
  spawnChild?: typeof spawn;
  terminate?: (child: ChildProcess) => void;
  timeoutMs?: number;
}): { finished: Promise<{ ok: boolean; detail: string }>; cancel: () => void } => {
  const child = spawnChild('aws', ['sso', 'login', '--profile', profile], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, AWS_PAGER: '' }
  });
  let output = '';
  let shown = '';
  const read = (chunk: Buffer) => {
    output = `${output}${chunk.toString('utf8')}`.slice(-16_000);
    const prompt = readSsoPrompt(output);
    const key = JSON.stringify(prompt);
    if (key === shown || key === '{}') return;
    shown = key;
    onPrompt(prompt);
  };
  child.stdout?.on('data', read);
  child.stderr?.on('data', read);

  const finished = new Promise<{ ok: boolean; detail: string }>((resolve) => {
    let settled = false;
    const finish = (outcome: { ok: boolean; detail: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(outcome);
    };
    const timeout = setTimeout(() => {
      terminate(child);
      finish({ ok: false, detail: "Couldn't finish signing in within 10 minutes." });
    }, timeoutMs);
    child.on('error', (error: NodeJS.ErrnoException) =>
      finish({
        ok: false,
        detail:
          error.code === 'ENOENT'
            ? "Couldn't start sign-in because the AWS CLI isn't installed on this machine."
            : error.message
      })
    );
    child.on('close', (code) => {
      const lastLine = output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .findLast((line) => line !== '');
      finish(
        code === 0
          ? { ok: true, detail: 'Signed in to AWS.' }
          : { ok: false, detail: lastLine?.slice(0, 300) ?? "Couldn't complete the AWS sign-in." }
      );
    });
  });
  return { finished, cancel: () => terminate(child) };
};

/** Whether the AWS CLI is on this machine, which signing in through a company portal needs. */
export const isAwsCliInstalled = (spawnChild: typeof spawn = spawn): Promise<boolean> =>
  new Promise((resolve) => {
    const child = spawnChild('aws', ['--version'], { stdio: 'ignore' });
    const timeout = setTimeout(() => {
      terminateChild(child);
      resolve(false);
    }, 5_000);
    child.on('error', () => {
      clearTimeout(timeout);
      resolve(false);
    });
    child.on('close', (code) => {
      clearTimeout(timeout);
      resolve(code === 0);
    });
  });
