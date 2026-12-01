/**
 * What the CLI and the example workflow share. Kept apart from the workflow's code, which the CLI must not load.
 */

/** The example's entry in the settings record (`exampleFeature.settings` in the CLI writes it). */
export type ExampleFeatureSettings = {
  /** The function to tag. Always one of the stack's own functions, except in the test that proves the role refuses others. */
  targetFunctionArn: string;
  /** Test only: how long the run keeps the lease before it makes the change. At most 90. */
  holdSeconds?: number;
  /** Test only: how long the run stays in progress after it gave the lease back. */
  lingerSeconds?: number;
};

/** The tag the example workflow puts on its target function. */
export const EXAMPLE_TAG_NAME = 'stacktape-example-touched';
