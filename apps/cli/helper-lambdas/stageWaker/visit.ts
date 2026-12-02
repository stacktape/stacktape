/**
 * What the waker does with one request while the stage sleeps: whether it asks for a wake, and what it answers. Pure
 * functions, so the rules can be tested without AWS.
 *
 * - Every answer is `503 Service Unavailable` with `Retry-After` and `Cache-Control: no-store`. A page load gets a
 *   small HTML page that says the stage is waking up and reloads by itself; anything else gets one line of text. A
 *   `503` is what a cache, a crawler and an HTTP client all read as "try again later": no CDN in front keeps it, no
 *   search engine indexes it, and no client takes it for the application's answer.
 * - Nothing is passed on. A write (`POST`, `PUT`, ...) gets the same `503` and is dropped: the client must send it
 *   again once the stage is awake. The waker never redirects.
 * - Nothing of a request is kept or logged: not its body, not its headers, not its path.
 * - Uptime monitors and bots (by their `User-Agent`), `HEAD` requests, and requests that name the load balancer by its
 *   IP address or its AWS address (`*.elb.amazonaws.com`) are answered without a wake. Otherwise a monitor would wake
 *   the stage every time it went to sleep. Internet scanners reach load balancers by those addresses all the time (seen
 *   on AWS: a preview stage woken by two such requests within minutes); a person never does, because the stage's
 *   certificate is for its own domain and a browser refuses the AWS address.
 */

export type Visit = {
  method: string;
  /** Lower-case header values the waker looks at. Nothing else of the request is read. */
  userAgent: string;
  accept: string;
  host: string;
  /** Which kind of entry point sent the request: the answer's format differs. */
  via: 'http-api' | 'load-balancer';
};

const header = (headers: unknown, name: string): string => {
  if (!headers || typeof headers !== 'object') return '';
  const value = (headers as Record<string, unknown>)[name];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' ? first.toLowerCase() : '';
};

/** The parts of an HTTP API (payload 2.0) or load balancer event the waker uses. */
export const readVisit = (event: unknown): Visit => {
  const { requestContext, headers, multiValueHeaders, httpMethod } = (event ?? {}) as {
    requestContext?: { elb?: unknown; http?: { method?: string } };
    headers?: unknown;
    multiValueHeaders?: unknown;
    httpMethod?: string;
  };
  const fromLoadBalancer = Boolean(requestContext?.elb);
  const all = headers ?? multiValueHeaders;
  return {
    method: ((fromLoadBalancer ? httpMethod : requestContext?.http?.method) ?? 'GET').toUpperCase(),
    userAgent: header(all, 'user-agent'),
    accept: header(all, 'accept'),
    host: header(all, 'host'),
    via: fromLoadBalancer ? 'load-balancer' : 'http-api'
  };
};

/** Words in the `User-Agent` of uptime monitors, health checkers, crawlers and link previews. */
const NOT_A_VISITOR = [
  'stacktape-uptime-prober',
  'uptimerobot',
  'pingdom',
  'statuscake',
  'betteruptime',
  'better stack',
  'betterstack',
  'checkly',
  'datadog',
  'newrelic',
  'site24x7',
  'uptime-kuma',
  'uptime kuma',
  'freshping',
  'hetrixtools',
  'elb-healthchecker',
  'googlehc',
  'kube-probe',
  'cloudwatchsynthetics',
  'route53-health-check',
  'monitor',
  'bot',
  'crawler',
  'spider',
  'slurp',
  'facebookexternalhit',
  'preview'
];

const IP_ADDRESS = /^(\d{1,3}\.){3}\d{1,3}(:\d+)?$|^\[[0-9a-f:]+\](:\d+)?$/;
/** The DNS name AWS gives a load balancer, in every partition. */
const LOAD_BALANCER_ADDRESS = /\.elb\.amazonaws\.com(\.cn)?\.?(:\d+)?$/;

export type VisitDecision =
  | { wake: true }
  | { wake: false; why: 'head' | 'monitor-or-bot' | 'ip-address' | 'load-balancer-address' };

export const decideVisit = ({ method, userAgent, host }: Visit): VisitDecision => {
  if (method === 'HEAD') return { wake: false, why: 'head' };
  if (NOT_A_VISITOR.some((word) => userAgent.includes(word))) return { wake: false, why: 'monitor-or-bot' };
  if (IP_ADDRESS.test(host)) return { wake: false, why: 'ip-address' };
  if (LOAD_BALANCER_ADDRESS.test(host)) return { wake: false, why: 'load-balancer-address' };
  return { wake: true };
};

/** A browser that asks for a page: it gets the waking page. */
export const isPageLoad = ({ method, accept }: Visit) => method === 'GET' && accept.includes('text/html');

/** What the page says. Built from the state record and the settings, never from the request. */
export type WakingView = {
  /** The stage is waking, or a wake was asked for. `false`: it sleeps and this request did not wake it. */
  waking: boolean;
  /** How long a wake of this stage takes: its last wake, or the measured time for its kind of stage. */
  expectedSeconds: number;
  /** The stage has a database that a sleep stops. */
  stoppedDatabase: boolean;
  /** Seconds since the wake was asked for, when known. */
  elapsedSeconds?: number;
  /** AWS has no Fargate Spot capacity for the stage's services right now. */
  spotShortage: boolean;
  /** The last attempt to wake failed. Stacktape tries again by itself. */
  failed: boolean;
};

const RELOAD_SECONDS = 10;

const roughly = (seconds: number) =>
  seconds < 90 ? 'about a minute' : seconds < 150 ? 'about 2 minutes' : `about ${Math.round(seconds / 60)} minutes`;

/** The sentences of the page and of the text answer. Plain words, nothing about the request. */
export const wakingSentences = (view: WakingView): string[] => {
  if (!view.waking) {
    return ['This stage is asleep because nobody used it. Open it in a browser to wake it.'];
  }
  const sentences = [
    view.stoppedDatabase
      ? `This stage is waking up. That takes ${roughly(view.expectedSeconds)}, because its database has to start.`
      : `This stage is waking up. That takes ${roughly(view.expectedSeconds)}.`
  ];
  if (view.elapsedSeconds !== undefined && view.elapsedSeconds >= 30) {
    sentences.push(`It started ${roughly(view.elapsedSeconds).replace('about ', '')} ago.`);
  }
  if (view.spotShortage) {
    sentences.push(
      'AWS has no Fargate Spot capacity for it right now. Stacktape keeps trying, and the stage starts as soon as AWS has capacity.'
    );
  } else if (view.failed) {
    sentences.push('The last attempt to wake it failed. Stacktape tries again within 5 minutes.');
  }
  return sentences;
};

const escapeHtml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export const wakingPage = (view: WakingView) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="${RELOAD_SECONDS}">
<title>${view.waking ? 'Waking up' : 'Asleep'}</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font:16px/1.5 system-ui,sans-serif;background:#f6f6f4;color:#1c1c1a}
main{max-width:34rem;padding:2rem}
h1{font-size:1.4rem;margin:0 0 .75rem}
p{margin:.5rem 0}
small{color:#6b6b66}
@media (prefers-color-scheme:dark){body{background:#161615;color:#ececea}small{color:#a3a39e}}
</style>
</head>
<body>
<main>
<h1>${view.waking ? 'Waking up' : 'Asleep'}</h1>
${wakingSentences(view)
  .map((sentence) => `<p>${escapeHtml(sentence)}</p>`)
  .join('\n')}
<p><small>This page reloads every ${RELOAD_SECONDS} seconds and shows the application once it runs.</small></p>
</main>
</body>
</html>
`;

export type WakerResponse = {
  statusCode: 503;
  statusDescription?: string;
  headers: Record<string, string>;
  body: string;
  isBase64Encoded: false;
};

/** The answer to one request. */
export const respond = (visit: Visit, view: WakingView): WakerResponse => {
  const page = isPageLoad(visit);
  // A browser reloads with the page. A program is told to come back later: half a minute while the stage wakes.
  const retryAfter = page ? RELOAD_SECONDS : view.waking ? 30 : 60;
  return {
    statusCode: 503,
    // The load balancer wants it, the HTTP API ignores it.
    ...(visit.via === 'load-balancer' && { statusDescription: '503 Service Unavailable' }),
    headers: {
      'content-type': page ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'retry-after': String(retryAfter)
    },
    body: page ? wakingPage(view) : `${wakingSentences(view).join(' ')}\n`,
    isBase64Encoded: false
  };
};
