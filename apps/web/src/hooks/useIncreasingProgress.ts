import { useState } from "react";

/** Ease forward transfer measurements, not resets or corrections. Preserve
 * the transition on unrelated renders so they do not cut it short. */
export function useIncreasingProgress(value: number | null): boolean {
  const [previous, setPrevious] = useState({ value, ease: false });
  if (Object.is(value, previous.value)) return previous.ease;

  const ease =
    value !== null &&
    previous.value !== null &&
    (value > previous.value || (value === previous.value && previous.ease));
  setPrevious({ value, ease });
  return ease;
}
