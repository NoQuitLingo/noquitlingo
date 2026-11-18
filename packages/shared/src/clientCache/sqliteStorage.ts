import { planCacheEviction } from "./eviction";
import { restoreRetention, hasRevisionRetention } from "./localRetention";
import { utf8ByteLength } from "./identity";
import { CLIENT_CACHE_STORAGE_VERSION } from "./policies";
import { cacheGenerationScope, cacheInvalidationScopes } from "./generations";
import {
  isCachePageMetadataValid,
  isCachePageCurrent,
  planCachePageWrite,
  reserveCachePageRevision,
} from "./pagination";
import type { CacheEntry, CacheMetadata, ClientCacheStorage } from "./types";

export type CacheSqlValue = string | number | null;

export interface CacheSqlConnection {
  run(sql: string, values?: readonly CacheSqlValue[]): Promise<void>;
  all<T>(sql: string, values?: readonly CacheSqlValue[]): Promise<T[]>;
}

/** Standalone statements share the transaction owner's queue, never an
 * unrelated caller's uncommitted transaction. */
export interface CacheSqlDatabase extends CacheSqlConnection {
  /** Exclusive, serialized, short write transaction; rollback on any failure. */
  transaction<T>(
    work: (connection: CacheSqlConnection) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>;
}

type EntryIdentity = Pick<CacheEntry, "scope" | "key">;
// Two bindings per composite identity, below SQLite's older 999-variable cap.
const MAINTENANCE_BATCH_SIZE = 400;

async function mutateEntries(
  connection: CacheSqlConnection,
  entries: readonly EntryIdentity[],
  statement:
    | "DELETE FROM cache_entries"
    | "UPDATE cache_entries SET needsRevalidation = 1",
): Promise<void> {
  for (
    let offset = 0;
    offset < entries.length;
    offset += MAINTENANCE_BATCH_SIZE
  ) {
    const batch = entries.slice(offset, offset + MAINTENANCE_BATCH_SIZE);
    // Match pairs, not independent IN lists that could touch another account.
    await connection.run(
      `${statement} WHERE (scope, key) IN (VALUES ${batch.map(() => "(?, ?)").join(",")})`,
      batch.flatMap(({ scope, key }) => [scope, key]),
    );
  }
}

type CacheSqlEntry = Omit<CacheEntry, "needsRevalidation"> & {
  needsRevalidation: number;
};

function restoreEntry(row: CacheSqlEntry | undefined): CacheEntry | undefined {
  if (!row || (row.needsRevalidation !== 0 && row.needsRevalidation !== 1))
    return undefined;
  const { needsRevalidation, ...entry } = restoreRetention(row);
  return {
    ...entry,
    ...(needsRevalidation === 1 ? { needsRevalidation: true } : {}),
  };
}

// "LLCH": do not rebuild a database belonging to the business/profile stores.
export const CLIENT_CACHE_SQLITE_APPLICATION_ID = 0x4c4c4348;

async function generation(
  connection: CacheSqlConnection,
  scope: string,
): Promise<number> {
  // Read tombstones also exist before the first successful payload write, so a
  // schema rebuild can fence a cold in-flight reader from an older runtime.
  await connection.run(
    "INSERT OR IGNORE INTO cache_scopes (scope, generation) VALUES (?, 0)",
    [scope],
  );
  const rows = await connection.all<{ generation: number }>(
    "SELECT generation FROM cache_scopes WHERE scope = ?",
    [scope],
  );
  return rows[0]?.generation ?? 0;
}

/** Shared SQL/schema policy; Node SQLite and Expo supply only the driver seam. */
export async function createSqliteCacheStorage(
  database: CacheSqlDatabase,
): Promise<ClientCacheStorage> {
  await database.transaction(async (connection) => {
    const [application] = await connection.all<{ application_id: number }>(
      "PRAGMA application_id",
    );
    const tables = await connection.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    );
    if (
      application.application_id !== CLIENT_CACHE_SQLITE_APPLICATION_ID &&
      (application.application_id !== 0 || tables.length > 0)
    ) {
      throw new Error("Not a client cache database");
    }
    await connection.run(
      `PRAGMA application_id = ${CLIENT_CACHE_SQLITE_APPLICATION_ID}`,
    );
    const [version] = await connection.all<{ user_version: number }>(
      "PRAGMA user_version",
    );
    await connection.run(
      "CREATE TABLE IF NOT EXISTS cache_scopes (scope TEXT PRIMARY KEY, generation INTEGER NOT NULL, pageRevision INTEGER NOT NULL DEFAULT 0)",
    );
    const scopeColumns = await connection.all<{ name: string }>(
      "PRAGMA table_info(cache_scopes)",
    );
    if (!scopeColumns.some((column) => column.name === "pageRevision"))
      await connection.run(
        "ALTER TABLE cache_scopes ADD COLUMN pageRevision INTEGER NOT NULL DEFAULT 0",
      );
    if (version.user_version !== CLIENT_CACHE_STORAGE_VERSION) {
      // Keep tombstones and invalidate every old writer when rebuilding read data.
      await connection.run(
        "UPDATE cache_scopes SET generation = generation + 1",
      );
      await connection.run("DROP TABLE IF EXISTS cache_entries");
    }
    await connection.run(`CREATE TABLE IF NOT EXISTS cache_entries (
      scope TEXT NOT NULL,
      key TEXT NOT NULL,
      domain TEXT NOT NULL,
      representation TEXT NOT NULL,
      schema INTEGER NOT NULL,
      payload TEXT NOT NULL,
      bytes INTEGER NOT NULL CHECK (bytes >= 0),
      validatedAt INTEGER NOT NULL,
      accessedAt INTEGER NOT NULL,
      retainUntil INTEGER NOT NULL,
      etag TEXT,
      lastModified TEXT,
      retention TEXT,
      needsRevalidation INTEGER NOT NULL DEFAULT 0,
      pageFamily TEXT,
      pageIndex INTEGER,
      pageRevision INTEGER,
      PRIMARY KEY (scope, key)
    )`);
    const columns = await connection.all<{ name: string }>(
      "PRAGMA table_info(cache_entries)",
    );
    if (!columns.some((column) => column.name === "retention"))
      await connection.run(
        "ALTER TABLE cache_entries ADD COLUMN retention TEXT",
      );
    if (!columns.some((column) => column.name === "needsRevalidation"))
      await connection.run(
        "ALTER TABLE cache_entries ADD COLUMN needsRevalidation INTEGER NOT NULL DEFAULT 0",
      );
    await connection.run(
      "CREATE INDEX IF NOT EXISTS cache_entries_lru ON cache_entries (accessedAt)",
    );
    await connection.run(
      "CREATE INDEX IF NOT EXISTS cache_entries_page_family ON cache_entries (scope, pageFamily)",
    );
    await connection.run(
      `PRAGMA user_version = ${CLIENT_CACHE_STORAGE_VERSION}`,
    );
  });

  return {
    read: (scope, key, now, options, signal) =>
      database.transaction(async (connection) => {
        let pageRevision: number | undefined;
        if (options?.reservePageRevision) {
          await generation(connection, scope);
          const [state] = await connection.all<{ pageRevision: number }>(
            "SELECT pageRevision FROM cache_scopes WHERE scope = ?",
            [scope],
          );
          pageRevision = reserveCachePageRevision(state.pageRevision);
          await connection.run(
            "UPDATE cache_scopes SET pageRevision = ? WHERE scope = ?",
            [pageRevision, scope],
          );
        }
        const version = await generation(
          connection,
          cacheGenerationScope(scope, key),
        );
        const rows = await connection.all<CacheSqlEntry>(
          "SELECT * FROM cache_entries WHERE scope = ? AND key = ?",
          [scope, key],
        );
        let entry = restoreEntry(rows[0]);
        if (entry?.pageFamily && entry.pageIndex !== 0) {
          const [head] = await connection.all<CacheSqlEntry>(
            "SELECT * FROM cache_entries WHERE scope = ? AND key = ?",
            [scope, entry.pageFamily],
          );
          if (!isCachePageCurrent(entry, restoreEntry(head), now))
            entry = undefined;
        }
        if (entry) {
          await connection.run(
            "UPDATE cache_entries SET accessedAt = ? WHERE scope = ? AND key = ?",
            [now, scope, key],
          );
          entry.accessedAt = now;
        }
        return {
          generation: version,
          entry: entry ? { ...entry } : null,
          ...(pageRevision !== undefined ? { pageRevision } : {}),
        };
      }, signal),
    commit: (entry, expectedGeneration, limits, now, signal) =>
      database.transaction(async (connection) => {
        if (
          (await generation(
            connection,
            cacheGenerationScope(entry.scope, entry.key),
          )) !== expectedGeneration
        ) {
          return { status: "obsolete", evicted: 0 };
        }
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
          await connection.run(
            "DELETE FROM cache_entries WHERE scope = ? AND key = ?",
            [entry.scope, entry.key],
          );
          return { status: "rejected", evicted: 0 };
        }
        await connection.run(
          "INSERT OR IGNORE INTO cache_scopes (scope, generation) VALUES (?, 0)",
          [entry.scope],
        );
        const [scopeState] = await connection.all<{ pageRevision: number }>(
          "SELECT pageRevision FROM cache_scopes WHERE scope = ?",
          [entry.scope],
        );
        const [head] = entry.pageFamily
          ? await connection.all<CacheSqlEntry>(
              "SELECT * FROM cache_entries WHERE scope = ? AND key = ?",
              [entry.scope, entry.pageFamily],
            )
          : [];
        const [previous] =
          entry.pageFamily && entry.pageIndex !== 0
            ? await connection.all<CacheSqlEntry>(
                "SELECT * FROM cache_entries WHERE scope = ? AND key = ?",
                [entry.scope, entry.key],
              )
            : [];
        const page = planCachePageWrite(
          entry,
          restoreEntry(head),
          scopeState.pageRevision,
          now,
          restoreEntry(previous),
        );
        if (!page) return { status: "obsolete", evicted: 0 };
        entry = page.entry;
        if (page.discardFamily) {
          const [count] = await connection.all<{ count: number }>(
            "SELECT COUNT(*) AS count FROM cache_entries WHERE scope = ? AND pageFamily = ?",
            [entry.scope, entry.pageFamily!],
          );
          await connection.run(
            "DELETE FROM cache_entries WHERE scope = ? AND pageFamily = ?",
            [entry.scope, entry.pageFamily!],
          );
          return { status: "rejected", evicted: count.count };
        }
        let removedPages = 0;
        if (page.replaceTail) {
          const [count] = await connection.all<{ count: number }>(
            "SELECT COUNT(*) AS count FROM cache_entries WHERE scope = ? AND pageFamily = ? AND key != ?",
            [entry.scope, entry.pageFamily!, entry.key],
          );
          removedPages = count.count;
          await connection.run(
            "DELETE FROM cache_entries WHERE scope = ? AND pageFamily = ? AND key != ?",
            [entry.scope, entry.pageFamily!, entry.key],
          );
          await connection.run(
            "UPDATE cache_scopes SET pageRevision = ? WHERE scope = ?",
            [page.counter, entry.scope],
          );
        }
        await connection.run(
          `INSERT INTO cache_entries (
        scope, key, domain, representation, schema, payload, bytes,
        validatedAt, accessedAt, retainUntil, etag, lastModified, pageFamily, pageIndex, pageRevision, retention, needsRevalidation
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(scope, key) DO UPDATE SET
        domain = excluded.domain, representation = excluded.representation,
        schema = excluded.schema, payload = excluded.payload, bytes = excluded.bytes,
        validatedAt = excluded.validatedAt, accessedAt = excluded.accessedAt,
        retainUntil = excluded.retainUntil, etag = excluded.etag,
        pageFamily = excluded.pageFamily, pageIndex = excluded.pageIndex, pageRevision = excluded.pageRevision,
        lastModified = excluded.lastModified, retention = excluded.retention,
        needsRevalidation = excluded.needsRevalidation`,
          [
            entry.scope,
            entry.key,
            entry.domain,
            entry.representation,
            entry.schema,
            entry.payload,
            bytes,
            entry.validatedAt,
            entry.accessedAt,
            entry.retainUntil,
            entry.etag ?? null,
            entry.lastModified ?? null,
            entry.pageFamily ?? null,
            entry.pageIndex ?? null,
            entry.pageRevision ?? null,
            entry.retention ? JSON.stringify(entry.retention) : null,
            entry.needsRevalidation === true ? 1 : 0,
          ],
        );
        const metadata = await connection.all<CacheMetadata>(
          "SELECT scope, key, domain, bytes, accessedAt, retainUntil, retention FROM cache_entries",
        );
        const evictions = planCacheEviction(
          metadata.map(restoreRetention),
          limits,
          now,
        );
        await mutateEntries(connection, evictions, "DELETE FROM cache_entries");
        const retained = !evictions.some(
          (row) => row.scope === entry.scope && row.key === entry.key,
        );
        return {
          status: retained ? "stored" : "rejected",
          evicted: evictions.length + removedPages,
          ...(retained && entry.pageRevision != null
            ? { pageRevision: entry.pageRevision }
            : {}),
        };
      }, signal),
    invalidate: (scope, domains, reason, mode) =>
      database.transaction(async (connection) => {
        for (const target of cacheInvalidationScopes(scope, domains))
          await connection.run(
            `INSERT INTO cache_scopes (scope, generation) VALUES (?, 1)
        ON CONFLICT(scope) DO UPDATE SET generation = generation + 1`,
            [target],
          );
        if (!domains) {
          await connection.run("DELETE FROM cache_entries WHERE scope = ?", [
            scope,
          ]);
        } else {
          for (const domain of domains) {
            if (!reason && mode === "refresh") {
              // Validate only bounded retention metadata, never chapter payloads.
              const rows = await connection.all<{
                key: string;
                retention?: unknown;
                etag?: string;
              }>(
                "SELECT key, retention, etag FROM cache_entries WHERE scope = ? AND domain = ?",
                [scope, domain],
              );
              const retained: EntryIdentity[] = [];
              const removed: EntryIdentity[] = [];
              for (const row of rows) {
                const target = hasRevisionRetention(restoreRetention(row))
                  ? retained
                  : removed;
                target.push({ scope, key: row.key });
              }
              await mutateEntries(
                connection,
                removed,
                "DELETE FROM cache_entries",
              );
              await mutateEntries(
                connection,
                retained,
                "UPDATE cache_entries SET needsRevalidation = 1",
              );
            } else {
              await connection.run(
                "DELETE FROM cache_entries WHERE scope = ? AND domain = ?",
                [scope, domain],
              );
            }
          }
        }
      }),
    usage: (scope, domains) =>
      database.transaction(async (connection) => {
        const filters = [
          ...(scope === undefined ? [] : ["scope = ?"]),
          ...(domains === undefined
            ? []
            : [`domain IN (${domains.map(() => "?").join(",") || "NULL"})`]),
        ];
        const [usage] = await connection.all<{
          entries: number;
          bytes: number;
        }>(
          `SELECT COUNT(*) AS entries, COALESCE(SUM(bytes), 0) AS bytes FROM cache_entries${filters.length ? ` WHERE ${filters.join(" AND ")}` : ""}`,
          [...(scope === undefined ? [] : [scope]), ...(domains ?? [])],
        );
        return { entries: usage.entries, bytes: usage.bytes };
      }),
  };
}
