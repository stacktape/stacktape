import { approve, start } from '@stacktape/workflows';
import { Hono } from 'hono';
import { handle } from 'hono/aws-lambda';
import type { onboarding } from './workflows/onboarding';

const app = new Hono();

const USER_ID = /^[a-zA-Z0-9_-]{1,50}$/;

// This API has no sign-in, to keep the example short. Put it behind your app's auth before real use.

// Starts the onboarding run of a user. The run ID is derived from the user ID, so calling this twice for the same
// user returns the first run instead of starting a second one. Follow the run with `stacktape workflow show` or in
// the Stacktape Console: a run holds its input and result, so this public API does not return it.
app.post('/users/:userId/onboarding', async (c) => {
  const userId = c.req.param('userId');
  if (!USER_ID.test(userId)) return c.json({ error: 'Use 1–50 letters, digits, "-" or "_" for the user ID.' }, 400);
  const runId = await start<typeof onboarding>('onboarding', { userId }, { id: `onboarding-${userId}` });
  return c.json({ runId }, 202);
});

// Answers the approval step with the callback ID the workflow sends in the approval email. It works once `sendEmail`
// sends real email; until then, approve with `stacktape workflow approve` or in the Stacktape Console.
app.post('/approvals', async (c) => {
  const { callbackId, approvedBy }: { callbackId?: string; approvedBy?: string } = await c.req
    .json()
    .catch(() => ({}));
  if (!callbackId || !approvedBy) return c.json({ error: 'Send JSON with "callbackId" and "approvedBy".' }, 400);
  await approve(callbackId, { approvedBy });
  return c.json({ approved: true });
});

export const handler = handle(app);
