import { describe, expect, test } from 'bun:test';
import { onceMomentComes } from './use-is-past';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('waiting for a moment of a clock', () => {
  test('a timer that fires before the clock reaches the moment waits again', async () => {
    let now = 0;
    let told = 0;
    const stop = onceMomentComes(
      5,
      () => now,
      () => {
        told += 1;
      }
    );
    // The timer's five milliseconds pass, but the clock reads one less.
    now = 4;
    await pause(30);
    expect(told).toBe(0);
    now = 5;
    await pause(30);
    expect(told).toBe(1);
    stop();
  });

  test('a moment that has already come sets no timer', async () => {
    let told = 0;
    const stop = onceMomentComes(
      5,
      () => 5,
      () => {
        told += 1;
      }
    );
    await pause(15);
    expect(told).toBe(0);
    stop();
  });

  test('stopping ends the wait', async () => {
    let now = 0;
    let told = 0;
    const stop = onceMomentComes(
      5,
      () => now,
      () => {
        told += 1;
      }
    );
    stop();
    now = 10;
    await pause(20);
    expect(told).toBe(0);
  });
});
