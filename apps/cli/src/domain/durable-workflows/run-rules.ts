import { randomBytes } from 'node:crypto';
import type { RunStep } from './run-history';

/** AWS accepts 1–64 letters, digits, `-` and `_` as a durable execution name. */
export const RUN_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

const RERUN_SUFFIX = /-rerun-[a-z0-9]{6}$/;

/**
 * The id of a new run that repeats `runId`. AWS keeps a finished run's id until its retention ends and answers a new
 * start with that id with the old run, so a rerun always needs a new id. Rerunning a rerun replaces its suffix instead
 * of stacking another one.
 */
export const rerunRunId = (runId: string, random = () => randomBytes(6).toString('hex')) => {
  const suffix = `-rerun-${BigInt(`0x${random()}`).toString(36).padStart(6, '0').slice(-6)}`;
  const base = runId.replace(RERUN_SUFFIX, '').slice(0, 64 - suffix.length);
  return `${base}${suffix}`;
};

/** `30m`, `24h`, `7d`, `90s`, or anything `Date` parses. Undefined when the value cannot be read. */
export const parseSince = (value: string | number, now = Date.now()): Date | undefined => {
  const relative = String(value)
    .trim()
    .match(/^(\d+)\s*([smhd])$/);
  if (relative) {
    const unitMs = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[relative[2] as 's' | 'm' | 'h' | 'd'];
    return new Date(now - Number(relative[1]) * unitMs);
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
};

export type CallbackChoice =
  | { ok: true; callbackId: string }
  | { ok: false; reason: 'none-waiting' | 'several-waiting' | 'not-in-run'; waiting: RunStep[] };

/** Picks the callback to answer: the one given, or the only one the run waits for. */
export const chooseCallback = (waiting: RunStep[], requested?: string): CallbackChoice => {
  if (requested) {
    return waiting.some((step) => step.callbackId === requested)
      ? { ok: true, callbackId: requested }
      : { ok: false, reason: 'not-in-run', waiting };
  }
  if (waiting.length === 1) return { ok: true, callbackId: waiting[0].callbackId };
  return { ok: false, reason: waiting.length ? 'several-waiting' : 'none-waiting', waiting };
};
