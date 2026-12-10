import { describe, expect, it } from 'bun:test';
import type { ChildProcess, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readSsoPrompt, startAwsSsoLogin, type AwsSsoPrompt } from './aws-sso-login';

const fakeChild = () => {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
  const calls: string[][] = [];
  const spawnChild = ((command: string, args: string[]) => {
    calls.push([command, ...args]);
    return child as unknown as ChildProcess;
  }) as unknown as typeof spawn;
  return { child, calls, spawnChild };
};

describe('readSsoPrompt', () => {
  it('reads the address and the code the device flow prints', () => {
    expect(
      readSsoPrompt(
        'Attempting to open your default browser.\nIf the browser does not open, open the following URL:\n\nhttps://device.sso.eu-west-1.amazonaws.com/\n\nThen enter the code:\n\nWDJB-MJHT\n'
      )
    ).toEqual({ url: 'https://device.sso.eu-west-1.amazonaws.com/', code: 'WDJB-MJHT' });
  });

  it('never hands on an address that is not an AWS sign-in page', () => {
    expect(readSsoPrompt('https://evil.example/amazonaws.com\nhttps://amazonaws.com.evil.example/')).toEqual({});
    expect(readSsoPrompt('https://acme.awsapps.com/start/#/device')).toEqual({
      url: 'https://acme.awsapps.com/start/#/device'
    });
  });
});

describe('startAwsSsoLogin', () => {
  it('signs in with the profile the deploy uses, and says when it worked', async () => {
    const { child, calls, spawnChild } = fakeChild();
    const prompts: AwsSsoPrompt[] = [];
    const login = startAwsSsoLogin({ profile: 'acme', onPrompt: (prompt) => prompts.push(prompt), spawnChild });
    child.stdout.emit('data', Buffer.from('https://oidc.eu-west-1.amazonaws.com/authorize?x=1\n'));
    child.emit('close', 0);
    expect(await login.finished).toEqual({ ok: true, detail: 'Signed in to AWS.' });
    expect(calls).toEqual([['aws', 'sso', 'login', '--profile', 'acme']]);
    expect(prompts).toEqual([{ url: 'https://oidc.eu-west-1.amazonaws.com/authorize?x=1' }]);
  });

  it('says when the AWS CLI is missing, and what the AWS CLI said when it failed', async () => {
    const missing = fakeChild();
    const first = startAwsSsoLogin({ profile: 'acme', onPrompt: () => {}, spawnChild: missing.spawnChild });
    missing.child.emit('error', Object.assign(new Error('spawn aws ENOENT'), { code: 'ENOENT' }));
    expect(await first.finished).toEqual({
      ok: false,
      detail: "Couldn't start sign-in because the AWS CLI isn't installed on this machine."
    });

    const failed = fakeChild();
    const second = startAwsSsoLogin({ profile: 'acme', onPrompt: () => {}, spawnChild: failed.spawnChild });
    failed.child.stderr.emit('data', Buffer.from('\nMissing the following required SSO configuration values\n'));
    failed.child.emit('close', 255);
    expect(await second.finished).toEqual({
      ok: false,
      detail: 'Missing the following required SSO configuration values'
    });
  });
});
