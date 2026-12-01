import type { StageCheck } from '../types';

/**
 * The example check. It shows the shape of a check and changes nothing: once a tick it asks the example workflow to
 * record that it ran. Tests and the foundation's real-AWS scenario use it; no real stack has the `example` feature.
 *
 * A real check reads metrics or the clock here, compares the result with the feature's state, and starts a run only
 * when the stage should move to another state.
 */
export const exampleCheck: StageCheck = {
  feature: 'example',
  name: 'example',
  run: async ({ time, state, startRun, log }) => {
    // An operation in flight is the workflow's to finish. Starting another run would only wait for its lease.
    if (state?.operation && Date.parse(state.operation.dueBy) > time.getTime()) {
      log('an example operation is still running');
      return;
    }
    // One run per tick: the ID comes from the moment the tick began. A real check names a run after what it is for
    // (the night it puts the stage to sleep for, the attempt), so that a second tick for the same thing starts nothing.
    const runId = `example-${time
      .toISOString()
      .slice(0, 19)
      .replace(/[^0-9]/g, '')}`;
    const outcome = await startRun({ runId, action: 'touch' });
    log('example run', { runId, outcome });
  }
};
