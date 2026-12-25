import { expect, test } from 'bun:test';
import { toSessionManagerSession } from './ecs';

test('ECS Exec credentials retain the session-manager plugin field names and values', () => {
  expect(
    toSessionManagerSession({ sessionId: 'ecs-session', streamUrl: 'wss://local/session', tokenValue: 'test-token' })
  ).toEqual({ SessionId: 'ecs-session', StreamUrl: 'wss://local/session', TokenValue: 'test-token' });
});
