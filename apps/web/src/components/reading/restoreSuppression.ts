export interface RestoreSuppressionScheduler {
  setTimeout(callback: () => void, delay?: number): number;
  clearTimeout(id: number): void;
  requestAnimationFrame(callback: () => void): number;
}

interface RestoreSuppressionTracker {
  setProgressSuppressed(suppressed: boolean): void;
}

type RestoreSuppressionTrackerRef =
  | { current: RestoreSuppressionTracker | null }
  | undefined;

function getBrowserScheduler(): RestoreSuppressionScheduler {
  return {
    setTimeout: window.setTimeout.bind(window),
    clearTimeout: window.clearTimeout.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
  };
}

export function scheduleRestoreSuppressionRelease(
  trackerRef: RestoreSuppressionTrackerRef,
  scheduler: RestoreSuppressionScheduler = getBrowserScheduler(),
  delayMs = 180,
  onRelease?: () => void,
) {
  const release = () => {
    onRelease?.();
    trackerRef?.current?.setProgressSuppressed(false);
  };
  const timer = scheduler.setTimeout(() => {
    scheduler.requestAnimationFrame(() => {
      scheduler.requestAnimationFrame(release);
    });
  }, delayMs);

  return () => {
    scheduler.clearTimeout(timer);
    release();
  };
}
