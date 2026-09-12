import { useCallback, useEffect, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import {
  assertReadRefreshSucceeded,
  type ReadRefreshOutcome,
} from "@lumoralingo/shared";

/** RefreshControl reflects a gesture, never an unrelated background read. */
export function useManualRefresh(
  action: () => Promise<ReadRefreshOutcome>,
  scope: string | null,
  onFailure: (error: unknown) => void,
) {
  const [refreshing, setRefreshing] = useState(false);
  const pending = useRef<object | null>(null);
  useEffect(() => {
    pending.current = null;
    setRefreshing(false);
    return () => {
      pending.current = null;
    };
  }, [scope]);
  const refresh = useCallback(async () => {
    if (pending.current) return;
    const request = {};
    pending.current = request;
    setRefreshing(true);
    const isCurrent = authService.captureRuntimeGuard();
    try {
      assertReadRefreshSucceeded(await action());
    } catch (error) {
      if (pending.current === request && isCurrent()) onFailure(error);
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setRefreshing(false);
      }
    }
  }, [action, onFailure]);
  return { refreshing, refresh };
}
