import { LocalDurableTestRunner, WaitingOperationStatus } from '@aws/durable-execution-sdk-js-testing';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { sendEmail } from '../email';
import { handler } from './onboarding';

vi.mock('../email', () => ({ sendEmail: vi.fn(async () => ({ sent: true })) }));

// `skipTime` skips durable waits and retry delays, so the one-day wait takes no real time.
beforeAll(() => LocalDurableTestRunner.setupTestEnvironment({ skipTime: true }));
afterAll(() => LocalDurableTestRunner.teardownTestEnvironment());
beforeEach(() => vi.mocked(sendEmail).mockClear());

it('sends the welcome email, waits, asks for approval and sends tips', async () => {
  const runner = new LocalDurableTestRunner({ handlerFunction: handler });

  // Start the run without awaiting it: it stops at the approval step until the test answers.
  const running = runner.run({ payload: { userId: 'u_1' } });

  const approval = runner.getOperation('manager-approval');
  await approval.waitForData(WaitingOperationStatus.SUBMITTED);
  await approval.sendCallbackSuccess(JSON.stringify({ approvedBy: 'ana' }));

  const execution = await running;

  expect(execution.getStatus()).toBe('SUCCEEDED');
  expect(execution.getResult()).toEqual({ userId: 'u_1', approvedBy: 'ana' });
  expect(runner.getOperation('wait-a-day').getWaitDetails()?.waitSeconds).toBe(24 * 60 * 60);
  expect(vi.mocked(sendEmail).mock.calls.map(([email]) => email.idempotencyKey)).toEqual([
    'welcome-u_1',
    'approval-u_1',
    'tips-u_1'
  ]);
});

it('fails the run when the approval is rejected', async () => {
  const runner = new LocalDurableTestRunner({ handlerFunction: handler });
  const running = runner.run({ payload: { userId: 'u_2' } });

  const approval = runner.getOperation('manager-approval');
  await approval.waitForData(WaitingOperationStatus.SUBMITTED);
  await approval.sendCallbackFailure({ ErrorType: 'Rejected', ErrorMessage: 'Not a real company' });

  const execution = await running;

  expect(execution.getStatus()).toBe('FAILED');
  expect(vi.mocked(sendEmail).mock.calls.map(([email]) => email.idempotencyKey)).not.toContain('tips-u_2');
});
