import { useEffect, useState } from "react";

export const DEFAULT_LOADING_INDICATOR_DELAY_MS = 200;

/**
 * Avoids painting a loading indicator for requests that finish within a brief
 * route transition, while still surfacing feedback when a request is slow.
 */
export function useDelayedLoading(
  isLoading: boolean,
  delayMs = DEFAULT_LOADING_INDICATOR_DELAY_MS,
): boolean {
  const [isDelayElapsed, setIsDelayElapsed] = useState(false);

  useEffect(() => {
    if (!isLoading) {
      setIsDelayElapsed(false);
      return;
    }

    const timeoutId = window.setTimeout(() => {
      setIsDelayElapsed(true);
    }, delayMs);

    return () => window.clearTimeout(timeoutId);
  }, [delayMs, isLoading]);

  return isLoading && isDelayElapsed;
}
