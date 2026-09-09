import { useCallback, useEffect, useRef, useState } from "react";
import {
  createClientCacheControls,
  type ClientCacheCategory,
  type ClientCacheUsageRow,
} from "../clientCache/controls";
import type { createClientCacheDiagnostics } from "../clientCache/diagnostics";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { MediaReadCache } from "../clientCache/media/mediaReadCache";

export type ClientCacheClearTarget = ClientCacheCategory | "all";
export interface ClientCacheSettingsOwners {
  cache: ClientReadCache;
  covers?: Pick<MediaReadCache, "usage" | "invalidateScope">;
  pages?: Pick<MediaReadCache, "usage" | "invalidateScope">;
  diagnostics?: Pick<
    ReturnType<typeof createClientCacheDiagnostics>,
    "snapshot"
  >;
}
type Status = "loading" | "ready" | "unavailable";

/** Account-bound, disposable caches only. Capture the deletion lease before
 * opening platform confirmation, then retire both reads and actions on A→B→A. */
export function useClientCacheSettings({
  cache,
  covers,
  pages,
  diagnostics,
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
  const [metrics, setMetrics] = useState({
    hits: 0,
    misses: 0,
    refreshes: 0,
    failures: 0,
    averageReadMs: 0,
  });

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
      const counters = Object.values(diagnostics?.snapshot() ?? {});
      const count = counters.reduce((sum, value) => sum + value.readCount, 0);
      setMetrics({
        hits: counters.reduce(
          (sum, value) => sum + value.events.hit + value.events["stale-hit"],
          0,
        ),
        misses: counters.reduce((sum, value) => sum + value.events.miss, 0),
        refreshes: counters.reduce(
          (sum, value) => sum + value.events.revalidate,
          0,
        ),
        failures: counters.reduce(
          (sum, value) => sum + value.events["storage-failure"],
          0,
        ),
        averageReadMs: count
          ? counters.reduce(
              (sum, value) => sum + value.averageReadMs * value.readCount,
              0,
            ) / count
          : 0,
      });
    } catch {
      if (!current()) return;
      setRows([]);
      setStatus("unavailable");
    }
  }, [diagnostics]);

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

  return {
    data: { rows, status, busy, feedback, metrics },
    actions: { refresh, clear },
  };
}
