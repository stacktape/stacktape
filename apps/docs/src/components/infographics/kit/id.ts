import { createHash } from 'node:crypto';

/** A short ID for a drawing's markers and gradients, from what it draws, so writers never have to name one. */
export const drawingId = (prefix: string, drawn: unknown) =>
  `${prefix}-${createHash('sha256').update(JSON.stringify(drawn)).digest('hex').slice(0, 8)}`;
