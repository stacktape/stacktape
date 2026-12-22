/**
 * A clock that runs `speed` times faster than the real one, for watching a recorded deploy faster than it happened while
 * every time on the screen stays the recording's own.
 *
 * Virtual time is `origin + (real - origin) * speed`: at `origin` both clocks agree, and the fixture process and the page
 * use the same `origin`, so a time one of them writes means the same to the other.
 */

import { runInThisContext } from 'node:vm';

export type VirtualClock = {
  /** Milliseconds since the epoch, real time: when the fixture process started. */
  origin: number;
  speed: number;
};

/**
 * JavaScript that replaces `Date` (`Date.now()`, `new Date()` and `Date()` without arguments) with the virtual clock.
 * With `timers`, `setTimeout` and `setInterval` also run `speed` times faster, so a counter that ticks every second
 * ticks every virtual second. `performance.now()` keeps real time. Running it twice changes nothing.
 */
export const clockShimSource = ({ origin, speed }: VirtualClock, { timers }: { timers: boolean }): string => `(() => {
  if (globalThis.__stacktapeVirtualClock !== undefined) return;
  const origin = ${JSON.stringify(origin)};
  const speed = ${JSON.stringify(speed)};
  const RealDate = Date;
  const realNow = RealDate.now;
  const now = () => origin + (realNow() - origin) * speed;
  function VirtualDate(...args) {
    if (new.target === undefined) return new RealDate(now()).toString();
    return args.length === 0 ? new RealDate(now()) : new RealDate(...args);
  }
  VirtualDate.prototype = RealDate.prototype;
  VirtualDate.now = now;
  VirtualDate.parse = RealDate.parse;
  VirtualDate.UTC = RealDate.UTC;
  globalThis.Date = VirtualDate;
  if (${JSON.stringify(timers)}) {
    const realSetTimeout = globalThis.setTimeout;
    const realSetInterval = globalThis.setInterval;
    globalThis.setTimeout = (handler, ms, ...rest) => realSetTimeout(handler, (Number(ms) || 0) / speed, ...rest);
    globalThis.setInterval = (handler, ms, ...rest) => realSetInterval(handler, (Number(ms) || 0) / speed, ...rest);
  }
  globalThis.__stacktapeVirtualClock = { origin, speed };
})();
`;

/** Puts this process on the virtual clock. Timers stay real. */
export const installVirtualClock = (clock: VirtualClock): void => {
  // The same source the page runs, so both sides keep the same time.
  runInThisContext(clockShimSource(clock, { timers: false }));
};
