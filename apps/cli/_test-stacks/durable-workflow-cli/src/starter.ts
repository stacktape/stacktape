// Imports the start helper from source: the canary proves the package before it is published.
import { approve, start } from '../../../../../packages/workflows/src/index';
import type { jobs } from './workflow';

type Request = { action: 'start'; id: string; note: string } | { action: 'approve'; callbackId: string; by: string };

export const handler = async (request: Request) => {
  if (request.action === 'start') {
    const id = await start<typeof jobs>('jobs', { case: 'quick', note: request.note }, { id: request.id });
    // Starting the same id with the same payload again must return it without a second run.
    const again = await start<typeof jobs>('jobs', { case: 'quick', note: request.note }, { id: request.id });
    return { id, again };
  }
  await approve(request.callbackId, { approvedBy: request.by });
  return { approved: request.callbackId };
};
