import { approve, getRun, start } from '@stacktape/workflows';
import { Hono } from 'hono';
import { handle } from 'hono/aws-lambda';
import type { onboarding } from './workflows/onboarding';

const app = new Hono();

const USER_ID = /^[a-zA-Z0-9_-]{1,50}$/;

// Starts the onboarding run of a user. The run ID is derived from the user ID, so calling this twice for the same
// user returns the first run instead of starting a second one.
app.post('/users/:userId/onboarding', async (c) => {
  const userId = c.req.param('userId');
  if (!USER_ID.test(userId)) return c.json({ error: 'Use 1–50 letters, digits, "-" or "_" for the user ID.' }, 400);
  const runId = await start<typeof onboarding>('onboarding', { userId }, { id: `onboarding-${userId}` });
  return c.json({ runId }, 202);
});

// Reads the onboarding run of a user: its status, input and result.
app.get('/users/:userId/onboarding', async (c) => {
  const run = await getRun('onboarding', `onboarding-${c.req.param('userId')}`);
  if (!run) return c.json({ error: 'This user has no onboarding run.' }, 404);
  return c.json(run);
});

// Answers the approval step. The workflow sends the callback ID in the approval email; `stacktape workflow show` shows it too.
app.post('/approvals', async (c) => {
  const { callbackId, approvedBy }: { callbackId?: string; approvedBy?: string } = await c.req
    .json()
    .catch(() => ({}));
  if (!callbackId || !approvedBy) return c.json({ error: 'Send JSON with "callbackId" and "approvedBy".' }, 400);
  await approve(callbackId, { approvedBy });
  return c.json({ approved: true });
});

export const handler = handle(app);
