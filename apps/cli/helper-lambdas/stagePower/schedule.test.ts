import { describe, expect, test } from 'bun:test';
import type { AwakeHours } from './contract';
import { isTimeZone, nextWindowStart, parseClock, scheduleAt, zonedTimeToInstant } from './schedule';

const at = (iso: string) => Date.parse(iso);
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

const workdays: AwakeHours = {
  timezone: 'Europe/Prague',
  days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
  from: '08:00',
  to: '19:00'
};

describe('awake hours as points in time', () => {
  test('reads clock times, and 24:00 only where the end of a day is allowed', () => {
    expect(parseClock('08:00')).toBe(480);
    expect(parseClock('23:59')).toBe(1439);
    expect(parseClock('24:00')).toBeUndefined();
    expect(parseClock('24:00', { endOfDay: true })).toBe(1440);
    for (const bad of ['8:00', '08:60', '25:00', '0800', '', 8, undefined]) expect(parseClock(bad)).toBeUndefined();
  });

  test('knows a time zone from a typo', () => {
    expect(isTimeZone('Europe/Prague')).toBe(true);
    expect(isTimeZone('UTC')).toBe(true);
    expect(isTimeZone('Europe/Pragu')).toBe(false);
    expect(isTimeZone('')).toBe(false);
    expect(isTimeZone(1)).toBe(false);
  });

  // Tuesday 1 December 2026. Prague is on UTC+1 in winter.
  test.each([
    ['before the window', '2026-12-01T06:59:00Z', false, '2026-11-30T18:00:00.000Z', '2026-12-01T07:00:00.000Z'],
    ['at its first minute', '2026-12-01T07:00:00Z', true, '2026-12-01T07:00:00.000Z', '2026-12-01T18:00:00.000Z'],
    ['in the afternoon', '2026-12-01T15:30:00Z', true, '2026-12-01T07:00:00.000Z', '2026-12-01T18:00:00.000Z'],
    ['at its end', '2026-12-01T18:00:00Z', false, '2026-12-01T18:00:00.000Z', '2026-12-02T07:00:00.000Z'],
    // Friday evening: the next window is Monday morning.
    ['on Friday evening', '2026-12-04T20:00:00Z', false, '2026-12-04T18:00:00.000Z', '2026-12-07T07:00:00.000Z'],
    ['on Sunday', '2026-12-06T12:00:00Z', false, '2026-12-04T18:00:00.000Z', '2026-12-07T07:00:00.000Z']
  ])('working hours %s', (_name, now, awake, since, nextChangeAt) => {
    const result = scheduleAt(workdays, at(now));
    expect({ awake: result.awake, since: iso(result.since), nextChangeAt: iso(result.nextChangeAt) }).toEqual({
      awake,
      since,
      nextChangeAt
    });
  });

  test('a window that crosses midnight belongs to the day it starts on', () => {
    const nights: AwakeHours = { timezone: 'UTC', days: ['friday'], from: '22:00', to: '06:00' };
    // Friday 4 December 2026, 23:00: awake until Saturday 06:00.
    expect(scheduleAt(nights, at('2026-12-04T23:00:00Z'))).toEqual({
      awake: true,
      since: at('2026-12-04T22:00:00Z'),
      nextChangeAt: at('2026-12-05T06:00:00Z')
    });
    expect(scheduleAt(nights, at('2026-12-05T05:59:00Z')).awake).toBe(true);
    expect(scheduleAt(nights, at('2026-12-05T06:00:00Z')).awake).toBe(false);
    // Saturday is not listed, so Saturday 23:00 is asleep until next Friday.
    expect(scheduleAt(nights, at('2026-12-05T23:00:00Z'))).toEqual({
      awake: false,
      since: at('2026-12-05T06:00:00Z'),
      nextChangeAt: at('2026-12-11T22:00:00Z')
    });
  });

  test('whole days that follow each other are one window', () => {
    const wholeDays: AwakeHours = { timezone: 'UTC', days: ['monday', 'tuesday'], from: '00:00', to: '24:00' };
    expect(scheduleAt(wholeDays, at('2026-12-01T12:00:00Z'))).toEqual({
      awake: true,
      since: at('2026-11-30T00:00:00Z'),
      nextChangeAt: at('2026-12-02T00:00:00Z')
    });
  });

  test('awake around the clock on every day never changes', () => {
    const always: AwakeHours = {
      timezone: 'UTC',
      days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'],
      from: '00:00',
      to: '24:00'
    };
    expect(scheduleAt(always, at('2026-12-01T12:00:00Z'))).toEqual({ awake: true, since: 0, nextChangeAt: null });
    expect(nextWindowStart(always, at('2026-12-01T12:00:00Z'))).toBeNull();
  });

  test('a check that was missed changes nothing: the answer depends only on the time asked about', () => {
    // No check ran between 17:55 and 18:25. The first one after the gap sees the same end of the window.
    const late = scheduleAt(workdays, at('2026-12-01T18:25:00Z'));
    const onTime = scheduleAt(workdays, at('2026-12-01T18:00:00Z'));
    expect(late).toEqual(onTime);
  });
});

describe('daylight saving time', () => {
  // In Prague the clocks go forward on 29 March 2026 (02:00 becomes 03:00) and back on 25 October 2026 (03:00 becomes
  // 02:00).
  test('the hours follow the wall clock across the change', () => {
    const everyDay: AwakeHours = { ...workdays, days: ['saturday', 'sunday', 'monday'] };
    // Saturday 28 March, winter time: 08:00 is 07:00 UTC. Sunday 29 March, summer time: 08:00 is 06:00 UTC.
    expect(scheduleAt(everyDay, at('2026-03-28T06:30:00Z')).nextChangeAt).toBe(at('2026-03-28T07:00:00Z'));
    expect(scheduleAt(everyDay, at('2026-03-29T05:30:00Z')).nextChangeAt).toBe(at('2026-03-29T06:00:00Z'));
    // Sunday 25 October, back on winter time: 08:00 is 07:00 UTC again, and 19:00 is 18:00 UTC.
    expect(scheduleAt(everyDay, at('2026-10-25T06:30:00Z'))).toEqual({
      awake: false,
      since: at('2026-10-24T17:00:00Z'),
      nextChangeAt: at('2026-10-25T07:00:00Z')
    });
    expect(scheduleAt(everyDay, at('2026-10-25T12:00:00Z')).nextChangeAt).toBe(at('2026-10-25T18:00:00Z'));
  });

  test('a time the clocks jump over takes effect that much later', () => {
    // 02:30 does not exist on 29 March. It is read as 03:30 summer time, which is 01:30 UTC.
    expect(iso(zonedTimeToInstant({ year: 2026, month: 3, day: 29, minutes: 150 }, 'Europe/Prague'))).toBe(
      '2026-03-29T01:30:00.000Z'
    );
    const early: AwakeHours = { timezone: 'Europe/Prague', days: ['sunday'], from: '02:30', to: '05:00' };
    expect(scheduleAt(early, at('2026-03-29T01:15:00Z')).awake).toBe(false);
    expect(scheduleAt(early, at('2026-03-29T01:30:00Z')).awake).toBe(true);
  });

  test('a time that happens twice takes effect the first time, and the stage does not wake again for the second', () => {
    // 02:30 happens at 00:30 UTC (summer time) and again at 01:30 UTC (winter time) on 25 October.
    expect(iso(zonedTimeToInstant({ year: 2026, month: 10, day: 25, minutes: 150 }, 'Europe/Prague'))).toBe(
      '2026-10-25T00:30:00.000Z'
    );
    const late: AwakeHours = { timezone: 'Europe/Prague', days: ['saturday'], from: '20:00', to: '02:30' };
    expect(scheduleAt(late, at('2026-10-25T00:29:00Z')).awake).toBe(true);
    expect(scheduleAt(late, at('2026-10-25T00:30:00Z')).awake).toBe(false);
    // 01:15 UTC is 02:15 on the wall clock for the second time. The stage stays asleep.
    expect(scheduleAt(late, at('2026-10-25T01:15:00Z')).awake).toBe(false);
  });

  test('works on the other side of the world', () => {
    // New York goes forward on 8 March 2026 and back on 1 November 2026.
    const newYork: AwakeHours = {
      timezone: 'America/New_York',
      days: ['sunday', 'monday'],
      from: '09:00',
      to: '17:00'
    };
    expect(scheduleAt(newYork, at('2026-03-08T12:00:00Z')).nextChangeAt).toBe(at('2026-03-08T13:00:00Z'));
    expect(scheduleAt(newYork, at('2026-11-01T12:00:00Z')).nextChangeAt).toBe(at('2026-11-01T14:00:00Z'));
  });
});

describe('the wake-up after a sleep by hand', () => {
  test('is the start of the next window, not of the one that is running', () => {
    expect(iso(nextWindowStart(workdays, at('2026-12-01T10:00:00Z')))).toBe('2026-12-02T07:00:00.000Z');
    expect(iso(nextWindowStart(workdays, at('2026-12-01T20:00:00Z')))).toBe('2026-12-02T07:00:00.000Z');
    expect(iso(nextWindowStart(workdays, at('2026-12-04T20:00:00Z')))).toBe('2026-12-07T07:00:00.000Z');
  });
});

describe('a wake that starts before the awake hours', () => {
  const lead = 12 * 60_000;

  test('moves the start of each window by the lead, and leaves the end where it is', () => {
    // Tuesday 1 December: 08:00 in Prague is 07:00 UTC, so the wake starts at 06:48 UTC.
    expect(scheduleAt(workdays, at('2026-12-01T06:47:00Z'), lead)).toEqual({
      awake: false,
      since: at('2026-11-30T18:00:00Z'),
      nextChangeAt: at('2026-12-01T06:48:00Z')
    });
    expect(scheduleAt(workdays, at('2026-12-01T06:48:00Z'), lead)).toEqual({
      awake: true,
      since: at('2026-12-01T06:48:00Z'),
      nextChangeAt: at('2026-12-01T18:00:00Z')
    });
    expect(iso(nextWindowStart(workdays, at('2026-12-01T10:00:00Z'), lead))).toBe('2026-12-02T06:48:00.000Z');
    // Without a lead: when the awake hours themselves start.
    expect(iso(nextWindowStart(workdays, at('2026-12-01T10:00:00Z')))).toBe('2026-12-02T07:00:00.000Z');
  });

  test('wakes nothing on a day without awake hours, and starts Monday’s wake on Sunday night when it must', () => {
    // Saturday 5 December: no window, so no wake at the time a weekday's would start.
    expect(scheduleAt(workdays, at('2026-12-05T06:50:00Z'), lead).awake).toBe(false);
    expect(scheduleAt(workdays, at('2026-12-05T06:50:00Z'), lead).nextChangeAt).toBe(at('2026-12-07T06:48:00Z'));
    // Mondays from 00:05 UTC: the wake starts at 23:53 on Sunday, and only then.
    const mondays: AwakeHours = { timezone: 'UTC', days: ['monday'], from: '00:05', to: '06:00' };
    expect(scheduleAt(mondays, at('2026-12-06T23:52:00Z'), lead).awake).toBe(false);
    expect(scheduleAt(mondays, at('2026-12-06T23:53:00Z'), lead).awake).toBe(true);
    expect(scheduleAt(mondays, at('2026-12-05T23:53:00Z'), lead).awake).toBe(false);
  });

  test('joins a window to the one before when its wake starts before that one ends', () => {
    // Awake until 23:55 and again from 00:00: a 5-minute gap that the 12-minute lead closes.
    const almostAlways: AwakeHours = { timezone: 'UTC', days: ['monday', 'tuesday'], from: '00:00', to: '23:55' };
    expect(scheduleAt(almostAlways, at('2026-11-30T23:56:00Z')).awake).toBe(false);
    expect(scheduleAt(almostAlways, at('2026-11-30T23:56:00Z'), lead)).toEqual({
      awake: true,
      since: at('2026-11-29T23:48:00Z'),
      nextChangeAt: at('2026-12-01T23:55:00Z')
    });
  });

  test('counts the lead in real time on the days the clocks change', () => {
    const everyDay: AwakeHours = { ...workdays, days: ['saturday', 'sunday', 'monday'] };
    // Prague goes forward on 29 March 2026: 08:00 is 07:00 UTC on Saturday and 06:00 UTC on Sunday.
    expect(scheduleAt(everyDay, at('2026-03-28T06:00:00Z'), lead).nextChangeAt).toBe(at('2026-03-28T06:48:00Z'));
    expect(scheduleAt(everyDay, at('2026-03-29T05:00:00Z'), lead).nextChangeAt).toBe(at('2026-03-29T05:48:00Z'));
    // 03:00 on 29 March comes right after 01:59: 12 minutes before it is 01:48 winter time, 00:48 UTC.
    const atThree: AwakeHours = { timezone: 'Europe/Prague', days: ['sunday'], from: '03:00', to: '05:00' };
    expect(scheduleAt(atThree, at('2026-03-29T00:47:00Z'), lead).awake).toBe(false);
    expect(scheduleAt(atThree, at('2026-03-29T00:48:00Z'), lead).awake).toBe(true);
    // 02:30 does not exist that day and becomes 03:30 summer time (01:30 UTC): the wake starts at 01:18 UTC.
    const atHalfPastTwo: AwakeHours = { ...atThree, from: '02:30' };
    expect(scheduleAt(atHalfPastTwo, at('2026-03-29T01:00:00Z'), lead).nextChangeAt).toBe(at('2026-03-29T01:18:00Z'));
    // 02:30 happens twice on 25 October: the first time, 00:30 UTC, counts, so the wake starts at 00:18 UTC.
    const autumn: AwakeHours = { timezone: 'Europe/Prague', days: ['sunday'], from: '02:30', to: '05:00' };
    expect(scheduleAt(autumn, at('2026-10-25T00:00:00Z'), lead).nextChangeAt).toBe(at('2026-10-25T00:18:00Z'));
    // New York goes forward on 14 March 2027: 08:00 is 13:00 UTC on Friday and 12:00 UTC on Monday.
    const newYork: AwakeHours = {
      timezone: 'America/New_York',
      days: ['friday', 'monday'],
      from: '08:00',
      to: '17:00'
    };
    expect(scheduleAt(newYork, at('2027-03-12T12:00:00Z'), lead).nextChangeAt).toBe(at('2027-03-12T12:48:00Z'));
    expect(scheduleAt(newYork, at('2027-03-15T11:00:00Z'), lead).nextChangeAt).toBe(at('2027-03-15T11:48:00Z'));
  });
});
