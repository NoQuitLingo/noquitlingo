import { useCallback, useEffect, useRef } from "react";

import { useEventCallback } from "../../hooks/useEventCallback";

// Let the example screen enter and establish the scene before opening its sheet.
const sampleStartDelayMs = 500;

export function useConsentSampleAutoplay(
  play: () => void,
  delayMs = sampleStartDelayMs,
) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = useCallback(() => {
    if (timer.current === null) return;
    clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const start = useEventCallback(() => {
    cancel();
    play();
  });

  useEffect(() => {
    timer.current = setTimeout(start, delayMs);
    return cancel;
  }, [cancel, delayMs, start]);

  return { start, cancel };
}
