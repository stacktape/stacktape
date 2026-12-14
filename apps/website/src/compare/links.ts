import { getConsoleUrl } from '@stacktape/analytics/marketing';

/** Where every comparison page's actions lead. */
export const OPEN_SOURCE_CLI = 'https://docs.stacktape.com/getting-started/open-source-cli';
export const SIGN_UP = getConsoleUrl({ path: '/sign-up', source: 'website', placement: 'content' });
