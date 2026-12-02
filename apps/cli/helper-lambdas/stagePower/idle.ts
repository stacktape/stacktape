import type { FeatureState } from '../stage-runtime/stage-state';
import type { PowerData, WhenIdleSettings } from './contract';
import { phaseOf, powerDataOf } from './decide';

/**
 * `sleep.whenIdle`: when a stage counts as unused, as pure functions of what the stage check read.
 *
 * - **Requests.** The check reads the requests per minute of every entry point of the stack: HTTP APIs, application
 *   load balancers (internal ones too), function URLs and CloudFront distributions. A stage is unused when no minute
 *   of the window has more requests than the probes of the config's own uptime checks. Everything else counts as use,
 *   a dashboard that polls once a minute too. AWS publishes no datapoint for a minute without requests, so a minute
 *   without one counts as 0. A read that failed or came back incomplete is not 0: the answer is "unknown", and an
 *   unknown stage stays awake.
 * - **Queues.** Every queue the stopped services connect to must be empty (no message visible, in flight or delayed),
 *   and none may have received or deleted a message in the window: a worker that finished a job a minute ago was busy.
 * - **Time.** The window is `afterMinutes` long, plus the last minutes, which CloudWatch publishes a minute or two
 *   late: a request in them counts once it is published. It must not start before the stage last woke, a deploy or a
 *   request came, or the check began to watch. A deploy writes a request, so it starts the count again.
 *
 * A request that passes a CDN is counted twice, at the CDN and at the HTTP API, load balancer or function URL behind
 * it; so is an uptime probe of the CDN's address. The CDNs and the entry points behind them are therefore compared with
 * the probes separately (`layer`).
 */

/** How long CloudWatch takes to publish a minute of request counts, with a margin. */
export const METRIC_DELAY_MS = 2 * 60_000;
const MINUTE_MS = 60_000;

export type IdleWindow =
  /** Read the request counts from `fromMs` to `toMs`. */
  | { read: true; fromMs: number; toMs: number }
  /** Not yet: the stage has not been awake and unasked for a whole window. */
  | { read: false; why: 'too-early' | 'not-watching'; earliestMs?: number };

const timeOf = (value: string | null | undefined) => (value ? Date.parse(value) : Number.NaN);

/**
 * The window to read. `not-watching` means that nothing says since when the stage has been awake (it never changed
 * state since `whenIdle` was turned on): the check records the moment it began to watch and asks again later.
 *
 * The window ends now. Its last minutes may not be published yet, so it starts `afterMinutes` before the newest minute
 * that surely is.
 */
export const idleWindow = ({
  whenIdle,
  state,
  nowMs
}: {
  whenIdle: Pick<WhenIdleSettings, 'afterMinutes'>;
  state: FeatureState | undefined;
  nowMs: number;
}): IdleWindow => {
  const data: PowerData = powerDataOf(state);
  const fromMs = nowMs - METRIC_DELAY_MS - whenIdle.afterMinutes * MINUTE_MS;
  const starts = [
    phaseOf(state) === 'awake' ? timeOf(data.since) : Number.NaN,
    timeOf(data.idleWatchSince),
    timeOf(data.request?.at)
  ].filter((time) => !Number.isNaN(time));
  if (!starts.length) return { read: false, why: 'not-watching' };
  const earliestMs = Math.max(...starts);
  if (earliestMs > fromMs) return { read: false, why: 'too-early', earliestMs };
  return { read: true, fromMs, toMs: nowMs };
};

/**
 * Where the counts were read. `edge`: a CDN. `origin`: an HTTP API, a load balancer or a function URL. `queue`: messages
 * a queue received or deleted.
 */
export type ActivityLayer = 'edge' | 'origin' | 'queue';

/** One entry point's requests (or one queue's messages) per minute. `complete: false` when CloudWatch said so. */
export type RequestCounts = {
  resourceName: string;
  layer: ActivityLayer;
  complete: boolean;
  perMinute: { at: number; count: number }[];
};
export type QueueDepth = { resourceName: string; visible: number; inFlight: number; delayed: number };

export type IdleObservation = {
  /** `unknown` when the read failed. */
  requests: RequestCounts[] | 'unknown';
  queues: QueueDepth[] | 'unknown';
};

export type IdleVerdict =
  | { idle: true }
  | { idle: false; why: 'requests' | 'queue' | 'unknown'; detail: string; busiestMinute?: number };

/** Whether the stage was unused in the window. `backgroundPerMinute` is `WhenIdleSettings.backgroundRequestsPerMinute`. */
export const judgeIdle = (observation: IdleObservation, backgroundPerMinute: number): IdleVerdict => {
  const { requests, queues } = observation;
  if (queues === 'unknown') return { idle: false, why: 'unknown', detail: 'queues could not be read' };
  const waiting = queues.find(({ visible, inFlight, delayed }) => visible + inFlight + delayed > 0);
  if (waiting) return { idle: false, why: 'queue', detail: waiting.resourceName };
  if (requests === 'unknown') return { idle: false, why: 'unknown', detail: 'request counts could not be read' };
  const partial = requests.find(({ complete }) => !complete);
  if (partial) return { idle: false, why: 'unknown', detail: `request counts of ${partial.resourceName} are partial` };
  const worked = requests.find(({ layer, perMinute }) => layer === 'queue' && perMinute.some(({ count }) => count > 0));
  if (worked) return { idle: false, why: 'queue', detail: `${worked.resourceName} received or deleted messages` };
  // The entry points of one stage serve one set of people: their counts add up per minute, per layer.
  let busiestMinute = 0;
  for (const layer of ['edge', 'origin'] as const) {
    const perMinute = new Map<number, number>();
    for (const counts of requests.filter((each) => each.layer === layer)) {
      for (const { at, count } of counts.perMinute) perMinute.set(at, (perMinute.get(at) ?? 0) + count);
    }
    busiestMinute = Math.max(busiestMinute, ...perMinute.values());
  }
  if (busiestMinute > backgroundPerMinute) {
    return { idle: false, why: 'requests', detail: `${busiestMinute} requests in one minute`, busiestMinute };
  }
  return { idle: true };
};

/** The queues with work for a sleeping stage: a message that can be received now or later. */
export const queuesWithWork = (queues: QueueDepth[]) =>
  queues.filter(({ visible, delayed }) => visible + delayed > 0).map(({ resourceName }) => resourceName);
