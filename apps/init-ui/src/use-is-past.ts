import { useCallback, useSyncExternalStore } from 'react';

/**
 * Calls `onCome` once `clock` has reached `moment`. Returns how to stop waiting.
 *
 * A timer can fire a millisecond before the clock reaches the moment, so it is set again until it has.
 */
export const onceMomentComes = (moment: number, clock: () => number, onCome: () => void): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    timer = setTimeout(
      () => {
        if (moment <= clock()) onCome();
        else arm();
      },
      Math.max(moment - clock(), 1)
    );
  };
  if (clock() < moment) arm();
  return () => clearTimeout(timer);
};

/**
 * Whether a moment of `clock` has come. The clock is the store: the answer is read from it as the component renders,
 * and the component renders again when the moment comes.
 */
export const useIsPast = (moment: number, clock: () => number = Date.now): boolean => {
  const subscribe = useCallback((onChange: () => void) => onceMomentComes(moment, clock, onChange), [moment, clock]);
  return useSyncExternalStore(subscribe, () => moment <= clock());
};
