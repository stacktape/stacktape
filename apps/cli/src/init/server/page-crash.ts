/**
 * A crash the wizard's page reports about itself, reduced to what may leave this machine.
 *
 * The page sends what the browser gave it. Everything is read here through closed shapes, because it ends up in
 * telemetry: the type and the function names only as identifiers, and of the stack only the places inside our own
 * bundle. A stack without any is not ours, such as a browser extension's, and is no crash of the wizard.
 */

export type PageCrashFrame = { functionName: string; file: string; line: number; column: number };

export type PageCrash = {
  type: string;
  message: string;
  /** Outermost call first, as PostHog orders them. */
  frames: PageCrashFrame[];
  screen: string;
  /** The step could not be drawn. Otherwise the page went on working. */
  stopped: boolean;
};

const MAX_FRAMES = 30;

/** Chrome: `at Name (http://127.0.0.1:1/assets/index.js:1:2)`. Firefox and Safari: `Name@http://…/assets/index.js:1:2`. */
const FRAME = /^(?:at )?(?:(.*?)(?: \(|@))?https?:\/\/127\.0\.0\.1:\d+\/(assets\/[\w.-]+\.js):(\d+):(\d+)\)?$/;

const framesOf = (stack: string): PageCrashFrame[] =>
  stack
    .split('\n')
    .slice(0, 100)
    .flatMap((line) => {
      const match = FRAME.exec(line.trim().slice(0, 500));
      if (match === null) return [];
      // Only the identifier: Chrome can append the property a function was called through, which can be a name of the
      // user's own (`render [as orders-api]`).
      const functionName = /^(?:async |new )?[\w$.]{1,80}/.exec(match[1] ?? '')?.[0] ?? '<anonymous>';
      return [{ functionName, file: match[2]!, line: Number(match[3]), column: Number(match[4]) }];
    })
    .slice(0, MAX_FRAMES)
    .reverse();

export const parsePageCrash = (body: unknown): PageCrash | undefined => {
  const { name, message, stack, screen, stopped } = (body ?? {}) as Record<string, unknown>;
  if (typeof stack !== 'string') return undefined;
  const frames = framesOf(stack);
  if (frames.length === 0) return undefined;
  return {
    type: typeof name === 'string' && /^[A-Za-z]{1,60}$/.test(name) ? name : 'Error',
    message: typeof message === 'string' ? message.slice(0, 500) : '',
    frames,
    screen: typeof screen === 'string' && /^[a-z-]{1,30}$/.test(screen) ? screen : 'unknown',
    stopped: stopped === true
  };
};
