import { describe, expect, it } from 'bun:test';
import type { WizardDeployment } from './server/wizard-server';
import {
  decisionSentence,
  deployFailedLines,
  headlessDeployCommand,
  savedConfigLines,
  sshForwardCommand,
  wizardEnding,
  wizardStartLines
} from './terminal-output';

const configFile = {
  path: '/app/stacktape.yml',
  filename: 'stacktape.yml',
  format: 'yaml' as const,
  region: 'eu-west-1'
};

const deployment = (overrides: Partial<WizardDeployment>): WizardDeployment => ({
  status: 'running',
  stage: 'dev',
  region: 'eu-west-1',
  commandLine: '',
  events: [],
  lines: [],
  ...overrides
});

describe('the end of a wizard session', () => {
  const ending = (
    state: Parameters<typeof wizardEnding>[0]['state'],
    deploy = { reachedAws: false, creates: true }
  ) => {
    const { lines, finished } = wizardEnding({
      state,
      cli: 'npx stacktape',
      deployReachedAws: deploy.reachedAws,
      createsStack: deploy.creates
    });
    return { text: lines.join('\n'), finished };
  };
  const deployCommand = 'npx stacktape deploy --config stacktape.yml --project orders --stage dev --region eu-west-1';
  const deleteCommand = deployCommand.replace('deploy', 'delete');

  it('with nothing saved, is an interruption', () => {
    expect(ending({ projectName: 'orders' })).toEqual({
      text: 'The wizard is closed. Nothing was saved.\n  Start again  npx stacktape init',
      finished: false
    });
  });

  it('after the file was saved, is a normal end that names the deploy command', () => {
    const { text, finished } = ending({ projectName: 'orders', configFile });
    expect(text).toContain(deployCommand);
    expect(finished).toBe(true);
  });

  it('during a deploy that has not reached CloudFormation, says the app is unchanged', () => {
    const { text, finished } = ending({ projectName: 'orders', configFile, deployment: deployment({}) });
    expect(text).toContain('before it changed your app on AWS');
    expect(text).not.toContain('delete');
    expect(finished).toBe(false);
  });

  it('during a deploy on AWS, says AWS carries on, where to follow it and how to remove a stack it created', () => {
    const state = { projectName: 'orders', configFile, deployment: deployment({}) };
    const created = ending(state, { reachedAws: true, creates: true });
    expect(created.text).toContain('AWS is still working on orders-dev in eu-west-1');
    expect(created.text).toContain('https://eu-west-1.console.aws.amazon.com/cloudformation/');
    expect(created.text).toContain(deleteCommand);
    expect(created.finished).toBe(false);

    // Deleting a stack that was there before init would remove a running app.
    expect(ending(state, { reachedAws: true, creates: false }).text).not.toContain('delete');
  });

  it('after a deploy, gives the address and is a normal end', () => {
    const { text, finished } = ending({
      projectName: 'orders',
      configFile,
      awsProfiles: { available: [], selected: 'work' },
      deployment: deployment({ status: 'succeeded', urls: [{ resourceName: 'web', url: 'https://x.example' }] })
    });
    expect(text).toContain('https://x.example');
    expect(text).toContain(`${deployCommand} --profile work`);
    expect(text).toContain(`${deleteCommand} --profile work`);
    expect(finished).toBe(true);
  });

  it('after a failed deploy, says so', () => {
    const { text, finished } = ending({
      projectName: 'orders',
      configFile,
      deployment: deployment({ status: 'failed', keptPartialProgress: true })
    });
    expect(text).toContain('The deploy failed. What it created is still on AWS.');
    expect(finished).toBe(false);
  });
});

it('over SSH, prints the command that forwards the port, for the address the person connected to', () => {
  const wizardUrl = 'http://127.0.0.1:52817/#token=abc';
  expect(sshForwardCommand({ wizardUrl, username: 'ada', sshConnection: '10.0.0.5 51000 10.0.0.9 22' })).toBe(
    'ssh -N -L 52817:127.0.0.1:52817 ada@10.0.0.9'
  );
  expect(sshForwardCommand({ wizardUrl, username: 'ada', sshConnection: '10.0.0.5 51000 10.0.0.9 2222' })).toEndWith(
    ' -p 2222'
  );
});

it('tells a program that started the wizard how to run without one', () => {
  const start = (waitsUnread: boolean) =>
    wizardStartLines({ url: 'http://127.0.0.1:1/', opensBrowser: true, waitsUnread, cli: 'npx stacktape' }).join('\n');
  expect(start(true)).toContain('npx stacktape init --headless');
  expect(start(false)).not.toContain('--headless');
});

it('keeps a failed deploy to its first line', () => {
  expect(deployFailedLines('\u001B[31mMissing secrets: A\u001B[0m\n  at x')[0]).toBe(
    'The deploy failed: Missing secrets: A'
  );
  expect(deployFailedLines('x'.repeat(500))[0].length).toBeLessThan(230);
});

it('names the secrets a deploy needs, and the command that sets them where nothing can ask', () => {
  const lines = (canPrompt: boolean) =>
    savedConfigLines({
      configFile: { path: '/app/stacktape.yml', filename: 'stacktape.yml' },
      projectName: 'orders',
      regionChoice: 'eu-west-1',
      resources: { web: { properties: { environment: [{ name: 'KEY', value: "$Secret('orders-key')" }] } } },
      cli: 'stacktape',
      canPrompt,
      region: 'eu-west-1'
    });
  expect(lines(true).join('\n')).toContain('orders-key');
  expect(lines(true).join('\n')).not.toContain('secret set');
  expect(lines(false).slice(-2)).toEqual([
    '  stacktape secret set <name> --region eu-west-1',
    '  stacktape deploy --stage dev'
  ]);
});

it('names the AWS account in the deploy command when init was given one', () => {
  expect(
    headlessDeployCommand({
      configFile: { path: '/app/stacktape.yml', filename: 'stacktape.yml' },
      cli: 'stacktape',
      awsAccount: 'Dev'
    })
  ).toBe('stacktape deploy --stage dev --aws-account Dev');
});

it('says a decision as a sentence, never its identifier', () => {
  for (const kind of [
    'external-database-disposition',
    'sqlite-persistence',
    'local-filesystem-writes',
    'environment-variable-timing',
    'unconfirmed-claim',
    'migration-timing-unknown',
    'schedule-unknown'
  ] as const) {
    expect(decisionSentence({ kind, chosen: 'some-choice', parameters: {} })).not.toContain(kind);
  }
});
