import { describe, expect, test } from 'bun:test';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { AutoResizeDatabase } from '@helper-lambdas/databaseResize/contract';
import { readDeployedSizes } from '@domain-services/stacktape-features/database-resize/deployed-sizes';
import { CliError } from '@utils/errors';
import { decideDeployedSizes, keepRunningSizesInTemplate, readDeployedAutoResize } from './auto-resize';

const DB = 'shop-prod-main';

const decide = ({
  withAutoResize = [] as string[],
  removed = [] as string[],
  running = 'db.t4g.micro',
  configured = 'db.t4g.medium',
  // What the deployed template names: by default the size the database ran on at the last deploy.
  templated = 'db.t4g.small',
  moving = false,
  bounds = { smallest: 'db.t4g.micro', largest: 'db.t4g.medium' },
  resizeToConfiguredSize = false,
  canAsk = false,
  answer = false
}) => {
  const said: string[] = [];
  const asked: string[] = [];
  const result = decideDeployedSizes({
    withAutoResize,
    removed,
    sizesOf: async () => ({
      configured: { [DB]: configured },
      running: { [DB]: running },
      templated: { [DB]: templated },
      moving,
      bounds,
      differing: running === configured ? [] : [DB]
    }),
    resizeToConfiguredSize,
    canAsk,
    confirm: async (message) => {
      asked.push(message);
      return answer;
    },
    info: (message) => said.push(message),
    warn: (message) => said.push(message),
    flagName: '--resize-to-configured-size'
  });
  return { result, said, asked };
};

describe('a deploy of a database with autoResize', () => {
  test('keeps the size the deployed template names, so CloudFormation has no size to change or roll back', async () => {
    const { result, said } = decide({ withAutoResize: ['main'] });
    expect(await result).toEqual({ [DB]: 'db.t4g.small' });
    expect(said).toEqual([
      'Database main runs on db.t4g.micro. While autoResize is on, a deploy keeps the size it runs on: instanceSize (db.t4g.medium) is only the size it is created with.'
    ]);
  });

  test('a resize that is half-way is finished by the deploy, which records the size it moves to', async () => {
    expect(await decide({ withAutoResize: ['main'], moving: true }).result).toEqual({ [DB]: 'db.t4g.micro' });
  });

  test('a database above `largest` is kept, and the deploy never says autoResize chose that size', async () => {
    const { result, said } = decide({ withAutoResize: ['main'], running: 'db.t4g.large', templated: 'db.t4g.large' });
    expect(await result).toEqual({ [DB]: 'db.t4g.large' });
    expect(said).toEqual([
      'Database main runs on db.t4g.large, above the largest size autoResize allows (db.t4g.medium). This deploy keeps db.t4g.large; autoResize proposes the move to db.t4g.medium.'
    ]);
  });
});

describe('a deploy that removes autoResize from a database that runs on another size', () => {
  test('in CI it stops and names both ways out; it never resizes back by itself', async () => {
    const error = (await decide({ removed: ['main'] }).result.catch((caught: unknown) => caught)) as CliError;
    expect(error).toBeInstanceOf(CliError);
    expect(error.message).toContain('does not resize a database back without your decision');
    expect(error.hints?.join('\n')).toContain('set instanceSize to db.t4g.micro');
    expect(error.hints?.join('\n')).toContain('--resize-to-configured-size');
  });

  test('in a terminal it asks; "no" stops, "yes" lets the deploy resize to the config', async () => {
    const declined = decide({ removed: ['main'], canAsk: true, answer: false });
    await expect(declined.result).rejects.toThrow('stopped before it changed anything');
    expect(declined.asked[0]).toContain('Resize main to db.t4g.medium?');
    expect(await decide({ removed: ['main'], canAsk: true, answer: true }).result).toEqual({});
  });

  test('with the flag it resizes to the config without asking', async () => {
    const { result, asked, said } = decide({ removed: ['main'], resizeToConfiguredSize: true, canAsk: true });
    expect(await result).toEqual({});
    expect(asked).toEqual([]);
    expect(said[0]).toContain('resizes it to db.t4g.medium');
  });

  test('a database already on its configured size needs no decision', async () => {
    expect(await decide({ removed: ['main'], running: 'db.t4g.medium' }).result).toEqual({});
  });

  test('when the template already names instanceSize, CloudFormation cannot resize it: the deploy stops and says how', async () => {
    for (const options of [{}, { resizeToConfiguredSize: true }, { canAsk: true, answer: true }]) {
      const { result, asked } = decide({ removed: ['main'], templated: 'db.t4g.medium', ...options });
      const error = (await result.catch((caught: unknown) => caught)) as CliError;
      expect(error.code).toBe('DATABASE_AUTO_RESIZE_REMOVED');
      expect(error.message).toContain('already names db.t4g.medium, so CloudFormation would not resize it');
      expect(error.hints).toEqual([
        'To keep db.t4g.micro, set instanceSize to db.t4g.micro in the config and deploy again.',
        'To resize it to db.t4g.medium, set instanceSize to db.t4g.micro and deploy, then set it to db.t4g.medium and deploy again. That deploy resizes it.'
      ]);
      expect(asked).toEqual([]);
    }
  });
});

describe('which databases the deployed release has autoResize on for', () => {
  test('a settings record that cannot be read stops the deploy instead of counting as no autoResize', async () => {
    for (const read of [async () => Promise.reject(new Error('Access Denied')), async () => undefined]) {
      const error = (await readDeployedAutoResize({ revision: 'r-7', read }).catch(
        (caught: unknown) => caught
      )) as CliError;
      expect(error).toBeInstanceOf(CliError);
      expect(error.code).toBe('DATABASE_AUTO_RESIZE_SETTINGS_UNREADABLE');
    }
  });

  test('a release without stage settings has none', async () => {
    expect(await readDeployedAutoResize({ revision: undefined, read: async () => undefined })).toEqual([]);
  });
});

describe('the sizes a deploy or rollback keeps', () => {
  test('a resize that is half-way counts with the size it moves to', async () => {
    const sizes = await readDeployedSizes({
      resourceName: 'main',
      instanceIds: [DB],
      describeInstanceClass: async () => 'db.t4g.small',
      record: {
        version: 1,
        databases: {
          main: {
            kind: 'rds',
            phase: 'in-progress',
            startedAt: '',
            updatedAt: '',
            targets: { [DB]: 'db.t4g.micro' },
            classesBefore: { [DB]: 'db.t4g.small' }
          }
        }
      }
    });
    expect(sizes).toEqual({ [DB]: 'db.t4g.micro' });
  });

  const database = { resourceName: 'main', kind: 'rds', instanceIds: [DB] } as AutoResizeDatabase;
  const templateWith = (size: string, withAutoResize: boolean) =>
    ({
      Resources: {
        MainDbInstance: { Type: 'AWS::RDS::DBInstance', Properties: { DBInstanceClass: size } },
        ...(withAutoResize && { StpDatabaseResizeFunction: { Type: 'AWS::Lambda::Function', Properties: {} } })
      }
    }) as unknown as CloudFormationTemplate;
  const sizeIn = (template: CloudFormationTemplate) =>
    (template.Resources.MainDbInstance as { Properties: { DBInstanceClass: string } }).Properties.DBInstanceClass;

  test('a rollback to a release with autoResize keeps the size the deployed template names: CloudFormation changes none', () => {
    const restored = templateWith('db.t4g.medium', true);
    const lines = keepRunningSizesInTemplate({
      template: restored,
      databases: [database],
      running: { [DB]: 'db.t4g.micro' },
      deployedTemplate: templateWith('db.t4g.small', true)
    });
    expect(sizeIn(restored)).toBe('db.t4g.small');
    expect(lines).toEqual([
      'Database main keeps db.t4g.micro, the size it runs on. The release you roll back to had db.t4g.medium.'
    ]);
  });

  test('a rollback to a release without autoResize records the size the database runs on, and says so', () => {
    const restored = templateWith('db.t4g.medium', false);
    const lines = keepRunningSizesInTemplate({
      template: restored,
      databases: [database],
      running: { [DB]: 'db.t4g.micro' },
      deployedTemplate: templateWith('db.t4g.small', true)
    });
    expect(sizeIn(restored)).toBe('db.t4g.micro');
    expect(lines[0]).toContain('does not use autoResize');
  });
});
