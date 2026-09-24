import { useCallback, useEffect, useRef, useState } from "react";
import {
  createClientCacheControls,
  type ClientCacheCategory,
  type ClientCacheUsageRow,
} from "../clientCache/controls";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { CLIENT_CACHE_LIMITS } from "../clientCache/policies";
import {
  MEDIA_CACHE_LIMITS,
  PAGE_IMAGE_CACHE_LIMITS,
} from "../clientCache/media/types";
import type { MediaReadCache } from "../clientCache/media/mediaReadCache";

export type ClientCacheClearTarget = ClientCacheCategory | "all";
export interface ClientCacheSettingsOwners {
  cache: ClientReadCache;
  covers?: Pick<MediaReadCache, "usage" | "invalidateScope">;
  pages?: Pick<MediaReadCache, "usage" | "invalidateScope">;
}
type Status = "loading" | "ready" | "unavailable";

/** Account-bound, disposable caches only. Capture the deletion lease before
 * opening platform confirmation, then retire both reads and actions on A→B→A. */
export function useClientCacheSettings({
  cache,
  covers,
  pages,
}: ClientCacheSettingsOwners) {
  const controls = useRef<ReturnType<typeof createClientCacheControls> | null>(
    null,
  );
  const generation = useRef(0);
  const readSequence = useRef(0);
  const clearing = useRef(false);
  const [rows, setRows] = useState<ClientCacheUsageRow[]>([]);
  const [status, setStatus] = useState<Status>("loading");
  const [busy, setBusy] = useState<ClientCacheClearTarget | null>(null);
  const [feedback, setFeedback] = useState<"cleared" | "failed" | null>(null);

  const refresh = useCallback(async () => {
    const owner = controls.current;
    if (!owner) return;
    const epoch = generation.current;
    const read = ++readSequence.current;
    const current = () =>
      controls.current === owner &&
      generation.current === epoch &&
      readSequence.current === read;
    setStatus("loading");
    try {
      const result = await owner.snapshot();
      if (!current()) return;
      setRows(result.rows);
      setStatus(
        result.rows.some((row) => row.usage === null) ? "unavailable" : "ready",
      );
    } catch {
      if (!current()) return;
      setRows([]);
      setStatus("unavailable");
    }
  }, []);

  useEffect(() => {
    const owner = createClientCacheControls(cache, covers, pages);
    controls.current = owner;
    const unsubscribe = cache.subscribe((change) => {
      if (change.kind === "scope") {
        generation.current++;
        clearing.current = false;
        setRows([]);
        setBusy(null);
        setFeedback(null);
      }
      void refresh();
    });
    void refresh();
    return () => {
      generation.current++;
      readSequence.current++;
      clearing.current = false;
      controls.current = null;
      unsubscribe();
      owner.dispose();
    };
  }, [cache, covers, pages, refresh]);

  const clear = useCallback(
    async (target: ClientCacheClearTarget, confirm: () => Promise<boolean>) => {
      const owner = controls.current;
      if (!owner || clearing.current) return;
      const epoch = generation.current;
      const execute = owner.prepareClear(target);
      const current = () =>
        controls.current === owner && generation.current === epoch;
      clearing.current = true;
      setBusy(target);
      setFeedback(null);
      try {
        if (!(await confirm()) || !current()) return;
        const success = await execute();
        if (!current()) return;
        setFeedback(success ? "cleared" : "failed");
        await refresh();
      } catch {
        if (current()) setFeedback("failed");
      } finally {
        if (current()) {
          clearing.current = false;
          setBusy(null);
        }
      }
    },
    [refresh],
  );

  // Domain budgets share one JSON limit; image caches have separate limits.
  // Usage is scoped to the current account, while limits are device-wide.
  const totalLimitBytes =
    CLIENT_CACHE_LIMITS.maxBytes +
    (covers ? MEDIA_CACHE_LIMITS.maxBytes : 0) +
    (pages ? PAGE_IMAGE_CACHE_LIMITS.maxBytes : 0);
  const totalUsedBytes =
    rows.length > 0 && rows.every((row) => row.usage !== null)
      ? rows.reduce((sum, row) => sum + (row.usage?.bytes ?? 0), 0)
      : null;

  return {
    data: { rows, status, busy, feedback, totalLimitBytes, totalUsedBytes },
    actions: { refresh, clear },
  };
}
