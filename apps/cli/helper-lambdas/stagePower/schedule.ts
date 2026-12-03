import { type AwakeHours, type Weekday, WEEKDAYS } from './contract';

/**
 * `sleep.awakeHours` as points in time.
 *
 * The hours are wall-clock times in the configured time zone. Each listed day starts one window: from `from` on that
 * day to `to` on the same day, or on the next day when `to` is not later than `from`. The stage should be awake inside
 * a window and asleep outside.
 *
 * Daylight saving time, in the words of the docs:
 *
 * - A time that does not exist on the day the clocks go forward takes effect that much later: `02:30` becomes `03:30`.
 * - A time that happens twice on the day the clocks go back takes effect the first time.
 *
 * A wake takes minutes, so the stage check starts it before `from` (`scheduledWakeLeadMinutes`): the functions that
 * decide take a `leadMs` and move the start of each window that much earlier, in real time, after the daylight saving
 * rules above. A window that then reaches back to the end of the one before joins it. Days without a window get no
 * wake.
 *
 * Everything here is a pure function of the settings and a time, so a check that was missed changes nothing: the next
 * one computes the same answer for its own time.
 */

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MINUTES_PER_DAY = 1440;
const MINUTE_MS = 60_000;
const DAY_MS = MINUTES_PER_DAY * MINUTE_MS;

/** Minutes since midnight, or `undefined` for anything that is not `HH:MM`. `24:00` is the end of a day. */
export const parseClock = (value: unknown, { endOfDay = false }: { endOfDay?: boolean } = {}): number | undefined => {
  if (typeof value !== 'string') return undefined;
  if (endOfDay && value === '24:00') return MINUTES_PER_DAY;
  const match = CLOCK.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : undefined;
};

export const isTimeZone = (timezone: unknown): timezone is string => {
  if (typeof timezone !== 'string' || !timezone) return false;
  try {
    // Throws a RangeError for a name it does not know.
    return Intl.DateTimeFormat('en-US', { timeZone: timezone }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
};

/** Awake around the clock on every day: there is nothing to schedule. */
export const isAlwaysAwake = ({ days, from, to }: AwakeHours) =>
  new Set(days).size === WEEKDAYS.length && parseClock(from) === 0 && parseClock(to, { endOfDay: true }) === 1440;

const DAY_NAMES: Record<Weekday, string> = {
  monday: 'Monday',
  tuesday: 'Tuesday',
  wednesday: 'Wednesday',
  thursday: 'Thursday',
  friday: 'Friday',
  saturday: 'Saturday',
  sunday: 'Sunday'
};
const WORK_WEEK = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];

/** `Monday to Friday, 08:00 to 19:00, Europe/Prague`. */
export const describeAwakeHours = ({ timezone, days, from, to }: AwakeHours) => {
  const which =
    days.length === 7
      ? 'every day'
      : days.join() === WORK_WEEK.join()
        ? 'Monday to Friday'
        : days.map((day) => DAY_NAMES[day]).join(', ');
  return `${which}, ${from} to ${to}, ${timezone}`;
};

const formatters = new Map<string, Intl.DateTimeFormat>();

type WallClock = { year: number; month: number; day: number; hour: number; minute: number };

const wallClockAt = (ms: number, timezone: string): WallClock & { second: number } => {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric'
    });
    formatters.set(timezone, formatter);
  }
  const parts: Record<string, number> = {};
  for (const { type, value } of formatter.formatToParts(ms)) parts[type] = Number(value);
  return {
    year: parts.year!,
    month: parts.month!,
    day: parts.day!,
    hour: parts.hour!,
    minute: parts.minute!,
    second: parts.second!
  };
};

/** How far the zone's clock is ahead of UTC at that moment, in minutes. */
const offsetMinutesAt = (ms: number, timezone: string) => {
  const { year, month, day, hour, minute, second } = wallClockAt(ms, timezone);
  return Math.round((Date.UTC(year, month - 1, day, hour, minute, second) - Math.floor(ms / 1000) * 1000) / MINUTE_MS);
};

/**
 * The moment a wall-clock time happens in a zone. `minutes` may be 1440 (the end of the day) and `day` may overflow
 * the month. A time that happens twice gives the first, one that does not exist gives the same time after the jump.
 */
export const zonedTimeToInstant = (
  { year, month, day, minutes }: { year: number; month: number; day: number; minutes: number },
  timezone: string
): number => {
  const asUtc = Date.UTC(year, month - 1, day, 0, minutes);
  const before = offsetMinutesAt(asUtc - DAY_MS, timezone);
  const after = offsetMinutesAt(asUtc + DAY_MS, timezone);
  const shows = (candidate: number) => {
    const { year: y, month: m, day: d, hour, minute } = wallClockAt(candidate, timezone);
    return Date.UTC(y, m - 1, d, hour, minute) === asUtc;
  };
  // The larger offset gives the earlier moment, which is the first of two when the time happens twice.
  const earlier = asUtc - Math.max(before, after) * MINUTE_MS;
  if (shows(earlier)) return earlier;
  const later = asUtc - Math.min(before, after) * MINUTE_MS;
  if (shows(later)) return later;
  // The clocks jumped over this time. Reading it with the offset from before the jump moves it by the jump's length.
  return asUtc - before * MINUTE_MS;
};

type AwakeWindow = { start: number; end: number };

/** Enough days back to find the window that ended last, and enough ahead to find the next one, for one day a week. */
const DAYS_BACK = 8;
const DAYS_AHEAD = 9;

const windowsAround = ({ timezone, days, from, to }: AwakeHours, nowMs: number, leadMs = 0): AwakeWindow[] => {
  const fromMinutes = parseClock(from);
  const toMinutes = parseClock(to, { endOfDay: true });
  if (fromMinutes === undefined || toMinutes === undefined) return [];
  const today = wallClockAt(nowMs, timezone);
  const windows: AwakeWindow[] = [];
  for (let offset = -DAYS_BACK; offset <= DAYS_AHEAD; offset++) {
    // A calendar date, in UTC only to do date arithmetic and to learn its weekday.
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + offset));
    const weekday = WEEKDAYS[(date.getUTCDay() + 6) % 7] as Weekday;
    if (!days.includes(weekday)) continue;
    const startDay = { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
    const start = zonedTimeToInstant({ ...startDay, minutes: fromMinutes }, timezone);
    const end = zonedTimeToInstant(
      { ...startDay, day: startDay.day + (toMinutes <= fromMinutes ? 1 : 0), minutes: toMinutes },
      timezone
    );
    if (end > start) windows.push({ start: start - leadMs, end });
  }
  // Windows that touch are one: awake until midnight and from midnight on is awake through the night. So are windows
  // whose wake starts before the one before them ends.
  const merged: AwakeWindow[] = [];
  for (const window of windows.toSorted((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && window.start <= last.end) last.end = Math.max(last.end, window.end);
    else merged.push({ ...window });
  }
  return merged;
};

export type ScheduleNow = {
  awake: boolean;
  /** Since when the schedule has said so (epoch milliseconds). 0 when it always has. */
  since: number;
  /** When the schedule changes its mind next. `null` when it never does. */
  nextChangeAt: number | null;
};

/** What `awakeHours` says at one moment, with each window starting `leadMs` early. */
export const scheduleAt = (awakeHours: AwakeHours, nowMs: number, leadMs = 0): ScheduleNow => {
  if (isAlwaysAwake(awakeHours)) return { awake: true, since: 0, nextChangeAt: null };
  const windows = windowsAround(awakeHours, nowMs, leadMs);
  const current = windows.find(({ start, end }) => start <= nowMs && nowMs < end);
  if (current) return { awake: true, since: current.start, nextChangeAt: current.end };
  const previous = windows.findLast(({ end }) => end <= nowMs);
  const next = windows.find(({ start }) => start > nowMs);
  return { awake: false, since: previous?.end ?? 0, nextChangeAt: next?.start ?? null };
};

/**
 * The start of the first window that begins after `afterMs`, `leadMs` early: when a stage put to sleep by hand starts
 * waking again. Without a lead: when the awake hours start next.
 */
export const nextWindowStart = (awakeHours: AwakeHours, afterMs: number, leadMs = 0): number | null => {
  if (isAlwaysAwake(awakeHours)) return null;
  return windowsAround(awakeHours, afterMs, leadMs).find(({ start }) => start > afterMs)?.start ?? null;
};

/**
 * The longest time the schedule keeps the stage asleep in one go, in seconds: the longest gap between two windows
 * over a week. A whole week for a schedule that is never awake on most days is still at most a week.
 */
export const longestSleepSeconds = (awakeHours: AwakeHours, nowMs: number = Date.now()): number => {
  if (isAlwaysAwake(awakeHours)) return 0;
  const windows = windowsAround(awakeHours, nowMs);
  let longest = 0;
  for (let index = 1; index < windows.length; index++) {
    longest = Math.max(longest, windows[index]!.start - windows[index - 1]!.end);
  }
  return Math.round(longest / 1000);
};
