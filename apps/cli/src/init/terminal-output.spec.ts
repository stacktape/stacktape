import { describe, expect, it } from 'bun:test';
import type { WizardDeployment } from './server/wizard-server';
import {
  decisionSentence,
  describeResult,
  deployFailedLines,
  headlessNextSteps,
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
    state: Partial<Parameters<typeof wizardEnding>[0]['state']>,
    options: Partial<Omit<Parameters<typeof wizardEnding>[0], 'state'>> = {}
  ) => {
    const { lines, finished } = wizardEnding({
      state: { projectName: 'orders', ...state },
      cli: 'npx stacktape',
      deployProgress: 'preparing',
      isFirstDeploy: true,
      createdStack: true,
      savedSecrets: [],
      ...options
    });
    return { text: lines.join('\n'), finished };
  };
  const deployCommand = 'npx stacktape deploy --config stacktape.yml --project orders --stage dev --region eu-west-1';
  const deleteCommand = deployCommand.replace('deploy', 'delete');
  const stackLink = 'https://eu-west-1.console.aws.amazon.com/cloudformation/';

  it('with nothing saved, is an interruption', () => {
    expect(ending({})).toEqual({
      text: 'The wizard is closed. Nothing was saved.\n  Start again  npx stacktape init',
      finished: false
    });
  });

  it('after the file was saved, is a normal end that names the deploy command', () => {
    const { text, finished } = ending({ configFile });
    expect(text).toContain(deployCommand);
    expect(text).not.toContain('Secrets');
    expect(finished).toBe(true);
  });

  it('names the secrets this session left on AWS', () => {
    const { text } = ending({ configFile }, { savedSecrets: ['stripe_key', 'session_secret'] });
    expect(text).toContain('stripe_key, session_secret (stored on AWS');
  });

  it('during a deploy that has not reached CloudFormation, says the app is unchanged but something may remain', () => {
    const { text, finished } = ending({ configFile, deployment: deployment({}) });
    expect(text).toContain('before it changed your app on AWS');
    expect(text).toContain('may still be in your account');
    expect(text).not.toContain('delete');
    expect(finished).toBe(false);
  });

  it('during a deploy on AWS, does not claim to know what AWS does, and only removes a stack it created', () => {
    const state = { configFile, deployment: deployment({}) };
    const created = ending(state, { deployProgress: 'deploying' });
    expect(created.text).toContain('may still be deploying or rolling back orders-dev in eu-west-1');
    expect(created.text).toContain(stackLink);
    expect(created.text).toContain(deleteCommand);
    expect(created.finished).toBe(false);

    // Deleting a stack that was there before init would remove a running app.
    expect(ending(state, { deployProgress: 'deploying', createdStack: false }).text).not.toContain('delete');
  });

  it('after a deploy, gives the address and is a normal end', () => {
    const { text, finished } = ending({
      configFile,
      awsProfiles: { available: [], selected: 'work' },
      deployment: deployment({ status: 'succeeded', urls: [{ resourceName: 'web', url: 'https://x.example' }] })
    });
    expect(text).toContain('https://x.example');
    expect(text).toContain(`${deployCommand} --profile work`);
    expect(text).toContain(`${deleteCommand} --profile work`);
    expect(finished).toBe(true);
  });

  describe('after a failed deploy', () => {
    const failed = (code: string, options: Parameters<typeof ending>[1] = {}, more: Partial<WizardDeployment> = {}) =>
      ending(
        {
          configFile,
          deployment: deployment({ status: 'failed', outcome: { ok: false, code, message: 'x' }, ...more })
        },
        { deployProgress: 'deploying', ...options }
      );

    it('that created the stack, asks to check that AWS removed it all', () => {
      const { text, finished } = failed('STACK_ERROR');
      expect(text).toContain('Check AWS to confirm');
      expect(text).toContain(stackLink);
      expect(text).toContain(deleteCommand);
      expect(finished).toBe(false);
    });

    it('that created the stack, names the secrets that stay', () => {
      const { text } = failed('STACK_ERROR', { savedSecrets: ['stripe_key'] });
      expect(text).toContain('Secrets and build files created on AWS may still be in your account.');
      expect(text).toContain('stripe_key (stored on AWS');
    });

    it('of an app that was there before, never offers to delete it', () => {
      const { text } = failed('STACK_ERROR', { isFirstDeploy: false, createdStack: false });
      expect(text).toContain('restores the previous version');
      expect(text).toContain(stackLink);
      expect(text).not.toContain('delete');
    });

    it('that nothing watched to its end, says AWS may still be working', () => {
      expect(failed('DEPLOY_FAILED').text).toContain('may still be deploying or rolling back');
    });

    it('that kept its progress, says it is billed', () => {
      expect(failed('STACK_ERROR', { isFirstDeploy: false }, { keptPartialProgress: true }).text).toContain('billed');
    });

    it('before it reached AWS, says the app is unchanged', () => {
      const { text } = failed('BUILD_ERROR', { deployProgress: 'preparing' });
      expect(text).toContain("didn't change your app on AWS");
      expect(text).not.toContain('delete');
    });

    it('in a step after the new version was live, says the app is deployed', () => {
      expect(failed('AFTER_DEPLOY_HOOK_FAILED').text).toContain('AWS deployed orders to stage dev');
    });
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

describe('after a run without a browser', () => {
  const file = { path: '/app/stacktape.yml', filename: 'stacktape.yml' };
  const resources = {
    web: {
      properties: {
        environment: [
          { name: 'STRIPE_KEY', value: "$Secret('orders-key')" },
          { name: 'PLAIN', value: 'x' }
        ]
      }
    }
  };
  const steps = (options: Partial<Parameters<typeof headlessNextSteps>[0]>) =>
    headlessNextSteps({
      configFile: file,
      resources,
      cli: 'npx stacktape',
      canPrompt: true,
      region: 'eu-west-1',
      platform: 'linux',
      ...options
    });
  const printed = (nextSteps: ReturnType<typeof steps>) =>
    savedConfigLines({ configFile: file, projectName: 'orders', regionChoice: 'eu-west-1', resources, nextSteps });

  it('names the secrets the deploy asks for', () => {
    const lines = printed(steps({})).join('\n');
    expect(lines).toContain('orders-key');
    expect(lines).not.toContain('secret set');
  });

  it("where nothing can ask, gives a command per secret that takes its value from the app's own variable", () => {
    const command = 'printf %s "$STRIPE_KEY" | npx stacktape secret set --secret-name orders-key --region eu-west-1';
    const next = steps({ canPrompt: false });
    expect(next.secretCommands).toEqual([command]);
    expect(printed(next)).toContain(`  ${command}`);
    expect(printed(next).at(-3)).toBe('  npx stacktape deploy --stage dev');
    expect(steps({ canPrompt: false, platform: 'win32', awsAccount: 'Dev' }).secretCommands).toEqual([
      '$env:STRIPE_KEY | npx stacktape secret set --secret-name orders-key --region eu-west-1 --aws-account Dev'
    ]);
  });

  it('installs what a TypeScript configuration imports, in the folder of the project', () => {
    const devDependency = { specifier: 'stacktape@4.2.0', installCommand: 'pnpm install' };
    expect(steps({ configFile: { ...file, devDependency }, directory: 'web', awsAccount: 'Dev' })).toEqual({
      directory: 'web',
      installCommand: 'pnpm install',
      secretCommands: [],
      deployCommand: 'npx stacktape deploy --stage dev --aws-account Dev'
    });
    expect(printed(steps({ directory: 'web' })).slice(-4, -2)).toEqual([
      '  cd web',
      '  npx stacktape deploy --stage dev'
    ]);
  });

  it('ends by saying that deploying needs no Stacktape account', () => {
    expect(printed(steps({})).at(-1)).toMatch(/^Stacktape deploys to your own AWS account using AWS credentials alone/);
  });

  it('says that prices are rounded when the listed ones do not add up', () => {
    const described = (resourceFlat: Record<string, number>, flatMonthly: number) =>
      describeResult(
        {
          composition: {
            config: { resources: { web: { type: 'web-service', properties: {} } } },
            gaps: [],
            unsetSettings: [],
            assumptions: []
          }
        } as unknown as Parameters<typeof describeResult>[0],
        {
          cli: 'stacktape',
          price: { monthly: '$62/mo', byResource: {}, region: 'eu-west-1', resourceFlat, flatMonthly }
        }
      ).join('\n');
    expect(described({ db: 27.5, bastion: 12.5, web: 21.6 }, 61.6)).toContain('rounded');
    expect(described({ db: 28, web: 34.2 }, 62.2)).not.toContain('rounded');
  });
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
