/**
 * What the waker does with one request while the stage sleeps: whether it asks for a wake, and what it answers. Pure
 * functions, so the rules can be tested without AWS.
 *
 * - Every answer is `503 Service Unavailable` with `Retry-After`, `Cache-Control: no-store` and
 *   `X-Stacktape-Stage: waking` (or `asleep`). A page load gets a small HTML page that says the stage is waking up and
 *   reloads by itself; anything else gets a JSON body a program can act on. A `503` is what a cache, a crawler and an
 *   HTTP client all read as "try again later": no CDN in front keeps it, no search engine indexes it, and no client
 *   takes it for the application's answer.
 * - A web page on another origin can read every answer (CORS), so a frontend whose API sleeps can say that the API is
 *   waking up instead of failing with a CORS error. A preflight (`OPTIONS`) gets `204` and allows what it asks for.
 *   The answer holds nothing about the request or the application, so any origin may read it, with or without
 *   credentials. An HTTP API with Stacktape's `cors` setting answers preflights itself and replaces these headers with
 *   its own (API Gateway ignores an integration's CORS headers then), so no header is sent twice.
 * - Nothing is passed on. A write (`POST`, `PUT`, ...) gets the same `503` and is dropped: the client must send it
 *   again once the stage is awake. The waker never redirects.
 * - Nothing of a request is kept or logged: not its body, not its headers, not its path.
 * - Uptime monitors and bots (by their `User-Agent`), `HEAD` requests, and requests that name a load balancer by its
 *   IP address are answered without a wake. Otherwise a monitor would wake the stage every time it went to sleep.
 * - So are requests that name a load balancer by its AWS address (`*.elb.amazonaws.com`) when nobody is meant to use
 *   that address: a public load balancer with a Stacktape domain. Internet scanners reach load balancers by those
 *   addresses all the time (seen on AWS: a preview stage woken by two such requests within minutes). An internal load
 *   balancer has no other address, and a load balancer with custom domains or certificates gives it to the stack's
 *   functions as its `domain` parameter: there it wakes the stage (`STAGE_WAKER_ENV.awsNameTargetGroups`).
 */

export type Visit = {
  method: string;
  /** Lower-case header values the waker looks at. Nothing else of the request is read. */
  userAgent: string;
  accept: string;
  host: string;
  /** `Sec-Fetch-Mode`: `navigate` for a page load in a browser, `cors` or `same-origin` for a `fetch`. */
  fetchMode: string;
  /** `Origin`, for CORS: a web page on that origin sent the request. */
  origin: string;
  /** `Access-Control-Request-Method` and `-Headers` of a preflight. */
  preflightMethod: string;
  preflightHeaders: string;
  /** Which kind of entry point sent the request: the answer's format differs. */
  via: 'http-api' | 'load-balancer';
  /** The load balancer's AWS address is one that people and the stack's functions use. */
  awsNameIsAddress: boolean;
};

const header = (headers: unknown, name: string): string => {
  if (!headers || typeof headers !== 'object') return '';
  const value = (headers as Record<string, unknown>)[name];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' ? first.toLowerCase() : '';
};

/** The name of a target group, from its ARN: `arn:…:targetgroup/<name>/<id>`. */
const targetGroupNameOf = (arn: unknown) =>
  typeof arn === 'string' && arn.includes(':targetgroup/') ? (arn.split(':targetgroup/')[1]?.split('/')[0] ?? '') : '';

/**
 * The parts of an HTTP API (payload 2.0) or load balancer event the waker uses. `awsNameTargetGroups`: the waker's
 * target groups in load balancers whose AWS address is in use (`STAGE_WAKER_ENV.awsNameTargetGroups`).
 */
export const readVisit = (event: unknown, awsNameTargetGroups: ReadonlySet<string> = new Set()): Visit => {
  const { requestContext, headers, multiValueHeaders, httpMethod } = (event ?? {}) as {
    requestContext?: { elb?: { targetGroupArn?: unknown }; http?: { method?: string } };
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
    fetchMode: header(all, 'sec-fetch-mode'),
    origin: header(all, 'origin'),
    preflightMethod: header(all, 'access-control-request-method'),
    preflightHeaders: header(all, 'access-control-request-headers'),
    via: fromLoadBalancer ? 'load-balancer' : 'http-api',
    awsNameIsAddress:
      fromLoadBalancer && awsNameTargetGroups.has(targetGroupNameOf(requestContext?.elb?.targetGroupArn))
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

export const decideVisit = ({ method, userAgent, host, awsNameIsAddress }: Visit): VisitDecision => {
  if (method === 'HEAD') return { wake: false, why: 'head' };
  if (NOT_A_VISITOR.some((word) => userAgent.includes(word))) return { wake: false, why: 'monitor-or-bot' };
  if (IP_ADDRESS.test(host)) return { wake: false, why: 'ip-address' };
  if (LOAD_BALANCER_ADDRESS.test(host) && !awsNameIsAddress) return { wake: false, why: 'load-balancer-address' };
  return { wake: true };
};

/**
 * Whether an `Accept` header allows HTML. A missing one does: a CDN that forwards only some headers drops it, and the
 * visitor behind it is usually a browser. `application/json` alone does not, and neither does `text/html;q=0`.
 */
export const acceptsHtml = (accept: string) => {
  if (!accept.trim()) return true;
  const ranges = accept.split(',').map((part) => {
    const [type = '', ...parameters] = part.split(';').map((piece) => piece.trim());
    const q = parameters.find((parameter) => parameter.startsWith('q='));
    return { type, q: q ? Number(q.slice(2)) : 1 };
  });
  const html = ranges.find(({ type }) => type === 'text/html');
  if (html) return html.q > 0;
  return ranges.some(({ type, q }) => (type === 'text/*' || type === '*/*') && q > 0);
};

/**
 * A browser, or something that cannot be told from one, that asks for a page: it gets the waking page. A browser says
 * with `Sec-Fetch-Mode` whether it loads a page or runs a `fetch`, whose `Accept` is `*\/*`. Without that header
 * (an older client, or a CDN that drops it) `Accept` decides.
 */
export const isPageLoad = ({ method, accept, fetchMode }: Visit) =>
  method === 'GET' && (fetchMode ? fetchMode === 'navigate' : acceptsHtml(accept));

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
  /** The last attempt to wake failed. A visit starts another one. */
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
    sentences.push('The last attempt to wake it failed. Loading this page starts another one.');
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
  statusCode: 503 | 204;
  statusDescription?: string;
  headers: Record<string, string>;
  body: string;
  isBase64Encoded: false;
};

/** A serialized origin (`https://app.example.com:8443`), or `null`, the origin of a sandboxed page or a file. */
const ORIGIN = /^(null|[a-z][a-z0-9+.-]*:\/\/[a-z0-9.\-[\]:]+)$/;
/** A method name, or a list of header names: tokens, so they can go back in a header as they came. */
const TOKEN = /^[a-z0-9!#$%&'*+.^_`|~-]+$/;
const TOKEN_LIST = /^[a-z0-9!#$%&'*+.^_`|~-]+(\s*,\s*[a-z0-9!#$%&'*+.^_`|~-]+)*$/;

/**
 * Lets a page on any origin read the answer. A request with credentials (cookies) is only readable when the answer
 * names its origin and allows credentials: `*` would leave it with a CORS error. The answer is the same for everyone,
 * so naming the origin shows nothing more.
 */
const corsHeaders = ({ origin }: Visit): Record<string, string> =>
  ORIGIN.test(origin)
    ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', vary: 'origin' }
    : { 'access-control-allow-origin': '*' };

/** A preflight asks what it needs; the waker allows it, so the request itself arrives and gets the `503`. */
const preflightHeaders = ({ preflightMethod, preflightHeaders: asked }: Visit): Record<string, string> => ({
  'access-control-allow-methods': TOKEN.test(preflightMethod) ? preflightMethod.toUpperCase() : '*',
  'access-control-allow-headers': TOKEN_LIST.test(asked) ? asked : '*'
});

/** What a program gets: the state of the stage and when to try again. */
export type WakerJson = {
  stage: 'waking' | 'asleep';
  message: string;
  retryAfterSeconds: number;
  /** How long a wake takes: the stage's last wake, or the usual time for its kind of stage. */
  expectedSeconds: number;
  /** Seconds since the wake was asked for, when known. */
  elapsedSeconds?: number;
};

/** The answer to one request. */
export const respond = (visit: Visit, view: WakingView): WakerResponse => {
  const stage = view.waking ? 'waking' : 'asleep';
  const common = {
    // The load balancer wants it, the HTTP API ignores it.
    ...(visit.via === 'load-balancer' && { statusDescription: '503 Service Unavailable' }),
    isBase64Encoded: false as const
  };
  const headers = {
    'cache-control': 'no-store',
    'x-stacktape-stage': stage,
    ...corsHeaders(visit),
    'access-control-expose-headers': 'retry-after, x-stacktape-stage'
  };
  if (visit.method === 'OPTIONS') {
    return {
      ...common,
      ...(visit.via === 'load-balancer' && { statusDescription: '204 No Content' }),
      statusCode: 204,
      headers: { ...headers, ...preflightHeaders(visit) },
      body: ''
    };
  }
  const page = isPageLoad(visit);
  // A browser reloads with the page. A program is told to come back later: half a minute while the stage wakes.
  const retryAfter = page ? RELOAD_SECONDS : view.waking ? 30 : 60;
  const json: WakerJson = {
    stage,
    message: wakingSentences(view).join(' '),
    retryAfterSeconds: retryAfter,
    expectedSeconds: view.expectedSeconds,
    ...(view.elapsedSeconds !== undefined && { elapsedSeconds: view.elapsedSeconds })
  };
  return {
    ...common,
    statusCode: 503,
    headers: {
      'content-type': page ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
      ...headers,
      'retry-after': String(retryAfter)
    },
    body: page ? wakingPage(view) : `${JSON.stringify(json)}\n`
  };
};
