/**
 * Marker replaced by the CLI's asset-replacement custom resource when it injects environment
 * variables into a generated Lambda@Edge wrapper.
 */
export const EDGE_LAMBDA_ENV_ASSET_REPLACER_PLACEHOLDER = '"{{_STP_INJ_ENV_}}"';

/** Headers CloudFront adds for an SSR server function. The wrappers check and remove them before the framework runs. */
export const SSR_ORIGIN_VERIFY_HEADER = 'x-stacktape-origin-verify';
export const SSR_ORIGINAL_URI_HEADER = 'x-stacktape-original-uri';
/** Environment variables that carry the expected origin secret and the end of the switch-over grace period. */
export const SSR_ORIGIN_SECRET_ENV = 'STP_ORIGIN_VERIFY_SECRET';
export const SSR_ORIGIN_GRACE_UNTIL_ENV = 'STP_ORIGIN_VERIFY_GRACE_UNTIL';
