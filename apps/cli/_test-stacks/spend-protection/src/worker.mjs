import { setTimeout as sleep } from 'node:timers/promises';

/** Works two seconds on each message and logs about 1.5 KB. It never sends a message itself. */
export const handler = async (event) => {
  await sleep(2000);
  console.info(JSON.stringify({ processed: event.Records?.length ?? 0, padding: 'x'.repeat(1500) }));
  return {};
};
