import { useEffect, useSyncExternalStore } from "react";
import type {
  NanoPreparationController,
  NanoPreparationSnapshot,
  NanoPreparationStatus,
} from "./preparation";

export function useNanoPreparation(
  controller: NanoPreparationController,
): NanoPreparationSnapshot {
  return useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
}
/** Pronunciation controls need phase changes, not every byte-progress render. */
export function useNanoPreparationStatus(
  controller: NanoPreparationController,
): NanoPreparationStatus {
  return useSyncExternalStore(
    controller.subscribe,
    controller.getStatus,
    controller.getStatus,
  );
}

/** Only an already-visible reader may speculate. Observe file readiness, never start a download. */
export function useReaderNanoWarmup(
  enabled: boolean,
  controller: NanoPreparationController,
  warm: () => void,
): void {
  // Don't rerender the reader for every download progress/phase change.
  const ready = useSyncExternalStore(
    controller.subscribe,
    () => enabled && controller.getStatus() === "ready",
    () => false,
  );
  useEffect(() => {
    if (!ready) return;
    const run = () => {
      if (controller.getStatus() === "ready") warm();
    };
    if (typeof requestIdleCallback === "function") {
      const idle = requestIdleCallback(run);
      return () => cancelIdleCallback(idle);
    }
    // Give the first visible frame a turn on hosts without idle callbacks.
    const timer = setTimeout(run, 50);
    return () => clearTimeout(timer);
  }, [controller, ready, warm]);
}
