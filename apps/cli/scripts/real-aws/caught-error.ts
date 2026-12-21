/** A caught value as an Error. A canary reports and rethrows what it caught, and only an Error has a message and stack. */
export const asError = (value: unknown): Error => (value instanceof Error ? value : new Error(String(value)));
