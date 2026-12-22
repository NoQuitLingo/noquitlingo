import {
  CLIENT_CACHE_LIMITS,
  CLIENT_CACHE_STORAGE_VERSION,
  createCacheKey,
  createSqliteCacheStorage,
  type CacheEntry,
  type ClientReadCache,
} from "@noquitlingo/shared/client-cache";
import {
  beginPreviewDiagnostics,
  PREVIEW_DIAGNOSTICS_ENABLED,
  type PreviewDiagnosticEventInput,
  type PreviewDiagnosticsHandle,
} from "./previewDiagnostics";

import { openMobileSqlite } from "../../lib/mobileSqliteDriver";

const PROBE_DEADLINE_MS = 15_000;

/** Exercise the real native parameter bridge, never the application cache DB. */
async function probe(
  record: (name: string, input: PreviewDiagnosticEventInput) => void,
) {
  const lease = await openMobileSqlite({ memory: true });
  const database = lease.database;
  try {
    const [legacy] = await database.all<{
      collision: number;
      empty: number;
    }>("SELECT ? = ? AS collision, hex(?) = '' AS empty", [
      '\0["probe-account","navigation"]',
      '\0["probe-account","statistics"]',
      '\0["probe-account","navigation"]',
    ]);
    record("storage.legacy_boundary", {
      measurements: {
        legacy_collision: legacy?.collision === 1,
        legacy_empty: legacy?.empty === 1,
      },
    });
    const storage = await createSqliteCacheStorage(database);
    const scope = "probe-account-a";
    const key = createCacheKey({
      domain: "navigation",
      representation: "storage-probe-v1",
      id: "directory",
    });
    const entry: CacheEntry = {
      scope,
      key,
      domain: "navigation",
      representation: "storage-probe-v1",
      schema: 1,
      payload: "{}",
      bytes: 2,
      validatedAt: 1,
      accessedAt: 1,
      retainUntil: 10_000,
    };
    const first = await storage.read(scope, key, 1);
    await storage.invalidate(scope, ["statistics"]);
    const afterStatistics = await storage.read(scope, key, 1);
    const stored = await storage.commit(
      entry,
      first.generation,
      CLIENT_CACHE_LIMITS,
      1,
    );
    await storage.invalidate("probe-account-b", ["navigation"]);
    const afterOtherAccount = await storage.read(scope, key, 1);
    await storage.invalidate(scope, ["navigation"]);
    const obsolete = await storage.commit(
      entry,
      first.generation,
      CLIENT_CACHE_LIMITS,
      1,
    );
    return {
      navigation_generation_stable:
        first.generation === afterStatistics.generation,
      navigation_commit_stored: stored.status === "stored",
      other_account_generation_stable:
        first.generation === afterOtherAccount.generation,
      other_account_entry_retained: afterOtherAccount.entry !== null,
      own_invalidation_obsolete: obsolete.status === "obsolete",
    };
  } finally {
    // The observer may time out earlier; only this owned connection is closed
    // once its actual native work settles, never a shared production connection.
    await lease.close();
  }
}

/** One Preview-only, synthetic contract probe per mounted root lifetime. */
export function bindMobileClientReadStorageProbe(
  cache: ClientReadCache,
  started: { current: boolean },
) {
  if (!PREVIEW_DIAGNOSTICS_ENABLED || started.current) return () => undefined;
  let disposed = false;
  let finished = false;
  let admittedScope: string | null = null;
  let handle: PreviewDiagnosticsHandle | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe = () => {};
  const record = (name: string, input: PreviewDiagnosticEventInput) => {
    if (finished || disposed) return;
    try {
      handle?.record(name, input);
    } catch {
      // Optional diagnostics cannot affect cache or query behavior.
    }
  };
  const finish = (outcome: string) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    unsubscribe();
    try {
      void handle?.end(outcome).catch(() => undefined);
    } catch {
      // Neither native nor upload errors are product copy or diagnostic data.
    }
  };
  const start = () => {
    if (disposed || started.current || !cache.getScope()) return;
    started.current = true;
    admittedScope = cache.getScope();
    try {
      handle = beginPreviewDiagnostics({
        module: "client_cache_storage",
        subjectType: "contract",
        subjectId: "storage-v4",
        observeApiRequests: false,
      });
    } catch {
      finish("failed");
      return;
    }
    if (!handle) {
      finish("unavailable");
      return;
    }
    timer = setTimeout(() => {
      record("storage.timeout", {
        measurements: { deadline_ms: PROBE_DEADLINE_MS },
      });
      finish("timeout");
    }, PROBE_DEADLINE_MS);
    void probe(record).then(
      (measurements) => {
        record("storage.contract", {
          measurements: {
            storage_version: CLIENT_CACHE_STORAGE_VERSION,
            ...measurements,
          },
        });
        finish(
          Object.values(measurements).every(Boolean) ? "passed" : "failed",
        );
      },
      () => {
        record("storage.failure", { dimensions: { error_kind: "UNKNOWN" } });
        finish("failed");
      },
    );
  };
  unsubscribe = cache.subscribe((change) => {
    if (change.kind !== "scope") return;
    if (admittedScope && change.scope !== admittedScope)
      finish("scope_changed");
    else start();
  });
  start();
  return () => {
    disposed = true;
    unsubscribe();
    finish("cancelled");
  };
}
