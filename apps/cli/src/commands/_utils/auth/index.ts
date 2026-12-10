import { tuiManager } from '@application-services/tui-manager';
import { openBrowser } from '../browser';
import { describeOrganizations, organizationLabel, startApiKeyExchange } from './api-key-exchange';
import { startDeviceSignIn, type DeviceSignInFailure } from './device-authorization';

export type AuthResult = {
  success: boolean;
  apiKey?: string;
  error?: string;
};

/** What a failed browser sign-in tells the person: what happened, then what to do. */
export const deviceSignInFailureMessage = ({ reason, detail }: DeviceSignInFailure): string => {
  switch (reason) {
    case 'expired':
      return 'The sign-in code expired before it was approved. Run stacktape login again.';
    case 'denied':
      return 'The sign-in was denied in the Stacktape Console. Run stacktape login again to sign in.';
    case 'network':
      return 'Could not reach the Stacktape API. Check your internet connection, then run stacktape login again.';
    case 'failed':
      return `The sign-in did not finish${detail ? ` (${detail})` : ''}. Run stacktape login again.`;
  }
};

export const runAuthFlow = async ({
  command,
  openInBrowser = true,
  organizationId
}: {
  command: string;
  /** False with `--noBrowser`: the sign-in address is only printed. */
  openInBrowser?: boolean;
  /** `--organization-id`: the organization to sign in to when the account belongs to several. */
  organizationId?: string;
}): Promise<AuthResult> => {
  if (command !== 'login') {
    tuiManager.info(tuiManager.makeBold('Authentication required'));
  }

  const authMethod = await tuiManager.promptSelect({
    message: 'How would you like to sign in?',
    options: [
      {
        label: 'Sign in with the browser (Recommended)',
        value: 'browser',
        description: 'Approve this machine in the Stacktape Console. Works with every sign-in method.'
      },
      { label: 'Enter API key manually', value: 'apikey', description: 'Paste an API key created in the Console' }
    ],
    // Without a terminal to ask in, the browser sign-in still works: it only prints an address and a code.
    defaultValue: 'browser'
  });

  if (authMethod === 'apikey') {
    const apiKey = await tuiManager.promptText({
      isPassword: true,
      message: 'Enter your API key'
    });
    return { success: true, apiKey };
  }

  return runBrowserSignIn({ command, openInBrowser, organizationId });
};

const runBrowserSignIn = async ({
  command,
  openInBrowser,
  organizationId
}: {
  command: string;
  openInBrowser: boolean;
  organizationId: string | undefined;
}): Promise<AuthResult> => {
  const started = await startDeviceSignIn(organizationId === undefined ? {} : { organizationId });
  if (started.ok === false) {
    return { success: false, error: deviceSignInFailureMessage(started) };
  }

  tuiManager.info(`To sign in, open ${started.verificationUriComplete}`);
  tuiManager.info(
    `Your code is ${tuiManager.makeBold(started.userCode)}. Approve only if the Stacktape Console shows the same code.`
  );
  if (openInBrowser) {
    try {
      await openBrowser(started.verificationUriComplete);
      tuiManager.info('Opening your browser. If it does not open, use the address above on any device.');
    } catch {
      tuiManager.info('Could not open a browser here. Open the address above on any device.');
    }
  }

  // Ctrl+C stops polling. Process exit itself is owned by applicationManager's signal handler (TUI teardown,
  // cleanup hooks); exiting here would preempt it.
  let interrupted = false;
  const stop = () => {
    interrupted = true;
    started.cancel();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  const spinner = tuiManager.createSpinner({ text: 'Waiting for approval in the browser' });
  try {
    const outcome = await started.completed;
    if (outcome.ok === false) {
      spinner.error('Sign-in did not finish');
      return { success: false, error: deviceSignInFailureMessage(outcome) };
    }
    spinner.success({ text: 'Approved in the browser' });
    return await exchangeForApiKey({ sessionToken: outcome.sessionToken, command, organizationId });
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    started.cancel();
    // An interrupted login reports nothing: the process is already on its way out.
    if (interrupted) await new Promise<never>(() => {});
  }
};

const exchangeForApiKey = async ({
  sessionToken,
  command,
  organizationId
}: {
  sessionToken: string;
  command: string;
  organizationId: string | undefined;
}): Promise<AuthResult> => {
  let exchange: Awaited<ReturnType<typeof startApiKeyExchange>>;
  try {
    exchange = await startApiKeyExchange(sessionToken, organizationId === undefined ? {} : { organizationId });
  } catch (error) {
    return { success: false, error: `Could not create a CLI session: ${(error as Error).message}` };
  }

  if (exchange.status === 'failed') {
    return { success: false, error: exchange.error };
  }
  if (exchange.status === 'ready') {
    return { success: true, apiKey: exchange.apiKey };
  }

  // An agent or a script has no terminal to choose in. The sign-in is not kept after this process ends, so the answer
  // names the organizations and the flag that picks one on the next run.
  if (!tuiManager.isTTY) {
    return {
      success: false,
      error: `Your account belongs to several organizations, and there is no terminal to choose one in. Run stacktape ${command} again with ${tuiManager.prettyOption('organizationId')} set to one of: ${describeOrganizations(exchange.options)}.`
    };
  }

  const chosen = await tuiManager.promptSelect({
    message: 'Select the organization you want to use.',
    options: exchange.options.map((option) => ({ label: organizationLabel(option.name), value: option.id }))
  });
  try {
    return await exchange.complete(chosen);
  } catch (error) {
    return { success: false, error: `Could not create a CLI session: ${(error as Error).message}` };
  }
};
