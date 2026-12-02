import { useLayoutEffect, useRef } from "react";

/** Ease forward transfer measurements, not resets or corrections. Preserve
 * the transition on unrelated renders so they do not cut it short. */
export function useIncreasingProgress(value: number | null): boolean {
  const previous = useRef<{ value: number | null; ease: boolean }>({
    value: null,
    ease: false,
  });
  const ease =
    value !== null &&
    previous.current.value !== null &&
    (value > previous.current.value ||
      (value === previous.current.value && previous.current.ease));
  useLayoutEffect(() => {
    previous.current = { value, ease };
  }, [value, ease]);
  return ease;
}
