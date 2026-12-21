import {
  LOCAL_DATA_LIMITS,
  LOCAL_COLLECTIONS,
  LocalDataError,
  type LocalChange,
  type LocalCollection,
  type LocalDataStorage,
  type LocalOperation,
  type LocalRecord,
  type LocalCheckpoint,
} from "./contracts";
import {
  localBatch,
  localInteger,
  localQuery,
  localScope,
  localString,
} from "./validation";

import { localActivityRevision, localBatchChanges } from "./changes";
import { LanguageUpgrade } from "./languageUpgrade";

function upgradeLanguageStorage(tx: IDBTransaction) {
  const upgrade = new LanguageUpgrade();
  function migrate<T extends { id: string }>(
    name: string,
    transform: (scope: string, row: T) => T | undefined,
    next?: () => void,
  ) {
    const store = tx.objectStore(name);
    const cursor = store.openCursor();
    cursor.onsuccess = () => {
      const current = cursor.result;
      if (!current) {
        next?.();
        return;
      }
      const original = current.value as Scoped<T>;
      try {
        const value = transform(original.scope, original);
        if (value) {
          const row = { ...value, scope: original.scope };
          if (original.id === value.id) current.update(row);
          else {
            // add (never put) makes a destination collision abort the entire
            // version change, including any already-upgraded account scopes.
            store.add(row);
            current.delete();
          }
        }
        current.continue();
      } catch {
        tx.abort();
      }
    };
  }
  migrate<LocalRecord>(
    "records",
    (scope, row) => upgrade.record(scope, row),
    () => {
      migrate<LocalCheckpoint>("checkpoints", (scope, row) =>
        upgrade.checkpoint(scope, row),
      );
      migrate<LocalOperation>("operations", (scope, row) =>
        upgrade.operation(scope, row),
      );
    },
  );
}

type Scoped<T> = T & { scope: string };
type ScopeRow = {
  scope: string;
  generation: number;
  sequence: number;
  erased?: boolean;
};
function request<T>(value: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    value.onsuccess = () => resolve(value.result);
    value.onerror = () => reject(new LocalDataError("storage-unavailable"));
  });
}
/** Business records deliberately live outside the rebuildable read-cache DB. */
export async function createIndexedDbLocalDataStorage(
  factory: IDBFactory = indexedDB,
): Promise<LocalDataStorage> {
  const opening = factory.open("lumoralingo-client-data", 4);
  let blocked = false;
  const opened = new Promise<IDBDatabase>((resolve, reject) => {
    opening.onblocked = () => {
      blocked = true;
      reject(new LocalDataError("storage-unavailable"));
    };
    opening.onerror = () => reject(new LocalDataError("storage-unavailable"));
    opening.onsuccess = () =>
      blocked ? opening.result.close() : resolve(opening.result);
  });
  opening.onupgradeneeded = (event) => {
    if (blocked) {
      opening.transaction!.abort();
      return;
    }
    const db = opening.result;
    if (event.oldVersion < 1) {
      db.createObjectStore("scopes", { keyPath: "scope" });
      const records = db.createObjectStore("records", {
        keyPath: ["scope", "collection", "id"],
      });
      records.createIndex("ordered", ["scope", "collection", "order", "id"]);
      records.createIndex("parent", [
        "scope",
        "collection",
        "parent",
        "order",
        "id",
      ]);
      db.createObjectStore("checkpoints", { keyPath: ["scope", "id"] });
      const operations = db.createObjectStore("operations", {
        keyPath: ["scope", "id"],
      });
      operations.createIndex("pending", ["scope", "state", "sequence"]);
      operations.createIndex("entity", ["scope", "collection", "entityId"]);
    }
    if (event.oldVersion < 2) {
      // IndexedDB populates the additive index from existing v1 journal rows.
      opening
        .transaction!.objectStore("operations")
        .createIndex("entity-state", [
          "scope",
          "collection",
          "entityId",
          "state",
          "sequence",
        ]);
    }
    if (event.oldVersion > 0 && event.oldVersion < 3) {
      // The version-change transaction also excludes old readers/writers. Keep
      // every inclusion identity and pending marker; only its duplicate order
      // is removed, matching the SQLite upgrade and new projections.
      const cursor = opening.transaction!.objectStore("records").openCursor();
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (!row) return;
        const value = row.value as Scoped<LocalRecord>;
        if (
          value.collection === "statistics-inclusions" &&
          value.order === value.id
        )
          row.update({ ...value, order: "" });
        row.continue();
      };
    }
    if (event.oldVersion > 0 && event.oldVersion < 4)
      upgradeLanguageStorage(opening.transaction!);
  };
  const db = await opened;
  db.onversionchange = () => db.close();
  const listeners = new Set<(change: LocalChange) => void>();
  const channel =
    typeof BroadcastChannel === "undefined"
      ? null
      : new BroadcastChannel("lumoralingo-local-data");
  const emit = (change: LocalChange, peer = false) => {
    if (!peer) channel?.postMessage(change);
    for (const listener of listeners) {
      try {
        listener(change);
      } catch {
        /* Already committed. */
      }
    }
  };
  if (channel)
    channel.onmessage = ({ data }: MessageEvent<LocalChange>) => {
      try {
        localScope(data.scope);
        localInteger(data.generation);
        if (
          !["commit", "admission", "restriction"].includes(data.kind) ||
          !Array.isArray(data.collections) ||
          (data.records !== undefined &&
            (!Array.isArray(data.records) ||
              data.records.length > 2 * LOCAL_DATA_LIMITS.batchRecords ||
              data.records.some(
                (record) =>
                  !record ||
                  !LOCAL_COLLECTIONS.includes(record.collection) ||
                  typeof record.id !== "string" ||
                  record.id.length > 4096,
              ))) ||
          (data.checkpoints !== undefined &&
            (!Array.isArray(data.checkpoints) ||
              data.checkpoints.length > LOCAL_DATA_LIMITS.batchRecords ||
              data.checkpoints.some(
                (id) => typeof id !== "string" || id.length > 4096,
              )))
        )
          return;
        emit(data, true);
      } catch {
        /* Invalid peer notification cannot grant admission. */
      }
    };
  async function transaction<T>(
    names: string[],
    mode: IDBTransactionMode,
    work: (tx: IDBTransaction) => Promise<T>,
  ): Promise<T> {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(
        names,
        mode,
        mode === "readwrite" ? { durability: "strict" } : undefined,
      );
    } catch {
      throw new LocalDataError("storage-unavailable");
    }
    const completion = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () =>
        reject(new LocalDataError("storage-unavailable"));
    });
    // Install a handler before work so a quota error cannot produce an unhandled rejection.
    void completion.catch(() => undefined);
    try {
      const result = await work(tx);
      await completion;
      return result;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        /* Settled. */
      }
      await completion.catch(() => undefined);
      throw error;
    }
  }
  const state = async (tx: IDBTransaction, scope: string): Promise<ScopeRow> =>
    ((await request(tx.objectStore("scopes").get(scope))) as ScopeRow) ?? {
      scope,
      generation: 0,
      sequence: 0,
    };
  const store: LocalDataStorage = {
    publishesOwnCommits: true,
    async admit(input) {
      const scope = localScope(input);
      const generation = await transaction(
        ["scopes"],
        "readwrite",
        async (tx) => {
          const row = await state(tx, scope);
          if (row.erased) throw new LocalDataError("restricted");
          row.generation++;
          await request(tx.objectStore("scopes").put(row));
          return row.generation;
        },
      );
      emit({ scope, generation, collections: [], kind: "admission" });
      return generation;
    },
    async generation(input) {
      return transaction(
        ["scopes"],
        "readonly",
        async (tx) => (await state(tx, localScope(input))).generation,
      );
    },
    async query(input, queryInput) {
      const scope = localScope(input),
        query = localQuery(queryInput);
      return transaction(["records"], "readonly", async (tx) => {
        if (query.ids !== undefined) {
          // Domain point reads must not walk unrelated library/history rows.
          // Use the scoped primary key, retaining the same filters and ordering
          // as the ordered cursor path (including exclusive continuation).
          const owner = tx.objectStore("records");
          const found = await Promise.all(
            [...new Set(query.ids)].map(
              (id) =>
                request(owner.get([scope, query.collection, id])) as Promise<
                  Scoped<LocalRecord> | undefined
                >,
            ),
          );
          const rows = found
            .filter(
              (row): row is Scoped<LocalRecord> =>
                !!row &&
                (query.parent === undefined || row.parent === query.parent) &&
                (!query.search || row.search.includes(query.search)) &&
                (!query.after ||
                  factory.cmp(
                    [row.order, row.id],
                    [query.after.order, query.after.id],
                  ) > 0),
            )
            .sort((a, b) => factory.cmp([a.order, a.id], [b.order, b.id]));
          const records = rows
            .slice(0, query.limit)
            .map(({ scope: _scope, ...row }) => row);
          const last = records.at(-1);
          return {
            records,
            next:
              rows.length > query.limit && last
                ? { order: last.order, id: last.id }
                : null,
          };
        }
        const prefix =
          query.parent === undefined
            ? [scope, query.collection]
            : [scope, query.collection, query.parent];
        const lower = query.after
          ? [...prefix, query.after.order, query.after.id]
          : prefix;
        const range = IDBKeyRange.bound(
          lower,
          [...prefix, []],
          Boolean(query.after),
          true,
        );
        const index = tx
          .objectStore("records")
          .index(query.parent === undefined ? "ordered" : "parent");
        if (!query.search) {
          // The compound index already enforces scope, collection, parent and
          // exclusive continuation. Fetch only one bounded page plus a sentinel
          // instead of scheduling a cursor event for every unfiltered record.
          const rows = (await request(
            index.getAll(range, query.limit + 1),
          )) as Scoped<LocalRecord>[];
          const records = rows
            .slice(0, query.limit)
            .map(({ scope: _scope, ...row }) => row);
          const last = records.at(-1);
          return {
            records,
            next:
              rows.length > query.limit && last
                ? { order: last.order, id: last.id }
                : null,
          };
        }
        const rows = await new Promise<LocalRecord[]>((resolve, reject) => {
          const found: LocalRecord[] = [];
          const cursor = index.openCursor(range);
          cursor.onerror = () =>
            reject(new LocalDataError("storage-unavailable"));
          cursor.onsuccess = () => {
            const current = cursor.result;
            if (!current) {
              resolve(found);
              return;
            }
            const { scope: _scope, ...row } =
              current.value as Scoped<LocalRecord>;
            if (
              (!query.ids || query.ids.includes(row.id)) &&
              (!query.search || row.search.includes(query.search))
            )
              found.push(row);
            if (found.length > query.limit) {
              resolve(found);
              return;
            }
            current.continue();
          };
        });
        const records = rows.slice(0, query.limit),
          last = records.at(-1);
        return {
          records,
          next:
            rows.length > query.limit && last
              ? { order: last.order, id: last.id }
              : null,
        };
      });
    },
    async checkpoint(input, id) {
      return transaction(["checkpoints"], "readonly", async (tx) => {
        const row = (await request(
          tx
            .objectStore("checkpoints")
            .get([localScope(input), localString(id)]),
        )) as Scoped<LocalCheckpoint> | undefined;
        if (!row) return null;
        const { scope: _scope, ...checkpoint } = row;
        return checkpoint;
      });
    },
    async apply(input, generationInput, batchInput) {
      const scope = localScope(input),
        generation = localInteger(generationInput),
        batch = localBatch(batchInput);
      const outcome = await transaction(
        ["scopes", "records", "checkpoints", "operations"],
        "readwrite",
        async (tx) => {
          const row = await state(tx, scope);
          if (row.erased || !row.generation || row.generation !== generation)
            return { status: "obsolete" as const };
          if (batch.receipt) {
            const pending = (await request(
              tx.objectStore("operations").get([scope, batch.receipt.id]),
            )) as Scoped<LocalOperation> | undefined;
            if (pending?.sequence !== batch.receipt.sequence)
              return { status: "obsolete" as const };
          }
          if (batch.ifRecord) {
            const record = (await request(
              tx
                .objectStore("records")
                .get([scope, batch.ifRecord.collection, batch.ifRecord.id]),
            )) as Scoped<LocalRecord> | undefined;
            if (!record || record.revision !== batch.ifRecord.revision)
              throw new LocalDataError("conflict");
          }
          for (const fence of [batch.ifCheckpoint ?? []].flat()) {
            const checkpoint = (await request(
              tx.objectStore("checkpoints").get([scope, fence.id]),
            )) as Scoped<LocalCheckpoint> | undefined;
            if ((checkpoint?.snapshot ?? null) !== fence.snapshot)
              throw new LocalDataError("conflict");
          }
          const records = tx.objectStore("records"),
            operations = tx.objectStore("operations");
          if (batch.operation) {
            const duplicate = (await request(
              operations.get([scope, batch.operation.id]),
            )) as Scoped<LocalOperation> | undefined;
            if (duplicate) {
              const {
                scope: _scope,
                sequence,
                state: _state,
                ...original
              } = duplicate;
              if (JSON.stringify(original) !== JSON.stringify(batch.operation))
                throw new LocalDataError("conflict");
              return {
                status: "committed" as const,
                sequence,
                collections: [] as LocalCollection[],
              };
            }
          }
          if (batch.receipt) {
            const operation = (await request(
              operations.get([scope, batch.receipt.id]),
            )) as Scoped<LocalOperation> | undefined;
            if (operation?.sequence === batch.receipt.sequence) {
              await request(operations.delete([scope, operation.id]));
              const key = [scope, operation.collection, operation.entityId];
              const record = (await request(records.get(key))) as
                Scoped<LocalRecord> | undefined;
              if (record?.pendingOperation === operation.id)
                await request(
                  records.put({ ...record, pendingOperation: null }),
                );
            }
          }
          const protectedEntity = async (
            collection: LocalCollection,
            id: string,
          ) =>
            batch.origin === "remote" &&
            (await request(
              operations
                .index("entity")
                .count(IDBKeyRange.only([scope, collection, id])),
            )) > 0;
          const collections = new Set<LocalCollection>();
          const upsertGroups = new Map<string, LocalRecord[]>();
          for (const record of batch.upserts ?? []) {
            const key = JSON.stringify([record.collection, record.id]);
            const group = upsertGroups.get(key);
            if (group) group.push(record);
            else upsertGroups.set(key, [record]);
          }
          // Journal protection is stable between receipt handling above and
          // operation insertion below. Pipeline independent keys in this same
          // strict transaction; duplicate keys retain their original list order.
          await Promise.all(
            [...upsertGroups.values()].map(async (group) => {
              const first = group[0];
              if (await protectedEntity(first.collection, first.id)) return;
              for (const record of group) {
                const pendingOperation =
                  batch.operation?.collection === record.collection &&
                  batch.operation.entityId === record.id
                    ? batch.operation.id
                    : (record.pendingOperation ?? null);
                await request(
                  records.put({ ...record, scope, pendingOperation }),
                );
                collections.add(record.collection);
              }
            }),
          );
          // Complete every upsert before queuing any deletion, including a key
          // shared by both lists. Repeated removals are identical idempotent work.
          await Promise.all(
            (batch.removals ?? []).map(async (record) => {
              if (await protectedEntity(record.collection, record.id)) return;
              await request(
                records.delete([scope, record.collection, record.id]),
              );
              collections.add(record.collection);
            }),
          );
          row.sequence++;
          if (batch.operation)
            await request(
              operations.put({
                ...batch.operation,
                scope,
                sequence: row.sequence,
                state: "pending",
              }),
            );
          for (const checkpoint of [
            batch.checkpoint,
            localActivityRevision(batch, row.sequence),
          ])
            if (checkpoint)
              await request(
                tx.objectStore("checkpoints").put({ ...checkpoint, scope }),
              );
          await request(tx.objectStore("scopes").put(row));
          return {
            status: "committed" as const,
            sequence: row.sequence,
            collections: [...collections],
          };
        },
      );
      if (outcome.status === "committed")
        emit({
          scope,
          generation,
          collections: outcome.collections,
          ...localBatchChanges(batch),
          kind: "commit",
        });
      return outcome;
    },
    async operations(input, limit) {
      const scope = localScope(input),
        count = localInteger(limit, 200);
      if (!count) return [];
      return transaction(["operations"], "readonly", async (tx) => {
        const owner = tx.objectStore("operations");
        return new Promise<LocalOperation[]>((resolve, reject) => {
          const found: LocalOperation[] = [];
          const blockers = owner.index("entity-state");
          const firstBlocked = new Map<string, number>();
          const cursor = owner
            .index("pending")
            .openCursor(
              IDBKeyRange.bound(
                [scope, "pending", 0],
                [scope, "pending", Number.MAX_SAFE_INTEGER],
              ),
            );
          cursor.onerror = () =>
            reject(new LocalDataError("storage-unavailable"));
          cursor.onsuccess = () => {
            const current = cursor.result;
            if (!current) {
              resolve(found);
              return;
            }
            const { scope: _scope, ...operation } =
              current.value as Scoped<LocalOperation>;
            const entity = JSON.stringify([
              operation.collection,
              operation.entityId,
            ]);
            const next = (blockedAt: number) => {
              if (blockedAt >= operation.sequence) found.push(operation);
              if (found.length >= count) resolve(found);
              else current.continue();
            };
            const cached = firstBlocked.get(entity);
            if (cached !== undefined) {
              next(cached);
              return;
            }
            // At most two key reads per entity in this transaction, never its
            // full operation history or payloads. Earlier pending edits remain
            // replayable even if a later edit is quarantined.
            void Promise.all(
              ["conflict", "restricted"].map((state) => {
                const key = [
                  scope,
                  operation.collection,
                  operation.entityId,
                  state,
                ];
                return request(
                  blockers.openKeyCursor(
                    IDBKeyRange.bound(
                      [...key, 0],
                      [...key, Number.MAX_SAFE_INTEGER],
                    ),
                  ),
                );
              }),
            )
              .then((cursors) => {
                const blockedAt = Math.min(
                  ...cursors.map((cursor) =>
                    cursor
                      ? Number((cursor.key as IDBValidKey[])[4])
                      : Infinity,
                  ),
                );
                firstBlocked.set(entity, blockedAt);
                next(blockedAt);
              })
              .catch(reject);
          };
        });
      });
    },
    async quarantine(input, idInput, status) {
      if (status !== "conflict" && status !== "restricted")
        throw new LocalDataError("invalid-data");
      const scope = localScope(input),
        id = localString(idInput, LOCAL_DATA_LIMITS.operationId);
      await transaction(["operations"], "readwrite", async (tx) => {
        const owner = tx.objectStore("operations");
        const operation = (await request(owner.get([scope, id]))) as
          Scoped<LocalOperation> | undefined;
        if (operation)
          await request(owner.put({ ...operation, state: status }));
      });
    },
    async restrict(input) {
      const scope = localScope(input);
      const generation = await transaction(
        ["scopes", "operations"],
        "readwrite",
        async (tx) => {
          const row = await state(tx, scope);
          row.generation++;
          await request(tx.objectStore("scopes").put(row));
          const owner = tx.objectStore("operations");
          await new Promise<void>((resolve, reject) => {
            const cursor = owner
              .index("pending")
              .openCursor(
                IDBKeyRange.bound(
                  [scope, "pending", 0],
                  [scope, "pending", Number.MAX_SAFE_INTEGER],
                ),
              );
            cursor.onerror = () =>
              reject(new LocalDataError("storage-unavailable"));
            cursor.onsuccess = () => {
              const current = cursor.result;
              if (!current) {
                resolve();
                return;
              }
              current.update({ ...current.value, state: "restricted" });
              current.continue();
            };
          });
          return row.generation;
        },
      );
      emit({ scope, generation, collections: [], kind: "restriction" });
    },
    async purge(input) {
      const scope = localScope(input);
      const generation = await transaction(
        ["scopes", "records", "operations", "checkpoints"],
        "readwrite",
        async (tx) => {
          const row = await state(tx, scope);
          row.generation++;
          row.erased = true;
          await request(tx.objectStore("scopes").put(row));
          for (const name of ["records", "operations", "checkpoints"]) {
            await new Promise<void>((resolve, reject) => {
              const cursor = tx.objectStore(name).openCursor();
              cursor.onerror = () =>
                reject(new LocalDataError("storage-unavailable"));
              cursor.onsuccess = () => {
                const current = cursor.result;
                if (!current) return resolve();
                if (current.value.scope === scope) current.delete();
                current.continue();
              };
            });
          }
          return row.generation;
        },
      );
      emit({ scope, generation, collections: [], kind: "restriction" });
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
