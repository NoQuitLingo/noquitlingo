import { useEffect, useSyncExternalStore } from "react";
import {
  getCurrentActivityContext,
  getCurrentActivityRuntimeEpoch,
  removeActivitySource,
  subscribeCurrentActivity,
  upsertActivitySource,
  type UpsertActivitySourceInput,
} from "./store";
import type { CurrentActivityContextV1 } from "./types";

export type ActivitySourceInput = UpsertActivitySourceInput | null | undefined;

export function useCurrentActivityContext(): CurrentActivityContextV1 {
  return useSyncExternalStore(
    subscribeCurrentActivity,
    getCurrentActivityContext,
    getCurrentActivityContext,
  );
}

export function useActivitySource(
  ownerId: string,
  input: ActivitySourceInput,
): void {
  const runtimeEpoch = useSyncExternalStore(
    subscribeCurrentActivity,
    getCurrentActivityRuntimeEpoch,
    getCurrentActivityRuntimeEpoch,
  );

  useEffect(() => {
    if (!input) {
      removeActivitySource(ownerId);
      return;
    }
    upsertActivitySource(ownerId, input);
  }, [ownerId, input, runtimeEpoch]);

  useEffect(
    () => () => {
      removeActivitySource(ownerId);
    },
    [ownerId],
  );
}
