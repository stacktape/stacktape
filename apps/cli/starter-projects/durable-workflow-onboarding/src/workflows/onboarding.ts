import { defaultSerdes, withDurableExecution, type DurableContext } from '@aws/durable-execution-sdk-js';
import { sendEmail } from '../email';
import { getUser } from '../users';

export type OnboardingInput = { userId: string };

export type Approval = { approvedBy: string };

/**
 * Onboards a new user: a welcome email, a day of waiting, a teammate's approval, then tips.
 *
 * Each `context.step` runs once and AWS saves its result. When the run continues after a wait or a crash, Lambda runs
 * this function again from the top, and finished steps return their saved result instead of running again. So code
 * outside the steps must do the same thing every time: keep time, random values and outside calls inside steps.
 */
export const onboarding = async (event: OnboardingInput, context: DurableContext) => {
  const user = await context.step('load-user', async () => getUser(event.userId));

  // The email provider receives an idempotency key, so a retried step does not send the email twice.
  await context.step('send-welcome', async () =>
    sendEmail({
      to: user.email,
      subject: `Welcome, ${user.name}`,
      text: 'Thanks for signing up.',
      idempotencyKey: `welcome-${user.id}`
    })
  );

  // Waiting costs nothing: the function is not running while the run waits.
  await context.wait('wait-a-day', { days: 1 });

  // Waits for a teammate's answer: `stacktape workflow approve`, the Approve button in the Stacktape Console, or
  // POST /approvals with the callback ID from the email. `defaultSerdes` parses the answer as JSON; without it, the
  // answer is a string.
  const approval = await context.waitForCallback<Approval>(
    'manager-approval',
    async (callbackId, callbackContext) => {
      // Anyone with the callback ID can answer, so it goes only into the email, not into the logs.
      callbackContext.logger.info('Waiting for approval', { userId: user.id });
      await sendEmail({
        to: 'team@example.com',
        subject: `Approve the account of ${user.name}`,
        text: `Approve with: POST /approvals {"callbackId":"${callbackId}","approvedBy":"<your name>"}`,
        idempotencyKey: `approval-${user.id}`
      });
    },
    { timeout: { days: 7 }, serdes: defaultSerdes }
  );

  await context.step('send-tips', async () =>
    sendEmail({
      to: user.email,
      subject: 'Three tips for your first week',
      text: `Your account was approved by ${approval.approvedBy}.`,
      idempotencyKey: `tips-${user.id}`
    })
  );

  return { userId: user.id, approvedBy: approval.approvedBy };
};

export const handler = withDurableExecution(onboarding);
