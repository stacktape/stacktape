import { hc } from 'hono/client';
import type { app } from './app';

/** A client with the types of the API's routes. Only types come from `app`, so no server code reaches the browser. */
export const createApiClient = (url: string) => hc<typeof app>(url);
