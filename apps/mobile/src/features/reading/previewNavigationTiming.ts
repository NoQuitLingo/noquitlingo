export type ReadingPreviewNavigationTrigger = "continue_card" | "nav";

interface PendingReadingNavigation {
  startedAtMs: number;
  trigger: ReadingPreviewNavigationTrigger;
}

interface ReadingPreviewNavigationTimingOptions {
  enabled: boolean;
  maxAgeMs?: number;
  now?: () => number;
}

export interface ReadingPreviewNavigationEntry {
  trigger: ReadingPreviewNavigationTrigger;
  navigationToSessionMs: number;
  jsRuntimeToNavigationMs: number;
  jsRuntimeToSessionMs: number;
}

export const createReadingPreviewNavigationTiming = ({
  enabled,
  maxAgeMs = 30_000,
  now = Date.now,
}: ReadingPreviewNavigationTimingOptions) => {
  const jsRuntimeStartedAtMs = now();
  let pending: PendingReadingNavigation | null = null;

  const mark = (trigger: ReadingPreviewNavigationTrigger) => {
    if (!enabled) return;
    pending = { startedAtMs: now(), trigger };
  };

  const consume = (
    sessionStartedAtMs = now(),
  ): ReadingPreviewNavigationEntry | null => {
    const navigation = pending;
    pending = null;
    if (!enabled || !navigation) return null;

    const navigationToSessionMs = sessionStartedAtMs - navigation.startedAtMs;
    if (navigationToSessionMs < 0 || navigationToSessionMs > maxAgeMs) {
      return null;
    }

    return {
      trigger: navigation.trigger,
      navigationToSessionMs,
      jsRuntimeToNavigationMs: Math.max(
        0,
        navigation.startedAtMs - jsRuntimeStartedAtMs,
      ),
      jsRuntimeToSessionMs: Math.max(
        0,
        sessionStartedAtMs - jsRuntimeStartedAtMs,
      ),
    };
  };

  return { consume, mark };
};

const readingPreviewNavigationTiming = createReadingPreviewNavigationTiming({
  enabled: process.env.EXPO_PUBLIC_READING_PREVIEW_DIAGNOSTICS === "true",
});

export const markReadingPreviewNavigationStart =
  readingPreviewNavigationTiming.mark;
export const consumeReadingPreviewNavigationStart =
  readingPreviewNavigationTiming.consume;
