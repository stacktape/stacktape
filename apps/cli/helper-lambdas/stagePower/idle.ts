import type { FeatureState } from '../stage-runtime/stage-state';
import type { PowerData, WhenIdleSettings } from './contract';
import { phaseOf, powerDataOf } from './decide';

/**
 * `sleep.whenIdle`: when a stage counts as unused, as pure functions of what the stage check read.
 *
 * - **Requests.** The check reads the request count of each entry point (HTTP API, load balancer) per minute. A stage
 *   is unused when no minute of the window has more requests than the background level: what uptime monitors and bots
 *   make. AWS publishes no datapoint for a minute without requests, so a minute without one counts as 0. A read that
 *   failed or came back incomplete is not 0: the answer is "unknown", and an unknown stage stays awake.
 * - **Queues.** Every queue the stopped services connect to must be empty: no message visible, in flight or delayed.
 * - **Time.** The window is `afterMinutes` long and ends a little before now, because CloudWatch publishes a minute
 *   about a minute late. It must not start before the stage last woke, a deploy or a request came, or the check began
 *   to watch. A deploy writes a request, so it starts the count again.
 *
 * Requests that pass a CDN's cache reach the HTTP API or the load balancer behind it and are counted there. A page the
 * CDN answers from its cache did not need the stage.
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
  const toMs = nowMs - METRIC_DELAY_MS;
  const fromMs = toMs - whenIdle.afterMinutes * MINUTE_MS;
  const starts = [
    phaseOf(state) === 'awake' ? timeOf(data.since) : Number.NaN,
    timeOf(data.idleWatchSince),
    timeOf(data.request?.at)
  ].filter((time) => !Number.isNaN(time));
  if (!starts.length) return { read: false, why: 'not-watching' };
  const earliestMs = Math.max(...starts);
  if (earliestMs > fromMs) return { read: false, why: 'too-early', earliestMs };
  return { read: true, fromMs, toMs };
};

/** One entry point's requests per minute. `complete: false` when CloudWatch said the answer is partial. */
export type RequestCounts = { resourceName: string; complete: boolean; perMinute: { at: number; count: number }[] };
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
  // The entry points of one stage serve one set of people: their counts add up per minute.
  const perMinute = new Map<number, number>();
  for (const { perMinute: counts } of requests) {
    for (const { at, count } of counts) perMinute.set(at, (perMinute.get(at) ?? 0) + count);
  }
  const busiestMinute = Math.max(0, ...perMinute.values());
  if (busiestMinute > backgroundPerMinute) {
    return { idle: false, why: 'requests', detail: `${busiestMinute} requests in one minute`, busiestMinute };
  }
  return { idle: true };
};

/** The queues with work for a sleeping stage: a message that can be received now or later. */
export const queuesWithWork = (queues: QueueDepth[]) =>
  queues.filter(({ visible, delayed }) => visible + delayed > 0).map(({ resourceName }) => resourceName);
