import { useCallback, useSyncExternalStore } from 'react';

/**
 * Whether a moment of `clock` has come. The clock is the store: the answer is read from it as the component renders,
 * and the component renders again when the moment comes.
 */
export const useIsPast = (moment: number, clock: () => number = Date.now): boolean => {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const timer = setTimeout(onChange, moment - clock());
      return () => clearTimeout(timer);
    },
    [moment, clock]
  );
  return useSyncExternalStore(subscribe, () => moment <= clock());
};
