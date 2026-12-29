import type { CacheSqlConnection, CacheSqlDatabase } from "../sqliteStorage";
import {
  MEDIA_CACHE_LIMITS,
  type MediaEntry,
  type MediaIndex,
  type MediaCacheLimits,
} from "./types";
import { isMediaEntry } from "./validation";
import { hasRevisionRetention, restoreRetention } from "../localRetention";

// "LLMI": a separate rebuildable index, never the Python business/profile DB.
export const MEDIA_INDEX_APPLICATION_ID = 0x4c4c4d49;
const columns =
  "scope, key, fileId, mime, bytes, validatedAt, accessedAt, retainUntil, etag, lastModified, retention";
async function generation(tx: CacheSqlConnection, scope: string, key: string) {
  await tx.run(
    "INSERT OR IGNORE INTO media_scopes (scope, generation) VALUES (?, 0)",
    [scope],
  );
  return (
    (
      await tx.all<{ generation: number }>(
        "SELECT MAX(generation, COALESCE((SELECT generation FROM media_resource_generations WHERE scope = ? AND key = ?), 0)) AS generation FROM media_scopes WHERE scope = ?",
        [scope, key, scope],
      )
    )[0]?.generation ?? 0
  );
}

export async function createSqliteMediaIndex(
  db: CacheSqlDatabase,
  limits: MediaCacheLimits = MEDIA_CACHE_LIMITS,
): Promise<MediaIndex> {
  const [schema] = await db.all<{
    applicationId: number;
    version: number;
    complete: number;
  }>(`SELECT application_id AS applicationId, user_version AS version,
        (SELECT COUNT(*) = 5 FROM sqlite_schema
         WHERE (type = 'table' AND name IN (
           'media_scopes', 'media_resource_generations', 'media_entries'
         )) OR (type = 'index' AND name IN (
           'media_resource_generations_sequence', 'media_entries_lru'
         ))) AS complete
      FROM pragma_application_id(), pragma_user_version()`);
  // A complete current index does not need a write transaction just to reopen.
  if (
    schema?.applicationId !== MEDIA_INDEX_APPLICATION_ID ||
    schema.version !== 3 ||
    schema.complete !== 1
  )
    await initializeIndex(db);
  return openIndex(db, limits);
}

async function initializeIndex(db: CacheSqlDatabase) {
  await db.transaction(async (tx) => {
    const [application] = await tx.all<{ application_id: number }>(
      "PRAGMA application_id",
    );
    const tables = await tx.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    );
    if (
      application.application_id !== MEDIA_INDEX_APPLICATION_ID &&
      (application.application_id !== 0 || tables.length)
    )
      throw new Error("Not a media cache index");
    await tx.run(`PRAGMA application_id = ${MEDIA_INDEX_APPLICATION_ID}`);
    await tx.run(
      "CREATE TABLE IF NOT EXISTS media_scopes (scope TEXT PRIMARY KEY, generation INTEGER NOT NULL)",
    );
    const [version] = await tx.all<{ user_version: number }>(
      "PRAGMA user_version",
    );
    await tx.run(
      "CREATE TABLE IF NOT EXISTS media_resource_generations (scope TEXT NOT NULL, key TEXT NOT NULL, generation INTEGER NOT NULL, PRIMARY KEY(scope, key))",
    );
    await tx.run(
      "CREATE INDEX IF NOT EXISTS media_resource_generations_sequence ON media_resource_generations(scope, generation)",
    );
    if (version.user_version !== 3) {
      await tx.run(
        "UPDATE media_scopes SET generation = MAX(generation, COALESCE((SELECT MAX(generation) FROM media_resource_generations WHERE scope = media_scopes.scope), 0)) + 1",
      );
      await tx.run("DELETE FROM media_resource_generations");
      await tx.run("DROP TABLE IF EXISTS media_entries");
    }
    await tx.run(`CREATE TABLE IF NOT EXISTS media_entries (
      scope TEXT NOT NULL, key TEXT NOT NULL, fileId TEXT NOT NULL UNIQUE,
      mime TEXT NOT NULL, bytes INTEGER NOT NULL, validatedAt INTEGER NOT NULL,
      accessedAt INTEGER NOT NULL, retainUntil INTEGER NOT NULL, etag TEXT,
      lastModified TEXT, retention TEXT, PRIMARY KEY(scope, key))`);
    await tx.run(
      "CREATE INDEX IF NOT EXISTS media_entries_lru ON media_entries(accessedAt)",
    );
    await tx.run("PRAGMA user_version = 3");
  });
}

function openIndex(db: CacheSqlDatabase, limits: MediaCacheLimits): MediaIndex {
  return {
    read: async (scope, key, now) => {
      // One atomic statement returns the row and its fence while touching LRU.
      // The driver's owner queue keeps it outside other callers' transactions;
      // SQLite supplies the implicit transaction, without BEGIN/COMMIT trips.
      // Do not sanitize a corrupt access timestamp before validating the row.
      if (Number.isSafeInteger(now) && now >= 0) {
        const hit = (
          await db.all<MediaEntry & { cacheGeneration: number }>(
            `UPDATE media_entries SET accessedAt = ?
             WHERE scope = ? AND key = ?
               AND typeof(accessedAt) = 'integer'
               AND accessedAt BETWEEN 0 AND 9007199254740991
               AND validatedAt <= ?
               AND (retention IS NOT NULL OR retainUntil > ?)
               AND EXISTS (SELECT 1 FROM media_scopes WHERE scope = media_entries.scope)
             RETURNING ${columns},
               MAX((SELECT generation FROM media_scopes WHERE scope = ?),
                   COALESCE((SELECT generation FROM media_resource_generations WHERE scope = ? AND key = ?), 0)) AS cacheGeneration`,
            [now, scope, key, now, now, scope, scope, key],
          )
        )[0];
        if (hit) {
          const { cacheGeneration, ...row } = hit;
          const value = restoreRetention(row);
          if (
            value &&
            isMediaEntry(value, limits) &&
            value.validatedAt <= now &&
            (hasRevisionRetention(value) || value.retainUntil > now)
          )
            return { generation: cacheGeneration, entry: value };
        } else {
          // An existing scope with no entry needs no repair. Read absence and
          // its current fence together, without a BEGIN/COMMIT roundtrip. A
          // concurrent insertion or missing scope still takes the repair path.
          const empty = (
            await db.all<{ cacheGeneration: number }>(
              `SELECT MAX(generation, COALESCE((SELECT generation
                 FROM media_resource_generations WHERE scope = ? AND key = ?), 0)) AS cacheGeneration
               FROM media_scopes WHERE scope = ?
                 AND NOT EXISTS (SELECT 1 FROM media_entries WHERE scope = ? AND key = ?)`,
              [scope, key, scope, scope, key],
            )
          )[0];
          if (empty) return { generation: empty.cacheGeneration, entry: null };
        }
      }
      // An invalid candidate or missing scope needs a fresh transactional read
      // and repair; never reuse a fence obtained before that transaction began.
      return db.transaction(async (tx) => {
        const row = (
          await tx.all<MediaEntry>(
            `SELECT ${columns} FROM media_entries WHERE scope = ? AND key = ?`,
            [scope, key],
          )
        )[0];
        const value = row ? restoreRetention(row) : undefined;
        const entry =
          value &&
          isMediaEntry(value, limits) &&
          value.validatedAt <= now &&
          (hasRevisionRetention(value) || value.retainUntil > now)
            ? value
            : null;
        if (entry)
          await tx.run(
            "UPDATE media_entries SET accessedAt = ? WHERE scope = ? AND key = ?",
            [now, scope, key],
          );
        else if (value)
          await tx.run(
            "DELETE FROM media_entries WHERE scope = ? AND key = ?",
            [scope, key],
          );
        return {
          generation: await generation(tx, scope, key),
          entry: entry ? { ...entry, accessedAt: now } : null,
        };
      });
    },
    commit: (entry, expected, now) =>
      db.transaction(async (tx) => {
        if (expected !== (await generation(tx, entry.scope, entry.key)))
          return "obsolete";
        if (
          !isMediaEntry(entry, limits) ||
          entry.validatedAt > now ||
          (!hasRevisionRetention(entry) && entry.retainUntil <= now)
        )
          return "rejected";
        await tx.run(
          "DELETE FROM media_entries WHERE retention IS NULL AND retainUntil <= ?",
          [now],
        );
        await tx.run(
          `INSERT INTO media_entries (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope, key) DO UPDATE SET fileId=excluded.fileId, mime=excluded.mime,
        bytes=excluded.bytes, validatedAt=excluded.validatedAt, accessedAt=excluded.accessedAt,
        retainUntil=excluded.retainUntil, etag=excluded.etag, lastModified=excluded.lastModified,
        retention=excluded.retention`,
          [
            entry.scope,
            entry.key,
            entry.fileId,
            entry.mime,
            entry.bytes,
            entry.validatedAt,
            entry.accessedAt,
            entry.retainUntil,
            entry.etag ?? null,
            entry.lastModified ?? null,
            entry.retention ? JSON.stringify(entry.retention) : null,
          ],
        );
        const { maxEntries, maxBytes } = limits;
        if (maxEntries === null && maxBytes === null) return "stored";
        const rows = await tx.all<{
          scope: string;
          key: string;
          bytes: number;
        }>(
          "SELECT scope, key, bytes FROM media_entries ORDER BY accessedAt DESC, scope, key",
        );
        let bytes = 0;
        for (let i = 0; i < rows.length; i++) {
          bytes += rows[i].bytes;
          if (
            (maxEntries !== null && i >= maxEntries) ||
            (maxBytes !== null && bytes > maxBytes)
          )
            await tx.run(
              "DELETE FROM media_entries WHERE scope = ? AND key = ?",
              [rows[i].scope, rows[i].key],
            );
        }
        return (
          await tx.all(
            "SELECT key FROM media_entries WHERE scope = ? AND key = ?",
            [entry.scope, entry.key],
          )
        ).length
          ? "stored"
          : "rejected";
      }),
    invalidate: (scope, key) =>
      db.transaction(async (tx) => {
        // One monotonic sequence supplies both fences. A key clear must not
        // obsolete healthy downloads, and an account clear must supersede every key.
        await tx.run(
          "INSERT OR IGNORE INTO media_scopes(scope, generation) VALUES (?, 0)",
          [scope],
        );
        const [{ next }] = await tx.all<{ next: number }>(
          "SELECT MAX(generation, COALESCE((SELECT MAX(generation) FROM media_resource_generations WHERE scope = ?), 0)) + 1 AS next FROM media_scopes WHERE scope = ?",
          [scope, scope],
        );
        if (key === undefined) {
          await tx.run(
            "UPDATE media_scopes SET generation = ? WHERE scope = ?",
            [next, scope],
          );
          await tx.run(
            "DELETE FROM media_resource_generations WHERE scope = ?",
            [scope],
          );
        } else {
          await tx.run(
            "INSERT INTO media_resource_generations(scope, key, generation) VALUES (?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET generation = excluded.generation",
            [scope, key, next],
          );
        }
        await tx.run(
          `DELETE FROM media_entries WHERE scope = ?${key === undefined ? "" : " AND key = ?"}`,
          key === undefined ? [scope] : [scope, key],
        );
      }),
    references: (now) =>
      db.transaction(async (tx) => {
        await tx.run(
          "DELETE FROM media_entries WHERE retention IS NULL AND retainUntil <= ?",
          [now],
        );
        return (
          await tx.all<{ fileId: string }>("SELECT fileId FROM media_entries")
        ).map((entry) => entry.fileId);
      }),
    usage: (scope) =>
      db.transaction(
        async (tx) =>
          (
            await tx.all<{ entries: number; bytes: number }>(
              `SELECT COUNT(*) AS entries, COALESCE(SUM(bytes), 0) AS bytes FROM media_entries${scope === undefined ? "" : " WHERE scope = ?"}`,
              scope === undefined ? [] : [scope],
            )
          )[0],
      ),
  };
}
