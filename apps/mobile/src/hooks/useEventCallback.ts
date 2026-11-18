import { useCallback, useLayoutEffect, useRef } from "react";

/** Stable imperative event handler with the latest committed implementation.
 * Not for render functions: visual inputs must still invalidate their consumers. */
export function useEventCallback<Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
): (...args: Args) => Result {
  const committed = useRef(callback);
  useLayoutEffect(() => {
    committed.current = callback;
  }, [callback]);
  return useCallback((...args: Args) => committed.current(...args), []);
}
