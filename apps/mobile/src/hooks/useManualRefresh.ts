import { useCallback, useEffect, useRef, useState } from "react";

/** RefreshControl reflects a gesture, never an unrelated background read. */
export function useManualRefresh(
  action: () => Promise<unknown>,
  scope: string | null,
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
    try {
      await action();
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setRefreshing(false);
      }
    }
  }, [action]);
  return { refreshing, refresh };
}
