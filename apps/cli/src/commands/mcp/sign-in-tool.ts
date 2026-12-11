import { childCliCredentialEnvironment } from '@application-services/global-state-manager/runner-credentials';
import { stacktapeConsoleUrl } from '../../config/params';
import { identityFrom } from '../../init/deploy/stacktape-account';
import {
  createWizardSignIn,
  type WizardSignInDependencies,
  type WizardSignInErrorCode
} from '../../init/server/wizard-sign-in';
import { organizationLabel } from '../_utils/auth/api-key-exchange';
import { createWizardSignInDependencies } from '../init/wizard-sign-in';
import type { ToolOutput } from './tool-output';

/**
 * Signing in to the Stacktape Console from inside an agent session (`stacktape_sign_in`).
 *
 * A remote MCP server answers an unauthenticated client with HTTP 401, and the agent's UI offers a sign-in. This
 * server is a local process with nothing to refuse, so it offers the next best thing: it starts the browser sign-in
 * `stacktape login` uses (a device code approved on the Console's `/device` page) and hands the address and the code to
 * the agent to show. The person never leaves the conversation for a terminal.
 *
 * The steps are the init wizard's (`createWizardSignIn`): waiting for the approval, choosing an organization, saving
 * the key where `stacktape login` saves it. This module adds what a tool call needs: one attempt per MCP process,
 * a bounded wait, and results an agent can act on.
 *
 * What keeps this no worse than `stacktape login` in a terminal:
 * - A sign-in starts only from `action=start`. A failed command never starts one.
 * - The tool takes no address and no code. The address comes from the Stacktape API and must be on the Console this
 *   CLI talks to.
 * - The key goes from the API to this machine's credential store. The device code, the session token and the key never
 *   reach a tool result.
 * - The browser is not opened from here: the agent may run on another machine, and the person should see what they
 *   are asked to approve before a page opens.
 */

export const SIGN_IN_ACTIONS = ['start', 'status', 'organization', 'cancel'] as const;
export type SignInAction = (typeof SIGN_IN_ACTIONS)[number];

const DEFAULT_WAIT_SECONDS = 30;
/** Below the tool-call limit of the strictest clients (60 seconds). */
const MAX_WAIT_SECONDS = 45;
/** An attempt this close to its expiry is replaced on the next start instead of being shown again. */
const REUSE_MARGIN_MS = 60_000;
const ACCOUNT_CHECK_TIMEOUT_MS = 30_000;

type AccountCheck = { signedIn: boolean; detail: string; email?: string; organization?: string };

export type SignInToolDependencies = {
  /** The Stacktape API calls of the sign-in. Defaults to the ones `stacktape login` and the init wizard make. */
  signIn?: WizardSignInDependencies;
  /** Whether this server was started with `STACKTAPE_API_KEY`, which every command it runs uses before a stored key. */
  hasEnvironmentApiKey?: () => boolean;
  /** The origin of the Console the sign-in page must be on. */
  consoleOrigin?: () => string;
};

/** Runs `whoami` the way every later command runs, so "signed in" means the next command will be. */
type RunWhoami = (options: { timeoutMs: number }) => Promise<{ ok: boolean; message: string; data?: unknown }>;

const SHOW_LINK_ACTIONS = [
  'Show the user data.signIn.link exactly as returned, and data.signIn.code on its own line. Do not shorten, rewrite or re-encode the link, and do not open or fetch it yourself.',
  'Tell the user: open the link, sign in to Stacktape, and approve only if you asked to sign in here and the page shows the same code.',
  'When the user says they approved, call stacktape_sign_in action=status. It waits for the approval for up to 45 seconds.'
];

const START_AGAIN = 'To try again, call stacktape_sign_in action=start: it returns a new link and code.';
const TERMINAL_FALLBACK =
  'The user can sign in from their own terminal instead: stacktape login. Never ask for an API key in chat.';

const failureOutput = ({
  code,
  message,
  accountDetail
}: {
  code: WizardSignInErrorCode;
  /** The wizard's sentence for the failure: what happened, then what to do. */
  message: string;
  /** What `whoami` said when the saved sign-in did not work. */
  accountDetail: string | undefined;
}): ToolOutput => {
  switch (code) {
    case 'expired':
      return {
        ok: false,
        code: 'SIGN_IN_EXPIRED',
        message: 'The sign-in code expired before it was approved. Nothing changed on this machine.',
        nextActions: [START_AGAIN]
      };
    case 'denied':
      return {
        ok: false,
        code: 'SIGN_IN_DENIED',
        message: 'The sign-in was denied in the Stacktape Console. Nothing changed on this machine.',
        nextActions: ['Do not start another sign-in unless the user asks for one.']
      };
    case 'network':
      return {
        ok: false,
        code: 'SIGN_IN_NETWORK_ERROR',
        message: 'Could not reach the Stacktape API, so the sign-in did not finish.',
        nextActions: [START_AGAIN, TERMINAL_FALLBACK]
      };
    case 'not-confirmed':
      return {
        ok: false,
        code: 'SIGN_IN_NOT_CONFIRMED',
        message: `The sign-in was approved and saved, but the account check on this machine still fails${accountDetail ? `: ${accountDetail}` : '.'}`,
        nextActions: [START_AGAIN, TERMINAL_FALLBACK]
      };
    default:
      return { ok: false, code: 'SIGN_IN_FAILED', message, nextActions: [START_AGAIN, TERMINAL_FALLBACK] };
  }
};

export type SignInTool = {
  handle: (request: {
    action: SignInAction;
    organizationId?: string;
    waitSeconds?: number;
    signal?: AbortSignal;
  }) => Promise<ToolOutput>;
  /** Abandons the attempt in progress. */
  close: () => void;
};

export const createSignInTool = ({
  runWhoami,
  dependencies = {}
}: {
  runWhoami: RunWhoami;
  dependencies?: SignInToolDependencies;
}): SignInTool => {
  // The released CLI takes the key out of its environment at startup and remembers it for its children. The source
  // server (`scripts/dev.ts`) skips that startup, and its children inherit the variable itself.
  const hasEnvironmentApiKey =
    dependencies.hasEnvironmentApiKey ??
    (() => 'STACKTAPE_API_KEY' in childCliCredentialEnvironment() || Boolean(process.env.STACKTAPE_API_KEY));
  const consoleOrigin = dependencies.consoleOrigin ?? (() => new URL(stacktapeConsoleUrl()).origin);
  // Created on first use: the default reads the CLI's global state, which a docs-only session never needs.
  let signInDependencies: WizardSignInDependencies | undefined;
  const signIn = () => (signInDependencies ??= dependencies.signIn ?? createWizardSignInDependencies());

  /** Who the finished attempt signed in as. Cleared by the next start and by cancel. */
  let signedInAs: AccountCheck | undefined;
  /** What `whoami` said when the saved sign-in did not work. */
  let accountDetail: string | undefined;
  /** The device code is being requested. The flow still reads "signed out" at this point. */
  let starting = false;
  /** The approved key is being stored. From here on the sign-in has changed this machine and cannot be cancelled. */
  let committing = false;
  /** The key is saved and `whoami` is running. The flow already reads "signed out" at this point. */
  let confirming = false;
  /** Incremented by every cancel, so a start that was still queued when the user cancelled does not begin. */
  let cancellations = 0;
  let waiters: Array<() => void> = [];
  const notify = () => {
    for (const wake of waiters.splice(0)) wake();
  };

  const flow = createWizardSignIn({
    dependencies: {
      start: async () => {
        const started = await signIn().start();
        if (started.ok === false) return started;
        const expectedOrigin = consoleOrigin();
        const onConsole = [started.verificationUri, started.verificationUriComplete].every((address) => {
          try {
            return new URL(address).origin === expectedOrigin;
          } catch {
            return false;
          }
        });
        if (!onConsole) {
          started.cancel();
          return {
            ok: false,
            code: 'failed',
            detail: `the Stacktape API returned a sign-in address outside ${expectedOrigin}`
          };
        }
        return started;
      },
      exchange: (sessionToken) => signIn().exchange(sessionToken),
      saveApiKey: async (apiKey) => {
        committing = true;
        try {
          await signIn().saveApiKey(apiKey);
        } catch (error) {
          committing = false;
          throw error;
        }
      }
    },
    onChange: notify,
    confirmAccount: async () => {
      confirming = true;
      try {
        const result = await runWhoami({ timeoutMs: ACCOUNT_CHECK_TIMEOUT_MS }).catch((error: unknown) => ({
          ok: false,
          message: error instanceof Error ? error.message : 'The account check failed.',
          data: undefined
        }));
        const account: AccountCheck = result.ok
          ? { signedIn: true, detail: result.message, ...identityFrom(result.data) }
          : { signedIn: false, detail: result.message };
        signedInAs = account.signedIn ? account : undefined;
        accountDetail = account.signedIn ? undefined : account.detail;
        return account;
      } finally {
        confirming = false;
        committing = false;
      }
    }
  });

  /** Approved: the key is being issued, stored or checked. */
  const isFinishing = () => committing || confirming || flow.state().step === 'finishing';
  const isPending = () => starting || isFinishing() || flow.state().step === 'waiting';

  const describe = (): ToolOutput => {
    const state = flow.state();
    // Checked first: while the key is stored the flow still reads "waiting", and after it "signed out".
    if (isFinishing()) {
      return {
        ok: true,
        code: 'SIGN_IN_PENDING',
        message: 'The sign-in was approved. Checking the account on this machine.',
        data: { signIn: { status: 'checking-account' } },
        nextActions: ['Call stacktape_sign_in action=status again.']
      };
    }
    if (state.step === 'waiting') {
      const expiresInSeconds = Math.max(0, Math.round((state.expiresAt - Date.now()) / 1000));
      return {
        ok: true,
        code: 'SIGN_IN_PENDING',
        message: `Waiting for the user to approve the sign-in in the browser. The code expires in ${Math.ceil(expiresInSeconds / 60)} min.`,
        data: {
          signIn: {
            status: 'waiting-for-approval',
            link: state.verificationUriComplete,
            code: state.userCode,
            expiresAt: new Date(state.expiresAt).toISOString(),
            expiresInSeconds
          }
        },
        nextActions: SHOW_LINK_ACTIONS
      };
    }
    if (state.step === 'needs-organization') {
      return {
        ok: !state.error,
        code: 'SIGN_IN_CHOOSE_ORGANIZATION',
        message: `The sign-in was approved. The account belongs to several organizations, and this machine works in one.${state.error ? ` ${state.error.message}` : ''}`,
        data: {
          signIn: {
            status: 'choose-organization',
            organizations: state.organizations.map(({ id, name }) => ({ id, name: organizationLabel(name) }))
          }
        },
        nextActions: [
          'Show the user the organization names and ask which one to use. Do not choose for them.',
          'Then call stacktape_sign_in action=organization with organizationId set to the ID of their choice.',
          // The approval is a short-lived session. Once it has run out, only a new approval helps.
          ...(state.error ? [`If the choice fails again, the approval has run out. ${START_AGAIN}`] : [])
        ]
      };
    }
    if (starting) {
      return {
        ok: true,
        code: 'SIGN_IN_PENDING',
        message: 'The sign-in is starting.',
        data: { signIn: { status: 'starting' } },
        nextActions: ['Call stacktape_sign_in action=status again for the link and the code.']
      };
    }
    if ('error' in state && state.error) return failureOutput({ ...state.error, accountDetail });
    if (signedInAs) {
      const who = [
        signedInAs.email,
        signedInAs.organization && `organization ${organizationLabel(signedInAs.organization)}`
      ]
        .filter(Boolean)
        .join(', ');
      return {
        ok: true,
        code: 'SIGNED_IN',
        message: `This machine is signed in to Stacktape${who ? ` as ${who}` : ''}.`,
        data: {
          signIn: {
            status: 'signed-in',
            ...(signedInAs.email ? { email: signedInAs.email } : {}),
            ...(signedInAs.organization ? { organization: organizationLabel(signedInAs.organization) } : {})
          }
        },
        nextActions: [
          'Run the command that needed the sign-in again, with its usual plan and confirmation steps.',
          'To add the stacks of an AWS account to the Console, the user runs stacktape connect in their own terminal.'
        ]
      };
    }
    return {
      ok: false,
      code: 'NO_SIGN_IN_IN_PROGRESS',
      message: 'No sign-in is in progress in this MCP server.',
      nextActions: [
        'If the user wants to sign in, call stacktape_sign_in action=start.',
        'To see who this machine is signed in as, run stacktape_cli action=run command="whoami".'
      ]
    };
  };

  const waitForChange = (milliseconds: number, signal: AbortSignal | undefined) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        waiters = waiters.filter((waiter) => waiter !== done);
        resolve();
      };
      const timer = setTimeout(done, milliseconds);
      signal?.addEventListener('abort', done, { once: true });
      waiters.push(done);
    });

  /**
   * Agents call tools in parallel. Two starts at once must not ask for two codes, so the calls that change the attempt
   * run one after another, and the second one finds the first one's link.
   */
  let lastChange: Promise<unknown> = Promise.resolve();
  const oneAtATime = <Result>(change: () => Promise<Result>): Promise<Result> => {
    const run = lastChange.then(change, change);
    lastChange = run.catch(() => {});
    return run;
  };

  return {
    close: () => {
      flow.reset();
      signedInAs = undefined;
      notify();
    },
    handle: async ({ action, organizationId, waitSeconds, signal }) => {
      if (action === 'cancel') {
        if (committing || confirming) {
          return {
            ok: false,
            code: 'SIGN_IN_ALREADY_APPROVED',
            message:
              'The sign-in was already approved in the browser and is being saved on this machine, so it can no longer be cancelled.',
            nextActions: [
              'Call stacktape_sign_in action=status for the result.',
              'To sign this machine out again, the user runs stacktape logout in their own terminal.'
            ]
          };
        }
        const wasPending = starting || flow.state().step !== 'signed-out';
        cancellations += 1;
        flow.reset();
        signedInAs = undefined;
        notify();
        return {
          ok: true,
          code: wasPending ? 'SIGN_IN_CANCELLED' : 'NO_SIGN_IN_IN_PROGRESS',
          message: wasPending
            ? 'The sign-in was cancelled. Nothing changed on this machine.'
            : 'No sign-in was in progress.'
        };
      }

      if (action === 'start') {
        if (hasEnvironmentApiKey()) {
          return {
            ok: false,
            code: 'ENVIRONMENT_API_KEY_IN_USE',
            message:
              'This MCP server was started with STACKTAPE_API_KEY in its environment. Every command it runs uses that key before a stored sign-in, so signing in here would change nothing.',
            nextActions: [
              'Tell the user to replace or remove STACKTAPE_API_KEY in the MCP server configuration of their coding agent, outside this conversation, and then restart the agent.',
              'Never ask the user to paste an API key into chat.'
            ]
          };
        }
        const requestedAfter = cancellations;
        const cancelled = (): ToolOutput => ({
          ok: true,
          code: 'SIGN_IN_CANCELLED',
          message: 'The sign-in was cancelled. Nothing changed on this machine.'
        });
        return oneAtATime(async () => {
          // Cancelled while this start waited for an earlier one: the user no longer wants a sign-in.
          if (requestedAfter !== cancellations) return cancelled();
          const state = flow.state();
          // A second start shows the attempt already in progress, so an agent that asks twice does not leave the user
          // with two codes of which only the newer one works.
          if (isFinishing()) return describe();
          // A choice that failed may have outlived its approval; then only a new approval helps.
          if (state.step === 'needs-organization' && !state.error) return describe();
          if (state.step === 'waiting' && state.expiresAt - Date.now() > REUSE_MARGIN_MS) return describe();
          signedInAs = undefined;
          starting = true;
          try {
            await flow.handle({ kind: 'start' });
          } finally {
            starting = false;
            notify();
          }
          return requestedAfter === cancellations ? describe() : cancelled();
        });
      }

      if (action === 'organization') {
        return oneAtATime(async () => {
          const state = flow.state();
          if (state.step !== 'needs-organization') return describe();
          if (!organizationId || !state.organizations.some(({ id }) => id === organizationId)) {
            return {
              ...describe(),
              ok: false,
              code: 'VALIDATION_ERROR',
              message: organizationId
                ? `${organizationId} is not one of the organizations offered. Pass the ID of the organization the user chose.`
                : 'Missing organizationId: the ID of the organization the user chose.'
            };
          }
          await flow.handle({ kind: 'organization', organizationId });
          // A status call waiting meanwhile is woken by the approval only; the choice finishes here.
          notify();
          return describe();
        });
      }

      if (isPending()) {
        const seconds =
          typeof waitSeconds === 'number' && Number.isFinite(waitSeconds)
            ? Math.max(0, Math.min(waitSeconds, MAX_WAIT_SECONDS))
            : DEFAULT_WAIT_SECONDS;
        const deadline = Date.now() + seconds * 1000;
        // Woken by every change: the approval, then the account check. Waits on until neither is under way.
        while (isPending() && Date.now() < deadline) {
          await waitForChange(deadline - Date.now(), signal);
          // The client cancelled the call. The sign-in itself goes on; a later status call reports it.
          if (signal?.aborted) break;
        }
      }
      return describe();
    }
  };
};
