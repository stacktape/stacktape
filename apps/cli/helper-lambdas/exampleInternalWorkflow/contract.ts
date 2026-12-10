/**
 * What the CLI and the example workflow share. Kept apart from the workflow's code, which the CLI must not load.
 */

/** The example's entry in the settings record (`exampleFeature.settings` in the CLI writes it). */
export type ExampleFeatureSettings = {
  /** The function to change. Always one of the stack's own functions, except in the test that proves the role refuses others. */
  targetFunctionArn: string;
  /** Test only: how long the run keeps the lease before it makes the change. At most 90. */
  holdSeconds?: number;
  /** Test only: how long the run stays in progress after it gave the lease back. */
  lingerSeconds?: number;
};

/** The fields above. A settings entry with any other field is refused before it is stored. */
export const EXAMPLE_SETTINGS_FIELDS = ['targetFunctionArn', 'holdSeconds', 'lingerSeconds'] as const;

/** The tag the example workflow puts on its target function. */
export const EXAMPLE_TAG_NAME = 'stacktape-example-touched';
/** A tag the example workflow removes and never sets: the call is allowed or refused, and changes nothing. */
export const EXAMPLE_UNUSED_TAG_NAME = 'stacktape-example-unused';

/**
 * The three calls of one touch. Each is allowed by another kind of role statement, so the real-AWS scenario proves for
 * every kind that the role does not reach a function of another stack:
 *
 * - `tag`: a statement on the function's ARN attribute (`stackResource.arnAttribute`).
 * - `untag`: a statement on an ARN written out with the function's name (`stackResource.arnFromTemplate`).
 * - `loop-setting`: a statement on every function that carries this stack's tag (`allowOnResourcesTaggedWithStack`).
 */
export const EXAMPLE_CALLS = ['tag', 'untag', 'loop-setting'] as const;
export type ExampleCall = (typeof EXAMPLE_CALLS)[number];
