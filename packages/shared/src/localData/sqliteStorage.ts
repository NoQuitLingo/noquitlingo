import type {
  CacheSqlDatabase,
  CacheSqlConnection,
  CacheSqlValue,
} from "../clientCache/sqliteStorage";
import {
  LOCAL_DATA_LIMITS,
  LocalDataError,
  type LocalChange,
  type LocalCheckpoint,
  type LocalCollection,
  type LocalPage,
  type LocalQuery,
  type LocalDataStorage,
  type LocalOperation,
  type LocalRecord,
} from "./contracts";
import {
  localBatch,
  localCheckpointIdPageQuery,
  localCheckpointIds,
  localInteger,
  localQuery,
  localScope,
  localString,
} from "./validation";

import { localActivityRevision, localBatchChanges } from "./changes";
import { LanguageUpgrade } from "./languageUpgrade";

const APPLICATION_ID = 0x4c4c4441; // LLDA: never shares the disposable LLCH schema.
const VERSION = 4;
// Eleven bindings per record; stay below older SQLite's 999-variable limit.
const UPSERT_ROWS = 80;
function idsByCollection(
  rows: readonly Pick<LocalRecord, "collection" | "id">[],
) {
  const groups = new Map<LocalCollection, Set<string>>();
  for (const row of rows) {
    let ids = groups.get(row.collection);
    if (!ids) groups.set(row.collection, (ids = new Set()));
    ids.add(row.id);
  }
  return groups;
}
/** Match IndexedDB's UTF-16 string ordering, including non-BMP entity IDs. */
export function localOrderKey(value: string): string {
  let key = "";
  for (let index = 0; index < value.length; index++)
    key += value.charCodeAt(index).toString(16).padStart(4, "0");
  return key;
}
interface StoredRecord {
  collection: LocalCollection;
  id: string;
  parent: string;
  ordering: string;
  search: string;
  revision: string | null;
  payload: string;
  pending: string | null;
}
function decode(row: StoredRecord): LocalRecord {
  return {
    collection: row.collection,
    id: row.id,
    parent: row.parent,
    order: row.ordering,
    search: row.search,
    revision: row.revision,
    value: JSON.parse(row.payload),
    pendingOperation: row.pending,
  };
}
async function queryPage(
  database: CacheSqlConnection,
  input: string,
  queryInput: LocalQuery,
): Promise<LocalPage> {
  const scope = localScope(input),
    query = localQuery(queryInput);
  if (query.ids?.length === 0) return { records: [], next: null };
  const conditions = ["scope = ?", "collection = ?"];
  const values: CacheSqlValue[] = [scope, query.collection];
  if (query.parent !== undefined) {
    conditions.push("parent = ?");
    values.push(query.parent);
  }
  if (query.ids) {
    conditions.push(`id IN (${query.ids.map(() => "?").join(",")})`);
    values.push(...query.ids);
  }
  if (query.search) {
    conditions.push("instr(search, ?) > 0");
    values.push(query.search);
  }
  if (query.after) {
    conditions.push("(order_key, id_key) > (?, ?)");
    values.push(
      localOrderKey(query.after.order),
      localOrderKey(query.after.id),
    );
  }
  values.push(query.limit + 1);
  // ID batches must seek the composite primary key, not scan an ordering
  // index across the entire collection looking for an extra sentinel row.
  // Keep normal ordered pages on their existing planner-selected indexes.
  const index = query.ids ? " INDEXED BY sqlite_autoindex_local_records_1" : "";
  const rows = await database.all<StoredRecord>(
    `SELECT * FROM local_records${index} WHERE ${conditions.join(" AND ")} ORDER BY order_key, id_key LIMIT ?`,
    values,
  );
  const records = rows.slice(0, query.limit).map(decode);
  const last = records.at(-1);
  return {
    records,
    next:
      rows.length > query.limit && last
        ? { order: last.order, id: last.id }
        : null,
  };
}
async function readCheckpoint(
  database: CacheSqlConnection,
  input: string,
  id: string,
): Promise<LocalCheckpoint | null> {
  const [row] = await database.all<{ payload: string }>(
    "SELECT payload FROM local_checkpoints WHERE scope = ? AND id = ?",
    [localScope(input), localString(id)],
  );
  return row ? (JSON.parse(row.payload) as LocalCheckpoint) : null;
}
async function scopeState(tx: CacheSqlConnection, scope: string) {
  return (
    (
      await tx.all<{ generation: number; sequence: number; erased: number }>(
        "SELECT generation, sequence, erased FROM local_scopes WHERE scope = ?",
        [scope],
      )
    )[0] ?? { generation: 0, sequence: 0, erased: 0 }
  );
}
async function upgradeLanguageStorage(tx: CacheSqlConnection) {
  const upgrade = new LanguageUpgrade();
  // The primary key is composite. Updating an ID does not change its rowid;
  // use rowid keyset pages so each row is visited exactly once. UPDATE's
  // default uniqueness checks abort on collisions, never replacing evidence.
  type Position = {
    position: number;
    scope: string;
    id: string;
    payload: string;
  };
  let position = 0;
  for (;;) {
    const rows = await tx.all<Position & StoredRecord>(
      "SELECT rowid AS position, * FROM local_records WHERE rowid > ? AND collection IN ('vocabulary','wordbooks','review-items','review-sessions') ORDER BY rowid LIMIT 50",
      [position],
    );
    if (!rows.length) break;
    for (const row of rows) {
      position = row.position;
      const next = upgrade.record(row.scope, decode(row));
      if (next)
        await tx.run(
          "UPDATE local_records SET id=?, id_key=?, parent=?, ordering=?, order_key=?, revision=?, payload=? WHERE rowid=?",
          [
            next.id,
            localOrderKey(next.id),
            next.parent,
            next.order,
            localOrderKey(next.order),
            next.revision,
            JSON.stringify(next.value),
            position,
          ],
        );
    }
  }
  for (const table of ["local_checkpoints", "local_operations"] as const) {
    position = 0;
    for (;;) {
      const rows = await tx.all<Position>(
        `SELECT rowid AS position,scope,id,payload FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT 50`,
        [position],
      );
      if (!rows.length) break;
      for (const row of rows) {
        position = row.position;
        const original = JSON.parse(row.payload);
        if (original.id !== row.id) throw new LocalDataError("invalid-data");
        if (table === "local_operations") {
          const operation = upgrade.operation(row.scope, original);
          if (operation)
            await tx.run(
              "UPDATE local_operations SET entity_id=?, state=?, payload=? WHERE rowid=?",
              [
                operation.entityId,
                operation.state,
                JSON.stringify(operation),
                position,
              ],
            );
        } else {
          const checkpoint = upgrade.checkpoint(row.scope, original);
          if (checkpoint)
            await tx.run(
              "UPDATE local_checkpoints SET id=?, payload=? WHERE rowid=?",
              [checkpoint.id, JSON.stringify(checkpoint), position],
            );
        }
      }
    }
  }
}

async function ensureLocalSchema(database: CacheSqlDatabase) {
  // Additive repairs shipped without a version bump. The stamp alone does
  // not prove the store already has the indexes and erasure column we need.
  const [current] = await database.all<{
    application_id: number;
    user_version: number;
    complete: number;
  }>(`SELECT application_id, user_version,
        (SELECT COUNT(*) = 9 FROM sqlite_schema
         WHERE (type = 'table' AND name IN (
           'local_scopes', 'local_records', 'local_checkpoints', 'local_operations'
         )) OR (type = 'index' AND name IN (
           'local_records_order', 'local_records_parent', 'local_operations_pending',
           'local_operations_entity', 'local_operations_blocked'
         ))) AND EXISTS (
           SELECT 1 FROM pragma_table_info('local_scopes') WHERE name = 'erased'
         ) AS complete
      FROM pragma_application_id(), pragma_user_version()`);
  if (
    current?.application_id === APPLICATION_ID &&
    current.user_version === VERSION &&
    current.complete === 1
  )
    return;

  await database.transaction(async (tx) => {
    const [identity] = await tx.all<{ application_id: number }>(
      "PRAGMA application_id",
    );
    const tables = await tx.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    );
    if (
      identity.application_id !== APPLICATION_ID &&
      (identity.application_id !== 0 || tables.length)
    )
      throw new LocalDataError("storage-unavailable");
    const [version] = await tx.all<{ user_version: number }>(
      "PRAGMA user_version",
    );
    if (
      version.user_version > VERSION ||
      version.user_version < 0 ||
      (version.user_version === 0 && tables.length > 0) ||
      (version.user_version > 0 &&
        [
          "local_scopes",
          "local_records",
          "local_operations",
          "local_checkpoints",
        ].some((name) => !tables.some((table) => table.name === name)))
    )
      throw new LocalDataError("storage-unavailable");
    await tx.run(`PRAGMA application_id = ${APPLICATION_ID}`);
    await tx.run(
      "CREATE TABLE IF NOT EXISTS local_scopes (scope TEXT PRIMARY KEY, generation INTEGER NOT NULL, sequence INTEGER NOT NULL)",
    );
    await tx.run(`CREATE TABLE IF NOT EXISTS local_records (
      scope TEXT NOT NULL, collection TEXT NOT NULL, id TEXT NOT NULL,
      parent TEXT NOT NULL, ordering TEXT NOT NULL, order_key TEXT NOT NULL, id_key TEXT NOT NULL,
      search TEXT NOT NULL, revision TEXT, payload TEXT NOT NULL, pending TEXT,
      PRIMARY KEY(scope, collection, id))`);
    await tx.run(
      "CREATE INDEX IF NOT EXISTS local_records_order ON local_records(scope, collection, order_key, id_key)",
    );
    await tx.run(
      "CREATE INDEX IF NOT EXISTS local_records_parent ON local_records(scope, collection, parent, order_key, id_key)",
    );
    await tx.run(
      "CREATE TABLE IF NOT EXISTS local_checkpoints (scope TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(scope, id))",
    );
    await tx.run(`CREATE TABLE IF NOT EXISTS local_operations (
      scope TEXT NOT NULL, id TEXT NOT NULL, collection TEXT NOT NULL, entity_id TEXT NOT NULL,
      sequence INTEGER NOT NULL, state TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(scope, id))`);
    await tx.run(
      "CREATE INDEX IF NOT EXISTS local_operations_pending ON local_operations(scope, state, sequence)",
    );
    await tx.run(
      "CREATE INDEX IF NOT EXISTS local_operations_entity ON local_operations(scope, collection, entity_id)",
    );
    // Only quarantines can block replay. Do not rescan an entity's pending
    // history for each candidate; this additive index also upgrades v2 stores.
    await tx.run(
      "CREATE INDEX IF NOT EXISTS local_operations_blocked ON local_operations(scope, collection, entity_id, sequence) WHERE state != 'pending'",
    );
    const columns = await tx.all<{ name: string }>(
      "PRAGMA table_info(local_scopes)",
    );
    if (!columns.some((column) => column.name === "erased"))
      await tx.run(
        "ALTER TABLE local_scopes ADD COLUMN erased INTEGER NOT NULL DEFAULT 0",
      );
    if (version.user_version < 3) {
      // Inclusion membership is ordered by its exact ID, not by a second copy
      // of that ID. Migrate before admitting readers so cursors never see mixed
      // old/new ordering. The transaction preserves payloads, IDs and journals.
      await tx.run(
        "UPDATE local_records SET ordering = '', order_key = '' WHERE collection = 'statistics-inclusions' AND ordering = id",
      );
    }
    if (version.user_version > 0 && version.user_version < 4) {
      // Check all persisted columns, including tables with no legacy rows to
      // visit. A version number alone must not admit an incomplete database.
      await tx.all(
        "SELECT scope,generation,sequence,erased FROM local_scopes LIMIT 0",
      );
      await tx.all(
        "SELECT scope,collection,id,parent,ordering,order_key,id_key,search,revision,payload,pending FROM local_records LIMIT 0",
      );
      await tx.all(
        "SELECT scope,id,collection,entity_id,sequence,state,payload FROM local_operations LIMIT 0",
      );
      await upgradeLanguageStorage(tx);
    }
    await tx.run(`PRAGMA user_version = ${VERSION}`);
  });
}

/** No destructive repair and no TTL. Failed/foreign/newer databases stay intact. */
export async function createSqliteLocalDataStorage(
  database: CacheSqlDatabase,
): Promise<LocalDataStorage> {
  await ensureLocalSchema(database);
  const listeners = new Set<(change: LocalChange) => void>();
  function publish(change: LocalChange) {
    for (const listener of listeners) {
      try {
        listener(change);
      } catch {
        /* Commit is already durable. */
      }
    }
  }
  const store: LocalDataStorage = {
    publishesOwnCommits: true,
    async admit(input) {
      const scope = localScope(input);
      const generation = await database.transaction(async (tx) => {
        const [retired] = await tx.all<{ erased: number }>(
          "SELECT erased FROM local_scopes WHERE scope = ?",
          [scope],
        );
        if (retired?.erased) throw new LocalDataError("restricted");
        await tx.run(
          "INSERT INTO local_scopes(scope, generation, sequence) VALUES (?, 1, 0) ON CONFLICT(scope) DO UPDATE SET generation = generation + 1",
          [scope],
        );
        return (await scopeState(tx, scope)).generation;
      });
      publish({ scope, generation, collections: [], kind: "admission" });
      return generation;
    },
    async generation(input) {
      return (await scopeState(database, localScope(input))).generation;
    },
    query: (input, queryInput) => queryPage(database, input, queryInput),
    checkpoint: (input, id) => readCheckpoint(database, input, id),
    async checkpointIdPage(input, queryInput, signal) {
      const scope = localScope(input);
      const query = localCheckpointIdPageQuery(queryInput);
      const check = () => {
        if (signal?.aborted) throw new LocalDataError("retired");
      };
      check();
      return database.transaction(async (tx) => {
        check();
        const checkpoint = await readCheckpoint(tx, scope, query.checkpointId);
        check();
        if (!checkpoint) return { checkpoint, records: [] };
        const ids = localCheckpointIds(checkpoint).slice(0, query.limit);
        // Use the private connection: public queued methods would deadlock.
        const page = await queryPage(tx, scope, {
          collection: query.collection,
          ids,
          limit: query.limit,
        });
        check();
        return { checkpoint, records: page.records };
      }, signal);
    },
    async libraryPageSnapshot(input, query, signal) {
      const scope = localScope(input);
      const sourceId = localString(query.sourceId);
      const collectionId = localString(query.collectionId);
      const window = localQuery({
        collection: "library-memberships",
        parent: collectionId,
        search: query.search,
        limit: query.limit,
      });
      const check = () => {
        if (signal?.aborted) throw new LocalDataError("retired");
      };
      check();
      // All dependent reads keep one queue lease. Re-entering public reads here
      // would deadlock, and would let background batches split the snapshot.
      return database.transaction(async (tx) => {
        check();
        const source =
          (
            await queryPage(tx, scope, {
              collection: "library-sources",
              ids: [sourceId],
              limit: 1,
            })
          ).records[0] ?? null;
        check();
        const checkpoint = await readCheckpoint(tx, scope, collectionId);
        check();
        const members = await queryPage(tx, scope, window);
        check();
        const ids = members.records.map(
          (row) => (row.value as { itemId: string }).itemId,
        );
        const removed = new Set(
          (
            await queryPage(tx, scope, {
              collection: "library-memberships",
              ids: ids.map((id) => `removed:${id}`),
              limit: window.limit,
            })
          ).records.map((row) => row.id.slice(8)),
        );
        check();
        const itemIds = ids.filter((id) => !removed.has(id));
        const items = (
          await queryPage(tx, scope, {
            collection: "library-items",
            ids: itemIds,
            limit: window.limit,
          })
        ).records;
        check();
        return { source, checkpoint, members, itemIds, items };
      }, signal);
    },
    async apply(input, version, batchInput) {
      const scope = localScope(input),
        expected = localInteger(version),
        batch = localBatch(batchInput);
      const outcome = await database.transaction(async (tx) => {
        const state = await scopeState(tx, scope);
        if (state.erased || !state.generation || state.generation !== expected)
          return { status: "obsolete" as const };
        let receipt:
          { collection: LocalCollection; entity_id: string } | undefined;
        if (batch.receipt) {
          [receipt] = await tx.all<{
            collection: LocalCollection;
            entity_id: string;
          }>(
            "SELECT collection, entity_id FROM local_operations WHERE scope = ? AND id = ? AND sequence = ?",
            [scope, batch.receipt.id, batch.receipt.sequence],
          );
          if (!receipt) return { status: "obsolete" as const };
        }
        if (batch.ifRecord) {
          const [record] = await tx.all<{ revision: string | null }>(
            "SELECT revision FROM local_records WHERE scope = ? AND collection = ? AND id = ?",
            [scope, batch.ifRecord.collection, batch.ifRecord.id],
          );
          if (!record || record.revision !== batch.ifRecord.revision)
            throw new LocalDataError("conflict");
        }
        for (const fence of [batch.ifCheckpoint ?? []].flat()) {
          const [row] = await tx.all<{ payload: string }>(
            "SELECT payload FROM local_checkpoints WHERE scope = ? AND id = ?",
            [scope, fence.id],
          );
          if (
            (row ? JSON.parse(row.payload).snapshot : null) !== fence.snapshot
          )
            throw new LocalDataError("conflict");
        }
        if (batch.operation) {
          const [duplicate] = await tx.all<{ payload: string }>(
            "SELECT payload FROM local_operations WHERE scope = ? AND id = ?",
            [scope, batch.operation.id],
          );
          if (duplicate) {
            const existing = JSON.parse(duplicate.payload) as LocalOperation;
            const { sequence, state: _state, ...original } = existing;
            if (JSON.stringify(original) !== JSON.stringify(batch.operation))
              throw new LocalDataError("conflict");
            return {
              status: "committed" as const,
              sequence,
              collections: [] as LocalCollection[],
            };
          }
        }
        if (batch.receipt && receipt) {
          await tx.run(
            "DELETE FROM local_operations WHERE scope = ? AND id = ? AND sequence = ?",
            [scope, batch.receipt.id, batch.receipt.sequence],
          );
          // The validated receipt owns one entity. A newer local edit keeps its
          // different pending marker even when this earlier operation retires.
          await tx.run(
            "UPDATE local_records SET pending = NULL WHERE scope = ? AND collection = ? AND id = ? AND pending = ?",
            [scope, receipt.collection, receipt.entity_id, batch.receipt.id],
          );
        }
        const sequence = state.sequence + 1;
        const collections = new Set<LocalCollection>();
        // Reads share Mobile's native executor with this entire transaction.
        // Check pending intent once per collection, after retiring the receipt,
        // instead of holding the slot for two native round trips per entity.
        // A validated batch has at most 200 upserts + 200 removals (<999 binds).
        const protectedIds = new Map<LocalCollection, Set<string>>();
        if (batch.origin === "remote") {
          for (const [collection, ids] of idsByCollection([
            ...(batch.upserts ?? []),
            ...(batch.removals ?? []),
          ])) {
            const rows = await tx.all<{ entity_id: string }>(
              `SELECT DISTINCT entity_id FROM local_operations WHERE scope = ? AND collection = ? AND entity_id IN (${[...ids].map(() => "?").join(",")})`,
              [scope, collection, ...ids],
            );
            protectedIds.set(
              collection,
              new Set(rows.map((row) => row.entity_id)),
            );
          }
        }
        const writable = (row: Pick<LocalRecord, "collection" | "id">) =>
          !protectedIds.get(row.collection)?.has(row.id);
        const upserts = (batch.upserts ?? []).filter(writable);
        for (let offset = 0; offset < upserts.length; offset += UPSERT_ROWS) {
          const rows = upserts.slice(offset, offset + UPSERT_ROWS);
          await tx.run(
            `INSERT INTO local_records(scope, collection, id, parent, ordering, order_key, id_key, search, revision, payload, pending)
            VALUES ${rows.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(",")}
            ON CONFLICT(scope, collection, id) DO UPDATE SET parent = excluded.parent, ordering = excluded.ordering,
            order_key = excluded.order_key, id_key = excluded.id_key, search = excluded.search,
            revision = excluded.revision, payload = excluded.payload, pending = excluded.pending`,
            rows.flatMap((row) => [
              scope,
              row.collection,
              row.id,
              row.parent,
              row.order,
              localOrderKey(row.order),
              localOrderKey(row.id),
              row.search,
              row.revision,
              JSON.stringify(row.value),
              batch.operation?.collection === row.collection &&
              batch.operation.entityId === row.id
                ? batch.operation.id
                : (row.pendingOperation ?? null),
            ]),
          );
          for (const row of rows) collections.add(row.collection);
        }
        for (const [collection, ids] of idsByCollection(
          (batch.removals ?? []).filter(writable),
        )) {
          await tx.run(
            `DELETE FROM local_records WHERE scope = ? AND collection = ? AND id IN (${[...ids].map(() => "?").join(",")})`,
            [scope, collection, ...ids],
          );
          collections.add(collection);
        }
        if (batch.operation) {
          const operation: LocalOperation = {
            ...batch.operation,
            sequence,
            state: "pending",
          };
          await tx.run(
            "INSERT INTO local_operations(scope, id, collection, entity_id, sequence, state, payload) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
              scope,
              operation.id,
              operation.collection,
              operation.entityId,
              sequence,
              operation.state,
              JSON.stringify(operation),
            ],
          );
        }
        for (const checkpoint of [
          batch.checkpoint,
          localActivityRevision(batch, sequence),
        ])
          if (checkpoint)
            await tx.run(
              "INSERT INTO local_checkpoints(scope, id, payload) VALUES (?, ?, ?) ON CONFLICT(scope, id) DO UPDATE SET payload = excluded.payload",
              [scope, checkpoint.id, JSON.stringify(checkpoint)],
            );
        await tx.run("UPDATE local_scopes SET sequence = ? WHERE scope = ?", [
          sequence,
          scope,
        ]);
        return {
          status: "committed" as const,
          sequence,
          collections: [...collections],
        };
      });
      if (outcome.status === "committed")
        publish({
          scope,
          generation: expected,
          collections: outcome.collections,
          ...localBatchChanges(batch),
          kind: "commit",
        });
      return outcome;
    },
    async operations(input, limit) {
      const count = localInteger(limit, 200);
      if (!count) return [];
      const rows = await database.all<{ payload: string }>(
        "SELECT pending.payload FROM local_operations AS pending WHERE pending.scope = ? AND pending.state = 'pending' AND NOT EXISTS (SELECT 1 FROM local_operations AS blocked WHERE blocked.scope = pending.scope AND blocked.collection = pending.collection AND blocked.entity_id = pending.entity_id AND blocked.state != 'pending' AND blocked.sequence < pending.sequence) ORDER BY pending.sequence LIMIT ?",
        [localScope(input), count],
      );
      return rows.map((row) => JSON.parse(row.payload) as LocalOperation);
    },
    async quarantine(input, operationId, status) {
      if (status !== "conflict" && status !== "restricted")
        throw new LocalDataError("invalid-data");
      const scope = localScope(input),
        id = localString(operationId, LOCAL_DATA_LIMITS.operationId);
      await database.transaction(async (tx) => {
        const [row] = await tx.all<{ payload: string }>(
          "SELECT payload FROM local_operations WHERE scope = ? AND id = ?",
          [scope, id],
        );
        if (row) {
          const operation = { ...JSON.parse(row.payload), state: status };
          await tx.run(
            "UPDATE local_operations SET state = ?, payload = ? WHERE scope = ? AND id = ?",
            [status, JSON.stringify(operation), scope, id],
          );
        }
      });
    },
    async restrict(input) {
      const scope = localScope(input);
      const generation = await database.transaction(async (tx) => {
        await tx.run(
          "INSERT INTO local_scopes(scope, generation, sequence) VALUES (?, 1, 0) ON CONFLICT(scope) DO UPDATE SET generation = generation + 1",
          [scope],
        );
        const rows = await tx.all<{ id: string; payload: string }>(
          "SELECT id, payload FROM local_operations WHERE scope = ? AND state = 'pending'",
          [scope],
        );
        for (const row of rows)
          await tx.run(
            "UPDATE local_operations SET state = 'restricted', payload = ? WHERE scope = ? AND id = ?",
            [
              JSON.stringify({
                ...JSON.parse(row.payload),
                state: "restricted",
              }),
              scope,
              row.id,
            ],
          );
        return (await scopeState(tx, scope)).generation;
      });
      publish({ scope, generation, collections: [], kind: "restriction" });
    },
    async purge(input) {
      const scope = localScope(input);
      const generation = await database.transaction(async (tx) => {
        await tx.run(
          "INSERT INTO local_scopes(scope, generation, sequence, erased) VALUES (?, 1, 0, 1) ON CONFLICT(scope) DO UPDATE SET generation = generation + 1, erased = 1",
          [scope],
        );
        for (const name of [
          "local_records",
          "local_operations",
          "local_checkpoints",
        ])
          await tx.run(`DELETE FROM ${name} WHERE scope = ?`, [scope]);
        return (await scopeState(tx, scope)).generation;
      });
      publish({ scope, generation, collections: [], kind: "restriction" });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return store;
}
