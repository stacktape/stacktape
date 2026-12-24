/**
 * The `reason` the API sends with a refusal, so a client can say what to do. Every CLI command loads these, so they
 * stay apart from the request schemas, which only a request needs.
 */

/** A `*.stacktape-app.com` name chosen in `customDomains`. */
export const STACKTAPE_APP_NAME_REFUSAL_REASON = 'STACKTAPE_APP_NAME_REFUSED';

/** A request outside the API key's scopes. */
export const API_KEY_SCOPE_REFUSAL_REASON = 'API_KEY_SCOPE';
