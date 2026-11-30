import { createHash } from 'node:crypto';

/**
 * The ID of the new run that repeats an earlier run. The CLI's `workflow rerun` and the Console's "Run again" and "Run
 * all failed again" use this one rule, so a batch started in one and retried in the other never starts an original
 * twice. It is workspace-only: the published package does not export it.
 *
 * AWS keeps a finished run's ID until its history expires and answers a new start with that ID with the old run, so a
 * rerun needs a new ID. The ID comes from the original run's ARN alone (the ARN holds the run's name and a UUID, so two
 * runs that shared a name get different IDs), and is the same every time: a repeated rerun finds the run it started
 * before. The suffix carries 80 bits of the ARN's SHA-256, so originals whose names share their first 41 characters
 * still get different IDs. Rerunning a rerun replaces its suffix instead of adding another one.
 */

/** `arn:aws:lambda:<region>:<account>:function:<name>:<version>/durable-execution/<run name>/<uuid>`. */
const RUN_NAME_IN_ARN = /:function:[^:/]+:[^:/]+\/durable-execution\/([A-Za-z0-9_-]{1,64})\/[^/]+$/;
const RERUN_SUFFIX = /-rerun-[0-9a-z]{16}$/;
/** AWS's limit on a run's name. */
const MAX_RUN_NAME_LENGTH = 64;

export const rerunRunId = (originalRunArn: string): string => {
  const name = RUN_NAME_IN_ARN.exec(originalRunArn)?.[1];
  if (!name) throw new TypeError(`Not the ARN of a durable workflow run: ${originalRunArn}`);
  const digest = createHash('sha256').update(originalRunArn).digest().subarray(0, 10);
  const suffix = `-rerun-${BigInt(`0x${digest.toString('hex')}`)
    .toString(36)
    .padStart(16, '0')}`;
  return `${name.replace(RERUN_SUFFIX, '').slice(0, MAX_RUN_NAME_LENGTH - suffix.length)}${suffix}`;
};
