import { describe, expect, test } from 'bun:test';
import type { FeatureState } from '@helper-lambdas/stage-runtime/stage-state';
import type { StagePowerSettings } from '@helper-lambdas/stagePower/contract';
import { FAKE_STAGE_SETTINGS, FAKE_WHEN_IDLE } from '@helper-lambdas/stagePower/fake-aws.fixture';
import { buildStageStatus, formatStageStatus } from './status';

/** `stage status` of a stage with `sleep.whenIdle`: why it sleeps, what woke it last, and Spot without capacity. */

const SETTINGS: StagePowerSettings = { ...FAKE_STAGE_SETTINGS, awakeHours: undefined, whenIdle: FAKE_WHEN_IDLE };
const NOW = Date.parse('2026-12-01T23:00:00Z');
const status = (state: FeatureState) =>
  buildStageStatus({ stage: 'preview', settings: SETTINGS, positivelyNonProduction: true, state, nowMs: NOW });

describe('stage status with whenIdle', () => {
  test('asleep because nobody used it', () => {
    const result = status({
      phase: 'asleep',
      data: {
        since: '2026-12-01T21:00:00.000Z',
        why: 'idle',
        request: { id: 'asleep-idle-1', target: 'asleep', source: 'idle', at: '2026-12-01T20:58:00.000Z' },
        lastWake: { by: 'visit', at: '2026-12-01T20:20:00.000Z', seconds: 74 }
      }
    });
    expect(result).toMatchObject({
      state: 'asleep',
      why: 'idle',
      whenIdle: { afterMinutes: 30 },
      lastWake: { by: 'visit', seconds: 74 },
      nextChange: null
    });
    const text = formatStageStatus(result);
    expect(text).toContain(
      "Nobody used it for 30 minutes. Opening its address or a message in a worker's queue wakes it."
    );
    expect(text).toContain("It stays asleep until someone opens its address, a message arrives in a worker's queue");
    expect(text).toContain('The last wake (by a visit to its address, Tue 1 Dec 20:20 (UTC)) took 1 min 14 s.');
  });

  test('awake after a visit or a queue message, until nobody uses it', () => {
    for (const [why, words] of [
      ['visit', 'Someone opened its address while it slept.'],
      ['work', "A message arrived in a worker's queue while it slept."]
    ] as const) {
      const text = formatStageStatus(status({ phase: 'awake', data: { since: '2026-12-01T22:50:00.000Z', why } }));
      expect(text).toContain(`${words} It goes to sleep once nobody has used it for 30 minutes.`);
    }
  });

  test('a wake that waits for Fargate Spot capacity says so', () => {
    const result = status({
      phase: 'waking',
      operation: {
        id: 'wake-1',
        kind: 'wake',
        startedAt: '2026-12-01T22:50:00.000Z',
        dueBy: '2026-12-01T23:30:00.000Z'
      },
      data: { spotShortage: { at: '2026-12-01T22:51:00.000Z', resourceNames: ['api'] } }
    });
    expect(result.spotShortage).toEqual({ since: '2026-12-01T22:51:00.000Z', resourceNames: ['api'] });
    expect(formatStageStatus(result)).toContain(
      'AWS has had no Fargate Spot capacity for api since Tue 1 Dec 22:51 (UTC).'
    );
  });
});
