/**
 * Tells the CLI when this page breaks. The page cannot see its own crash afterwards and the person rarely reports it,
 * so the CLI sends it on (under the telemetry rules of the run), and the session's summary counts it.
 */

type Report = { name: string; message: string; stack: string; screen: string; stopped: boolean };

let csrfToken: string | undefined;
let screen = 'connecting';
/** Crashes from before the page was connected. */
let waiting: Report[] = [];
const reported = new Set<string>();

const send = (report: Report) => {
  // `keepalive`, because the person may reload at once.
  void fetch('/api/page-crash', {
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken! },
    body: JSON.stringify(report)
  }).catch(() => {});
};

export const reportCrash = (error: unknown, { stopped }: { stopped: boolean }) => {
  // Monaco cancels work by rejecting with an error of this name.
  if (!(error instanceof Error) || error.name === 'Canceled' || error.name === 'AbortError') return;
  const stack = (error.stack ?? '').slice(0, 20_000);
  const key = `${error.name}${stack}`;
  if (reported.has(key)) return;
  reported.add(key);
  const report = { name: error.name, message: error.message.slice(0, 500), stack, screen, stopped };
  if (csrfToken === undefined) waiting.push(report);
  else send(report);
};

/** The screen a crash is reported on. */
export const setCrashScreen = (next: string) => {
  screen = next;
};

/** Called once the CLI answered, which is when it takes reports. */
export const allowCrashReports = (token: string) => {
  csrfToken = token;
  for (const report of waiting) send(report);
  waiting = [];
};

export const watchForCrashes = () => {
  window.addEventListener('error', (event) => reportCrash(event.error, { stopped: false }));
  window.addEventListener('unhandledrejection', (event) => reportCrash(event.reason, { stopped: false }));
};
