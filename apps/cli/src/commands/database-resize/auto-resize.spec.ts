import { describe, expect, test } from 'bun:test';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { AutoResizeDatabase } from '@helper-lambdas/databaseResize/contract';
import { readDeployedSizes } from '@domain-services/stacktape-features/database-resize/deployed-sizes';
import { CliError } from '@utils/errors';
import { decideDeployedSizes, keepRunningSizesInTemplate } from './auto-resize';

const DB = 'shop-prod-main';

const decide = ({
  withAutoResize = [] as string[],
  removed = [] as string[],
  running = 'db.t4g.micro',
  configured = 'db.t4g.medium',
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
  test('keeps the size it runs on, not instanceSize, and says so', async () => {
    const { result, said } = decide({ withAutoResize: ['main'] });
    expect(await result).toEqual({ [DB]: 'db.t4g.micro' });
    expect(said[0]).toContain('runs on db.t4g.micro, which autoResize chose');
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

  test('a rollback keeps the size autoResize chose, and says when the release does not use autoResize', () => {
    const database = { resourceName: 'main', kind: 'rds', instanceIds: [DB] } as AutoResizeDatabase;
    const template = {
      Resources: { MainDbInstance: { Type: 'AWS::RDS::DBInstance', Properties: { DBInstanceClass: 'db.t4g.medium' } } }
    } as unknown as CloudFormationTemplate;
    const lines = keepRunningSizesInTemplate({ template, databases: [database], running: { [DB]: 'db.t4g.micro' } });
    expect(
      (template.Resources.MainDbInstance as { Properties: { DBInstanceClass: string } }).Properties.DBInstanceClass
    ).toBe('db.t4g.micro');
    expect(lines[0]).toContain('does not use autoResize');
  });
});
