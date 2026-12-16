import { createApiClient } from '@app/api/client';

declare global {
  interface Window {
    /** Set by Stacktape when it deploys the site. */
    STP_INJECTED_ENV?: { API_URL: string };
  }
}

export const api = createApiClient(
  window.STP_INJECTED_ENV?.API_URL ?? import.meta.env.VITE_API_URL ?? 'http://localhost:3000'
);
