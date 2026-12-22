import { describe, expect, test } from 'bun:test';
import { reportStageFeatureStateInputSchema } from '@stacktape/console-api/aws-identity';
import { emptyStageState, type StageStateRecord } from '../stage-runtime/stage-state';
import { consoleStateReport, createReportGate, UNCHANGED_REPORT_INTERVAL_MS } from './console-state';

const record: StageStateRecord = {
  ...emptyStageState(),
  generation: 41,
  features: {
    'stage-power': {
      phase: 'asleep',
      operation: { id: 'sleep-1', kind: 'sleep', startedAt: '2026-12-01T19:00:00Z', dueBy: '2026-12-01T19:30:00Z' },
      before: { services: [{ resourceName: 'api', desiredCount: 2 }] },
      failure: { operationId: 'sleep-0', kind: 'sleep', at: '2026-12-01T18:00:00Z', message: 'AWS refused.' },
      data: { since: '2026-12-01T19:02:00Z', why: 'schedule' }
    },
    'spend-stop': {
      phase: 'stopped',
      data: {
        formatVersion: 1,
        events: [{ eventId: 'e-1' }],
        stops: [
          {
            stopId: 's-1',
            before: { reservedConcurrency: 5 },
            plan: { planId: 'p-1', targets: [{ physicalId: 'fn' }] }
          },
          { stopId: 's-2', plan: { planId: 'p-3', targets: [{ physicalId: 'fn' }] } }
        ],
        baselines: { 'api:lambda': { usdPerHour: 0.2 } },
        firstSeen: { api: '2026-11-01T00:00:00Z' },
        identities: { api: 'arn-and-shape' }
      }
    },
    // Written by an earlier build that had automatic database resizing; this version has no such feature.
    ...({
      'database-resize': {
        phase: 'idle',
        data: { formatVersion: 1, proposals: [{ proposalId: 'm-1', plan: { fromClasses: {} }, facts: { cpu: 9 } }] }
      }
    } as StageStateRecord['features'])
  }
};
const report = () =>
  consoleStateReport({
    stackName: 'shop-staging',
    region: 'eu-west-1',
    readAt: new Date('2026-12-01T20:00:00Z'),
    workflows: [{ feature: 'stage-power', functionName: 'shop-staging-stp_stagePower' }],
    record
  });

describe('what the stage check tells the Console', () => {
  test('the phases, operations, failure messages and data leave; what restores and what only the workflows use stays', () => {
    const sent = report();
    expect(reportStageFeatureStateInputSchema.safeParse(sent).success).toBe(true);
    const text = JSON.stringify(sent);
    for (const internal of [
      'desiredCount',
      'reservedConcurrency',
      'targets',
      'baselines',
      'firstSeen',
      'identities',
      'fromClasses',
      'watch',
      '"facts"',
      'generation',
      'operationId'
    ]) {
      expect(text).not.toContain(internal);
    }
    const features = sent.record!.features as Record<string, { phase: string; data?: Record<string, unknown> }>;
    expect(features['stage-power']).toMatchObject({
      phase: 'asleep',
      operation: { id: 'sleep-1', kind: 'sleep', startedAt: '2026-12-01T19:00:00Z' },
      failure: { message: 'AWS refused.' },
      data: { why: 'schedule' }
    });
    expect(features['spend-stop']!.data).toMatchObject({ events: [{ eventId: 'e-1' }] });
    // A plan leaves with its ID only.
    expect((features['spend-stop']!.data as { stops: unknown[] }).stops).toEqual([
      { stopId: 's-1', plan: { planId: 'p-1' } },
      { stopId: 's-2', plan: { planId: 'p-3' } }
    ]);
  });
  test('an entry of a feature this version does not have is not sent', () => {
    expect(Object.keys(report().record?.features ?? {})).toEqual(['stage-power', 'spend-stop']);
  });
  test('a missing record is said as missing, with no record', () => {
    const sent = consoleStateReport({
      stackName: 's',
      region: 'eu-west-1',
      readAt: new Date(),
      workflows: [],
      record: undefined
    });
    expect([sent.record, sent.recordProblem]).toEqual([null, 'missing']);
  });
  test('the same state is sent again only after an hour; a change is sent at once', () => {
    const gate = createReportGate();
    const first = report();
    expect(gate.shouldSend(first, 0)).toBe(true);
    gate.sent(first, 0);
    // Read later, same state: the time of the read alone is no change.
    expect(gate.shouldSend({ ...first, readAt: '2026-12-01T20:05:00Z' }, 5 * 60_000)).toBe(false);
    expect(gate.shouldSend(first, UNCHANGED_REPORT_INTERVAL_MS)).toBe(true);
    expect(gate.shouldSend({ ...first, workflows: [] }, 60_000)).toBe(true);
  });
});
