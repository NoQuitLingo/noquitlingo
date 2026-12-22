import {
  planCacheEviction,
  hasRevisionRetention,
  utf8ByteLength,
  type CacheEntry,
  type CacheMetadata,
  type CacheInvalidation,
  CLIENT_CACHE_LIMITS,
  CLIENT_CACHE_STORAGE_VERSION,
  cacheGenerationScope,
  cacheInvalidationScopes,
  isCachePageMetadataValid,
  isCachePageCurrent,
  planCachePageWrite,
  reserveCachePageRevision,
  type ClientCacheStorage,
} from "@noquitlingo/shared/client-cache";

const DATABASE_NAME = "lumoralingo-client-read-cache";
const DATABASE_VERSION = CLIENT_CACHE_STORAGE_VERSION;
const STORES = ["entries", "metadata", "scopes"];

function request<T>(value: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    value.onsuccess = () => resolve(value.result);
    value.onerror = () => reject(new Error("Client cache storage unavailable"));
  });
}

function openDatabase(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const opening = factory.open(name, DATABASE_VERSION);
    let expired = false;
    const timeout = setTimeout(() => {
      expired = true;
      reject(new Error("Client cache open timed out"));
    }, 2_000);
    opening.onupgradeneeded = () => {
      const db = opening.result;
      // Only this application-owned database is ever upgraded, never origin storage.
      for (const store of ["entries", "metadata"]) {
        if (db.objectStoreNames.contains(store)) db.deleteObjectStore(store);
        const created = db.createObjectStore(store, {
          keyPath: ["scope", "key"],
        });
        created.createIndex("scope", "scope");
      }
      if (!db.objectStoreNames.contains("scopes")) {
        db.createObjectStore("scopes", { keyPath: "scope" });
      } else {
        const cursor = opening.transaction!.objectStore("scopes").openCursor();
        cursor.onsuccess = () => {
          if (!cursor.result) return;
          const row = cursor.result.value as {
            scope: string;
            generation: number;
          };
          cursor.result.update({ ...row, generation: row.generation + 1 });
          cursor.result.continue();
        };
      }
    };
    opening.onsuccess = () => {
      clearTimeout(timeout);
      if (expired) {
        opening.result.close();
        return;
      }
      opening.result.onversionchange = () => opening.result.close();
      resolve(opening.result);
    };
    opening.onerror = () => {
      clearTimeout(timeout);
      reject(new Error("Client cache storage unavailable"));
    };
  });
}

function metadata(entry: CacheEntry): CacheMetadata {
  return {
    scope: entry.scope,
    key: entry.key,
    domain: entry.domain,
    bytes: entry.bytes,
    accessedAt: entry.accessedAt,
    retainUntil: entry.retainUntil,
    ...(entry.retention ? { retention: entry.retention } : {}),
    pageFamily: entry.pageFamily,
    pageIndex: entry.pageIndex,
    pageRevision: entry.pageRevision,
  };
}

export async function createIndexedDbClientCache(
  options: { factory?: IDBFactory; databaseName?: string } = {},
): Promise<ClientCacheStorage & { close(): void }> {
  const name = options.databaseName ?? DATABASE_NAME;
  const db = await openDatabase(options.factory ?? indexedDB, name);
  const listeners = new Set<(change: CacheInvalidation) => void>();
  const channel =
    typeof BroadcastChannel === "undefined"
      ? null
      : new BroadcastChannel(`${name}:invalidation-v1`);
  if (channel)
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const data = event.data as CacheInvalidation | null;
      if (!data || typeof data.scope !== "string" || data.scope.length > 4096)
        return;
      if (
        (data.reason !== undefined &&
          ![
            "unauthorized",
            "forbidden",
            "not-found",
            "revision-changed",
          ].includes(data.reason)) ||
        (data.mode !== undefined &&
          !["refresh", "repair"].includes(data.mode)) ||
        (data.domains !== undefined &&
          (!Array.isArray(data.domains) ||
            data.domains.length >
              Object.keys(CLIENT_CACHE_LIMITS.domains).length ||
            data.domains.some(
              (domain) => !Object.hasOwn(CLIENT_CACHE_LIMITS.domains, domain),
            )))
      )
        return;
      const change: CacheInvalidation = {
        scope: data.scope,
        ...(data.domains ? { domains: data.domains } : {}),
        ...(data.reason ? { reason: data.reason } : {}),
        ...(data.mode ? { mode: data.mode } : {}),
      };
      for (const listener of listeners) listener(change);
    };

  async function transaction<T>(
    work: (tx: IDBTransaction) => Promise<T>,
  ): Promise<T> {
    const tx = db.transaction(STORES, "readwrite");
    const completed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () =>
        reject(new Error("Client cache transaction failed"));
    });
    // Attach a rejection handler before awaiting individual requests.
    const completion = completed.then(
      () => true,
      () => false,
    );
    try {
      const result = await work(tx);
      if (!(await completion))
        throw new Error("Client cache transaction failed");
      return result;
    } catch {
      try {
        tx.abort();
      } catch {
        /* already completed or aborted */
      }
      await completion;
      throw new Error("Client cache transaction failed");
    }
  }
  async function generation(
    tx: IDBTransaction,
    scope: string,
  ): Promise<number> {
    const row = (await request(tx.objectStore("scopes").get(scope))) as
      { generation: number } | undefined;
    if (!row)
      tx.objectStore("scopes").put({ scope, generation: 0, pageRevision: 0 });
    return row?.generation ?? 0;
  }
  function remove(
    tx: IDBTransaction,
    row: Pick<CacheEntry, "scope" | "key">,
  ): void {
    tx.objectStore("entries").delete([row.scope, row.key]);
    tx.objectStore("metadata").delete([row.scope, row.key]);
  }

  return {
    read: (scope, key, now, options) =>
      transaction(async (tx) => {
        let pageRevision: number | undefined;
        if (options?.reservePageRevision) {
          await generation(tx, scope);
          const state = (await request(
            tx.objectStore("scopes").get(scope),
          )) as {
            generation: number;
            pageRevision?: number;
          };
          pageRevision = reserveCachePageRevision(state.pageRevision ?? 0);
          tx.objectStore("scopes").put({ ...state, scope, pageRevision });
        }
        const version = await generation(tx, cacheGenerationScope(scope, key));
        let entry = (await request(
          tx.objectStore("entries").get([scope, key]),
        )) as CacheEntry | undefined;
        if (
          entry &&
          entry.needsRevalidation !== undefined &&
          typeof entry.needsRevalidation !== "boolean"
        ) {
          remove(tx, entry);
          entry = undefined;
        }
        if (entry?.pageFamily && entry.pageIndex !== 0) {
          const head = (await request(
            tx.objectStore("entries").get([scope, entry.pageFamily]),
          )) as CacheEntry | undefined;
          if (!isCachePageCurrent(entry, head, now)) entry = undefined;
        }
        if (entry) {
          entry.accessedAt = now;
          tx.objectStore("entries").put(entry);
          tx.objectStore("metadata").put(metadata(entry));
        }
        return {
          generation: version,
          entry: entry ?? null,
          ...(pageRevision !== undefined ? { pageRevision } : {}),
        };
      }),
    commit: (entry, expectedGeneration, limits, now) =>
      transaction(async (tx) => {
        if (
          (await generation(
            tx,
            cacheGenerationScope(entry.scope, entry.key),
          )) !== expectedGeneration
        )
          return { status: "obsolete", evicted: 0 };
        const policy = limits.domains[entry.domain];
        const bytes = utf8ByteLength(entry.payload);
        if (
          !policy ||
          !isCachePageMetadataValid(entry) ||
          (entry.retention !== undefined && !hasRevisionRetention(entry)) ||
          (entry.needsRevalidation !== undefined &&
            typeof entry.needsRevalidation !== "boolean") ||
          bytes !== entry.bytes ||
          bytes > policy.maxEntryBytes ||
          bytes > limits.maxBytes
        ) {
          remove(tx, entry);
          return { status: "rejected", evicted: 0 };
        }
        const scopeState = (await request(
          tx.objectStore("scopes").get(entry.scope),
        )) as { pageRevision?: number; generation?: number } | undefined;
        const head = entry.pageFamily
          ? ((await request(
              tx.objectStore("entries").get([entry.scope, entry.pageFamily]),
            )) as CacheEntry | undefined)
          : undefined;
        const previous =
          entry.pageFamily && entry.pageIndex !== 0
            ? ((await request(
                tx.objectStore("entries").get([entry.scope, entry.key]),
              )) as CacheEntry | undefined)
            : undefined;
        const page = planCachePageWrite(
          entry,
          head,
          scopeState?.pageRevision ?? 0,
          now,
          previous,
        );
        if (!page) return { status: "obsolete", evicted: 0 };
        entry = page.entry;
        let removedPages = 0;
        if (page.replaceTail || page.discardFamily) {
          const familyRows = (await request(
            tx.objectStore("metadata").index("scope").getAll(entry.scope),
          )) as CacheMetadata[];
          for (const row of familyRows) {
            if (
              row.pageFamily === entry.pageFamily &&
              (page.discardFamily || row.key !== entry.key)
            ) {
              remove(tx, row);
              removedPages++;
            }
          }
        }
        if (page.discardFamily)
          return { status: "rejected", evicted: removedPages };
        tx.objectStore("scopes").put({
          scope: entry.scope,
          generation: scopeState?.generation ?? 0,
          pageRevision: page.counter,
        });
        tx.objectStore("entries").put(entry);
        tx.objectStore("metadata").put(metadata(entry));
        // The small metadata index is bounded; never load every chapter payload to evict.
        const rows = (await request(
          tx.objectStore("metadata").getAll(),
        )) as CacheMetadata[];
        const evictions = planCacheEviction(rows, limits, now);
        let retained = true;
        for (const row of evictions) {
          remove(tx, row);
          if (row.scope === entry.scope && row.key === entry.key)
            retained = false;
        }
        return {
          status: retained ? "stored" : "rejected",
          evicted: evictions.length + removedPages,
          ...(retained && entry.pageRevision != null
            ? { pageRevision: entry.pageRevision }
            : {}),
        };
      }),
    async invalidate(scope, domains, reason, mode) {
      await transaction(async (tx) => {
        for (const target of cacheInvalidationScopes(scope, domains)) {
          const version = await generation(tx, target);
          const scopeState = (await request(
            tx.objectStore("scopes").get(target),
          )) as { pageRevision?: number } | undefined;
          tx.objectStore("scopes").put({
            scope: target,
            generation: version + 1,
            pageRevision: scopeState?.pageRevision ?? 0,
          });
        }
        const rows = (await request(
          tx.objectStore("metadata").index("scope").getAll(scope),
        )) as CacheMetadata[];
        for (const row of rows) {
          if (domains && !domains.includes(row.domain)) continue;
          const entry =
            !reason && domains && mode === "refresh"
              ? ((await request(
                  tx.objectStore("entries").get([scope, row.key]),
                )) as CacheEntry | undefined)
              : undefined;
          if (
            entry &&
            entry.scope === scope &&
            entry.key === row.key &&
            entry.domain === row.domain &&
            hasRevisionRetention(entry)
          ) {
            tx.objectStore("entries").put({
              ...entry,
              needsRevalidation: true,
            });
            tx.objectStore("metadata").put(metadata(entry));
          } else remove(tx, row);
        }
      });
      channel?.postMessage({
        scope,
        domains,
        reason,
        ...(mode ? { mode } : {}),
      });
    },
    usage: (scope, domains) =>
      transaction(async (tx) => {
        const index = tx.objectStore("metadata");
        const rows = (await request(
          scope === undefined
            ? index.getAll()
            : index.index("scope").getAll(scope),
        )) as CacheMetadata[];
        const selected = domains
          ? rows.filter((row) => domains.includes(row.domain))
          : rows;
        return {
          entries: selected.length,
          bytes: selected.reduce((total, row) => total + row.bytes, 0),
        };
      }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      channel?.close();
      listeners.clear();
      db.close();
    },
  };
}
