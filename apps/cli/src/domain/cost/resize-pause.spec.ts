import { describe, expect, test } from 'bun:test';
import type { ChangeFinding, Finding } from '@stacktape/cost/findings';
import { createFakeRds } from '../database-resize/fake-rds';
import { withResizePause } from './resize-pause';

const DB = 'app-prod-db';
const GENERAL =
  'A plain resize restarts the database: about two minutes without connections. An eligible database moves with a pause of about 15 seconds instead (AWS Blue/Green): change `instanceSize`, then run `stacktape database resize`. The previous instance bills until the first deploy after 24 hours.';

const move = (overrides: Partial<ChangeFinding> = {}): Finding =>
  ({
    ruleId: 'oversized-database',
    kind: 'change',
    resourceName: 'db',
    physicalResourceId: DB,
    monthlySavingUsd: 12.24,
    warnings: [GENERAL, 'Peaks of the last two weeks say nothing about a month-end job.'],
    edits: [
      {
        resourceName: 'db',
        path: ['resources', 'db', 'properties', 'engine', 'properties', 'primaryInstance', 'instanceSize'],
        expect: [{ state: 'present', value: 'db.t4g.micro' }],
        set: { state: 'present', value: 'db.t4g.small' },
        stageScoped: true
      }
    ],
    ...overrides
  }) as unknown as Finding;

describe('whether a priced database move takes a short pause', () => {
  test('an eligible database is told the short pause, how to ask for it, and that the check changed nothing', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance({});
    const [finding] = await withResizePause([move()], fake.io.rds);
    expect(finding?.warnings).toEqual([
      'This database can move with a pause of about 15 seconds instead of about 120: change `instanceSize`, then run `stacktape database resize`, or deploy with `--database-resize short-pause` (about 25 minutes longer). The previous instance bills until the first deploy after 24 hours.',
      'Peaks of the last two weeks say nothing about a month-end job.'
    ]);
    expect(fake.callNames()).toEqual([]);
  });

  test('an ineligible database is told it needs a plain resize, and why', async () => {
    const fake = createFakeRds();
    fake.seedRdsInstance({});
    fake.instances.get(DB)!.IAMDatabaseAuthenticationEnabled = true;
    const [finding] = await withResizePause([move()], fake.io.rds);
    expect(finding?.warnings[0]).toStartWith(
      'This database needs a plain resize, about two minutes without connections: IAM'
    );
  });

  test('a check that fails says so; findings without a figure or of other rules are left as they are', async () => {
    const fake = createFakeRds();
    const refused = {
      ...fake.io.rds,
      describeInstance: async () => {
        throw Object.assign(new Error('no'), { name: 'AccessDenied' });
      }
    };
    const [failed, unpriced, other] = await withResizePause(
      [move(), move({ monthlySavingUsd: null }), move({ ruleId: 'oversized-fargate-service' })],
      refused
    );
    expect(failed?.warnings[0]).toContain('could not be checked (AccessDenied)');
    expect(unpriced?.warnings[0]).toBe(GENERAL);
    expect(other?.warnings[0]).toBe(GENERAL);
  });
});
