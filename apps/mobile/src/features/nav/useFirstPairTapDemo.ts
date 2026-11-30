import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useSharedValue, withTiming } from "react-native-reanimated";

export function useFirstPairTapDemo(
  enabled: boolean,
  showPair: (swapped: boolean, animate?: boolean) => void,
) {
  const [displayedSlots, setDisplayedSlots] = useState(0);
  const onIntroShotDisplay = useCallback((slot: 0 | 1) => {
    setDisplayedSlots((mask) => mask | (1 << slot));
  }, []);
  const tapPulse = useSharedValue(1); // 1 is fully faded out.
  const consumed = useRef(false);
  const cancel = useRef<((restore: boolean) => void) | null>(null);
  const takeOver = useCallback(() => {
    consumed.current = true;
    cancel.current?.(false); // A real tap or swipe takes over the pair as it is.
    cancel.current = null;
  }, []);

  useEffect(() => {
    if (!enabled || displayedSlots !== 3 || consumed.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let showingBack = false;
    const tap = (back: boolean) => {
      showingBack = back;
      tapPulse.set(0);
      tapPulse.set(withTiming(1, { duration: 460 }));
      showPair(back);
    };
    const stop = (restore: boolean) => {
      clearTimeout(timer);
      timer = undefined;
      tapPulse.set(1);
      if (restore && showingBack) showPair(false, false);
      showingBack = false;
    };
    const start = () => {
      if (consumed.current || timer !== undefined) return;
      timer = setTimeout(() => {
        consumed.current = true;
        tap(true);
        // Hold the revealed photo before demonstrating the very same tap again.
        timer = setTimeout(() => {
          timer = undefined;
          tap(false);
        }, 1350);
      }, 950);
    };
    cancel.current = stop;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") start();
      else stop(true);
    });
    if (AppState.currentState === "active") start();
    return () => {
      subscription.remove();
      cancel.current = null;
      stop(true);
    };
  }, [displayedSlots, enabled, showPair, tapPulse]);

  return { onIntroShotDisplay, takeOver, tapPulse };
}
