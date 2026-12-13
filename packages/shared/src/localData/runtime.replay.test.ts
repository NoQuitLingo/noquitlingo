import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCacheScope } from "../clientCache/identity";
import type { CacheSqlConnection } from "../clientCache/sqliteStorage";
import {
  LOCAL_DATA_LIMITS,
  type LocalBatch,
  type LocalCheckpoint,
  type LocalCommand,
  type LocalDataStorage,
  type LocalOperation,
  type LocalReadContext,
} from "./contracts";
import { createIndexedDbLocalDataStorage } from "./indexedDbStorage";
import { projectedRecord } from "./records";
import { LocalDataRuntime } from "./runtime";
import { createSqliteLocalDataStorage } from "./sqliteStorage";
import { createLocalSqliteFixture } from "./testing/sqliteFixture";

const scopeA = createCacheScope("https://replay-deadline.test", "account-a");
const scopeB = createCacheScope("https://replay-deadline.test", "account-b");
const ids = [
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
  "00000000-0000-4000-8000-000000000003",
  "00000000-0000-4000-8000-000000000004",
];
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Only the pure request deadline is virtual. Date, IDB scheduling, adapter
// transactions and every other timeout keep their real clock/implementation.
function deadlineClock() {
  expect(LOCAL_DATA_LIMITS.commandExecutionMs).toBe(15_000);
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const fakeSetTimeout = globalThis.setTimeout;
  const fakeClearTimeout = globalThis.clearTimeout;
  const handles = new Set<ReturnType<typeof setTimeout>>();
  vi.spyOn(globalThis, "setTimeout").mockImplementation((...args) => {
    if (args[1] !== 15_000)
      return Reflect.apply(realSetTimeout, globalThis, args);
    const handle = Reflect.apply(fakeSetTimeout, globalThis, args);
    handles.add(handle);
    return handle;
  });
  vi.spyOn(globalThis, "clearTimeout").mockImplementation((handle) => {
    if (handles.has(handle as ReturnType<typeof setTimeout>))
      Reflect.apply(fakeClearTimeout, globalThis, [handle]);
    else Reflect.apply(realClearTimeout, globalThis, [handle]);
  });
  return { advance: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
}

async function fixture(
  adapter: "sqlite" | "indexeddb",
  now: () => number = Date.now,
) {
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const directory =
    adapter === "sqlite"
      ? mkdtempSync(join(tmpdir(), "local-replay-"))
      : undefined;
  if (directory)
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const factory = new IDBFactory();
  const connections: IDBDatabase[] = [];
  const open = factory.open.bind(factory);
  vi.spyOn(factory, "open").mockImplementation((name, version) => {
    const request = open(name, version);
    request.addEventListener("success", () => connections.push(request.result));
    return request;
  });
  let runtime: LocalDataRuntime;
  let storage: LocalDataStorage;
  let close = () => {};
  async function reopen() {
    runtime?.dispose();
    close();
    const sql = directory
      ? await createLocalSqliteFixture(join(directory, "client-data.sqlite"))
      : undefined;
    storage = sql?.storage ?? (await createIndexedDbLocalDataStorage(factory));
    const database = connections.at(-1);
    let closed = false;
    close = () => {
      if (closed) return;
      closed = true;
      if (sql) sql.close();
      else database!.close();
    };
    cleanup.push(close);
    runtime = new LocalDataRuntime(async () => storage, now);
    // Explicit flush drives replay; don't introduce preparation's 250ms timer.
    vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
    runtime.setAvailable(false);
    runtime.setScope(scopeA);
    await runtime.context();
    const owner = runtime;
    cleanup.push(() => owner.dispose());
  }
  await reopen();
  return {
    get runtime() {
      return runtime;
    },
    get storage() {
      return storage;
    },
    reopen,
    flush() {
      runtime.setAvailable(true);
      return runtime.flush();
    },
  };
}

const projection = (text: string) =>
  projectedRecord("library-items", "projection", { text });
const checkpoint = (snapshot: string): LocalCheckpoint => ({
  id: "replay-projection",
  recipe: 1,
  cursor: snapshot,
  coverage: "complete",
  snapshot,
  synchronizedAt: 1,
});
async function append(
  context: LocalReadContext,
  id: string,
  entityId = "same-entity",
  collection: LocalOperation["collection"] = "notes",
) {
  await context.commit({
    origin: "local",
    upserts: [projectedRecord(collection, entityId, { text: id })],
    operation: {
      id,
      command: "test.replay",
      collection,
      entityId,
      payload: { text: id, facts: { version: 1, indexes: [0, 2] } },
      basis: "immutable-basis",
    },
  });
}
const acknowledged = { status: "acknowledged" as const };

for (const adapter of ["sqlite", "indexeddb"] as const) {
  describe(`bounded command replay on ${adapter}`, () => {
    it("delivers a completion queued while another command is in flight without waiting for a new focus", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      const started = deferred(),
        release = deferred();
      const delivered: string[] = [];
      f.runtime.registerCommand({
        id: "test.replay",
        async execute(operation) {
          delivered.push(operation.id);
          if (operation.id === ids[0]) {
            started.resolve();
            await release.promise;
          }
          return acknowledged;
        },
      });
      await append(context, ids[0], "activity");
      const active = f.flush();
      await started.promise;
      await append(context, ids[1], "position");
      const pending = f.runtime.flush();
      release.resolve();
      await Promise.all([active, pending]);
      await vi.waitFor(async () =>
        expect(await f.storage.operations(scopeA, 10)).toEqual([]),
      );
      expect(delivered).toEqual([ids[0], ids[1]]);
    });

    it("drains a full offline batch with a final command on the next page", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      const execute = vi.fn().mockResolvedValue(acknowledged);
      f.runtime.registerCommand({ id: "test.replay", execute });
      for (let index = 0; index < 101; index++) {
        await append(
          context,
          `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        );
      }
      await f.flush();
      await vi.waitFor(async () =>
        expect(await f.storage.operations(scopeA, 10)).toEqual([]),
      );
      expect(execute).toHaveBeenCalledTimes(101);
    });

    it("retries a transient failure in a quiet foreground without requiring another flush", async () => {
      let now = 0;
      const f = await fixture(adapter, () => now);
      await append(await f.runtime.context(), ids[0]);
      const execute = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValue(acknowledged);
      f.runtime.registerCommand({ id: "test.replay", execute });
      vi.spyOn(Math, "random").mockReturnValue(0.5);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await f.flush();
      now = 1999;
      await vi.advanceTimersByTimeAsync(now);
      expect(execute).toHaveBeenCalledTimes(1);
      now++;
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(async () =>
        expect(await f.storage.operations(scopeA, 10)).toEqual([]),
      );
      expect(execute).toHaveBeenCalledTimes(2);
    });

    it("backs off failed intent across repeated flushes without blocking unrelated entities or losing order", async () => {
      let now = 0;
      vi.spyOn(Math, "random").mockReturnValue(0.5);
      const f = await fixture(adapter, () => now);
      const context = await f.runtime.context();
      await append(context, ids[0]);
      await append(context, ids[1]);
      await append(context, ids[2], "unrelated");
      const original = await f.storage.operations(scopeA, 100);
      const attempted: LocalOperation[] = [];
      let unavailable = true;
      f.runtime.registerCommand({
        id: "test.replay",
        execute: async (operation) => {
          attempted.push(operation);
          if (unavailable && operation.id === ids[0])
            throw new TypeError("Failed to fetch");
          return acknowledged;
        },
      });
      await f.flush();
      expect(attempted).toEqual([original[0], original[2]]);
      // Preparation, local edits and successful unrelated mutations all call
      // flush/refresh. None grants permission to retry the same failed intent.
      for (now = 250; now < 2000; now += 250) {
        f.runtime.requestRefresh();
        f.runtime.changed(["notes"]);
        await f.flush();
      }
      expect(attempted).toEqual([original[0], original[2]]);
      await f.flush(); // First retry at 2s, next delay grows to 4s.
      expect(attempted).toEqual([original[0], original[2], original[0]]);
      unavailable = false;
      now = 5999;
      await f.flush();
      expect(await f.storage.operations(scopeA, 100)).toEqual(
        original.slice(0, 2),
      );
      now = 6000;
      await f.flush();
      expect(attempted).toEqual([
        original[0],
        original[2],
        original[0],
        original[0],
        original[1],
      ]);
      expect(await f.storage.operations(scopeA, 100)).toEqual([]);
    });

    it("does not carry a failed command's cooldown across account admission", async () => {
      const f = await fixture(adapter, () => 0);
      await append(await f.runtime.context(), ids[0]);
      const original = await f.storage.operations(scopeA, 100);
      let unavailable = true;
      const scopes: string[] = [];
      f.runtime.registerCommand({
        id: "test.replay",
        execute: async (_operation, context) => {
          scopes.push(context.scope);
          if (unavailable) throw new Error("Unavailable");
          return acknowledged;
        },
      });
      await f.flush();
      await f.flush();
      expect(scopes).toEqual([scopeA]);
      f.runtime.setScope(scopeB);
      await append(await f.runtime.context(), ids[0]);
      unavailable = false;
      await f.flush();
      expect(scopes).toEqual([scopeA, scopeB]);
      expect(await f.storage.operations(scopeA, 100)).toEqual(original);
      f.runtime.setScope(scopeA);
      await f.runtime.context();
      await f.flush();
      expect(scopes).toEqual([scopeA, scopeB, scopeA]);
      expect(await f.storage.operations(scopeA, 100)).toEqual([]);
    });

    it("releases an abort-ignoring command, blocks only its entity, and retries unchanged after actual close/reopen", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      await append(context, ids[0]);
      await append(context, ids[1]);
      await append(context, ids[2], "unrelated");
      // Equal entity IDs in another collection are unrelated too.
      await append(context, ids[3], "same-entity", "study-results");
      const original = await f.storage.operations(scopeA, 100);
      const entered = deferred();
      const attempts: LocalOperation[] = [];
      let child!: LocalReadContext;
      f.runtime.registerCommand({
        id: "test.replay",
        execute: (operation, current) => {
          attempts.push(operation);
          if (operation.id === ids[0]) {
            child = current;
            entered.resolve();
            // Deliberately ignores abort and never settles, like a stalled fetch.
            return new Promise<Awaited<ReturnType<LocalCommand["execute"]>>>(
              () => {},
            );
          }
          return Promise.resolve(acknowledged);
        },
      });
      const clock = deadlineClock();
      const work = f.flush();
      expect(f.runtime.flush()).toBe(work);
      await entered.promise;
      expect(child.signal).not.toBe(context.signal);
      await clock.advance(14_999);
      expect(attempts).toEqual([original[0]]);
      expect(child.signal.aborted).toBe(false);
      expect(await f.storage.operations(scopeA, 100)).toEqual(original);
      await clock.advance(1);
      await work;
      expect(child.signal.aborted).toBe(true);
      expect(context.signal.aborted).toBe(false);
      expect(attempts).toEqual([original[0], original[2], original[3]]);
      expect(await f.storage.operations(scopeA, 100)).toEqual(
        original.slice(0, 2),
      );
      await f.reopen();
      expect(await f.storage.operations(scopeA, 100)).toEqual(
        original.slice(0, 2),
      );
      const retried: LocalOperation[] = [];
      f.runtime.registerCommand({
        id: "test.replay",
        execute: async (operation) => {
          retried.push(operation);
          return {
            ...acknowledged,
            records: [
              projectedRecord("notes", operation.entityId, {
                text: operation.id,
              }),
            ],
          };
        },
      });
      await f.flush();
      expect(retried).toEqual(original.slice(0, 2));
      expect(await f.storage.operations(scopeA, 100)).toEqual([]);
      expect(
        (
          await (
            await f.runtime.context()
          ).query({ collection: "notes", ids: ["same-entity"], limit: 1 })
        ).records[0].value,
      ).toEqual({ text: ids[1] });
    });

    it("refuses late query/checkpoint/commit and a late receipt without overwriting newer projection state", async () => {
      const f = await fixture(adapter);
      const context = await f.runtime.context();
      await append(context, ids[0]);
      await append(context, ids[1], "unrelated");
      const original = (await f.storage.operations(scopeA, 100))[0];
      const response = deferred();
      const entered = deferred();
      let execution!: ReturnType<LocalCommand["execute"]>;
      let lateResults: PromiseSettledResult<unknown>[] = [];
      f.runtime.registerCommand({
        id: "test.replay",
        execute: (operation, child) => {
          if (operation.id !== ids[0]) return Promise.resolve(acknowledged);
          execution = (async () => {
            entered.resolve();
            await response.promise;
            lateResults = await Promise.allSettled([
              child.query({ collection: "library-items", limit: 1 }),
              child.checkpoint("replay-projection"),
              child.commit({
                origin: "remote",
                upserts: [projection("late-context")],
                checkpoint: checkpoint("late-context"),
              }),
            ]);
            return {
              ...acknowledged,
              records: [projection("late-response")],
              checkpoint: checkpoint("late-response"),
            };
          })();
          return execution;
        },
      });
      const clock = deadlineClock();
      const work = f.flush();
      await entered.promise;
      await clock.advance(15_000);
      await work;
      await context.commit({
        origin: "remote",
        upserts: [projection("newer")],
        checkpoint: checkpoint("newer"),
      });
      // Call-through spies prove that cancelled contexts cannot even start SQL/IDB.
      const reads = vi.spyOn(f.storage, "query");
      const checkpoints = vi.spyOn(f.storage, "checkpoint");
      const commits = vi.spyOn(f.storage, "apply");
      response.resolve();
      await execution;
      expect(lateResults).toEqual(
        Array.from({ length: 3 }, () => ({
          status: "rejected",
          reason: expect.objectContaining({ code: "retired" }),
        })),
      );
      expect(reads).not.toHaveBeenCalled();
      expect(checkpoints).not.toHaveBeenCalled();
      expect(commits).not.toHaveBeenCalled();
      expect(await f.storage.operations(scopeA, 100)).toEqual([original]);
      expect(
        (await context.query({ collection: "library-items", limit: 1 }))
          .records[0].value,
      ).toEqual({ text: "newer" });
      expect(await context.checkpoint("replay-projection")).toEqual(
        checkpoint("newer"),
      );
      await f.reopen();
      expect(await f.storage.operations(scopeA, 100)).toEqual([original]);
      expect(
        await (await f.runtime.context()).checkpoint("replay-projection"),
      ).toEqual(checkpoint("newer"));
    });

    it.each(["query", "checkpoint", "commit"] as const)(
      "fences %s after real adapter completion when the execute deadline wins",
      async (method) => {
        const f = await fixture(adapter);
        const context = await f.runtime.context();
        await append(context, ids[0]);
        const original = await f.storage.operations(scopeA, 100);
        const entered = deferred();
        const completion = deferred();
        cleanup.push(() => completion.resolve());
        // Hold only delivery of the actual adapter result, never replace storage.
        if (method === "query") {
          const query = f.storage.query.bind(f.storage);
          vi.spyOn(f.storage, "query").mockImplementationOnce(
            async (...args) => {
              const result = await query(...args);
              entered.resolve();
              await completion.promise;
              return result;
            },
          );
        } else if (method === "checkpoint") {
          const read = f.storage.checkpoint.bind(f.storage);
          vi.spyOn(f.storage, "checkpoint").mockImplementationOnce(
            async (...args) => {
              const result = await read(...args);
              entered.resolve();
              await completion.promise;
              return result;
            },
          );
        } else {
          const apply = f.storage.apply.bind(f.storage);
          vi.spyOn(f.storage, "apply").mockImplementationOnce(
            async (...args) => {
              const result = await apply(...args);
              entered.resolve();
              await completion.promise;
              return result;
            },
          );
        }
        let execution!: ReturnType<LocalCommand["execute"]>;
        f.runtime.registerCommand({
          id: "test.replay",
          execute: (_operation, child) => {
            execution = (async () => {
              if (method === "query")
                await child.query({ collection: "notes", limit: 1 });
              else if (method === "checkpoint")
                await child.checkpoint("replay-projection");
              else
                await child.commit({
                  origin: "remote",
                  upserts: [projection("already-committed")],
                  checkpoint: checkpoint("already-committed"),
                });
              return acknowledged;
            })();
            return execution;
          },
        });
        const clock = deadlineClock();
        const work = f.flush();
        await entered.promise;
        const refused = expect(execution).rejects.toMatchObject({
          code: "retired",
        });
        await clock.advance(15_000);
        await work;
        expect(await f.storage.operations(scopeA, 100)).toEqual(original);
        if (method === "commit") {
          // An accepted transaction did commit atomically; cancellation isn't rollback.
          expect(await context.checkpoint("replay-projection")).toEqual(
            checkpoint("already-committed"),
          );
          expect(
            (await context.query({ collection: "library-items", limit: 1 }))
              .records[0].value,
          ).toEqual({ text: "already-committed" });
          await context.commit({
            origin: "remote",
            upserts: [projection("newer")],
            checkpoint: checkpoint("newer"),
          });
        }
        completion.resolve();
        await refused;
        expect(await f.storage.operations(scopeA, 100)).toEqual(original);
        if (method === "commit")
          expect(await context.checkpoint("replay-projection")).toEqual(
            checkpoint("newer"),
          );
      },
    );

    it("releases the replay owner on parent retirement across A-to-B-to-A without waiting for the old command", async () => {
      const f = await fixture(adapter);
      const oldContext = await f.runtime.context();
      await append(oldContext, ids[0]);
      const original = await f.storage.operations(scopeA, 100);
      const oldAdmission = f.runtime.getAdmission()!;
      const entered = deferred();
      let child!: LocalReadContext;
      let stalled = false;
      const attempts: string[] = [];
      f.runtime.registerCommand({
        id: "test.replay",
        execute: (operation, current) => {
          attempts.push(`${current.scope}:${operation.id}`);
          if (!stalled) {
            stalled = true;
            child = current;
            entered.resolve();
            return new Promise<Awaited<ReturnType<LocalCommand["execute"]>>>(
              () => {},
            );
          }
          return Promise.resolve(acknowledged);
        },
      });
      const clock = deadlineClock();
      const oldWork = f.flush();
      await entered.promise;
      f.runtime.setScope(scopeB);
      const other = await f.runtime.context();
      // No clock advance: parent abort must race an abort-ignoring promise.
      await oldWork;
      expect(child.signal.aborted).toBe(true);
      await append(other, ids[1]);
      await f.flush();
      expect(await f.storage.operations(scopeB, 100)).toEqual([]);
      f.runtime.setScope(scopeA);
      const current = await f.runtime.context();
      expect(f.runtime.getAdmission()!.epoch).toBeGreaterThan(
        oldAdmission.epoch,
      );
      expect(await f.storage.operations(scopeA, 100)).toEqual(original);
      const queries = vi.spyOn(f.storage, "query");
      await expect(
        child.query({ collection: "notes", limit: 1 }),
      ).rejects.toMatchObject({ code: "retired" });
      expect(queries).not.toHaveBeenCalled();
      await f.flush();
      expect(attempts).toEqual([
        `${scopeA}:${ids[0]}`,
        `${scopeB}:${ids[1]}`,
        `${scopeA}:${ids[0]}`,
      ]);
      expect(await f.storage.operations(scopeA, 100)).toEqual([]);
      expect(current.signal.aborted).toBe(false);
      await clock.advance(15_000);
      expect(await f.storage.operations(scopeA, 100)).toEqual([]);
    });

    it("releases dispose's parent abort and refuses late restriction/receipt in a new owner", async () => {
      const f = await fixture(adapter);
      await append(await f.runtime.context(), ids[0]);
      const original = await f.storage.operations(scopeA, 100);
      const entered = deferred();
      const response = deferred<Awaited<ReturnType<LocalCommand["execute"]>>>();
      let child!: LocalReadContext;
      f.runtime.registerCommand({
        id: "test.replay",
        execute: (_operation, current) => {
          child = current;
          entered.resolve();
          return response.promise;
        },
      });
      deadlineClock();
      const owner = f.runtime;
      const work = f.flush();
      await entered.promise;
      owner.dispose();
      await work;
      expect(child.signal.aborted).toBe(true);
      await f.reopen();
      const quarantine = vi.spyOn(f.storage, "quarantine");
      response.resolve({ status: "restricted" });
      await response.promise;
      await expect(
        child.commit({ origin: "remote", upserts: [projection("late")] }),
      ).rejects.toMatchObject({ code: "retired" });
      expect(quarantine).not.toHaveBeenCalled();
      expect(await f.storage.operations(scopeA, 100)).toEqual(original);
      f.runtime.registerCommand({
        id: "test.replay",
        execute: async () => acknowledged,
      });
      await f.flush();
      expect(await f.storage.operations(scopeA, 100)).toEqual([]);
    });

    it.each(["conflict", "restricted"] as const)(
      "keeps %s quarantines and same-entity ordering across reopen",
      async (status) => {
        const f = await fixture(adapter);
        const context = await f.runtime.context();
        await append(context, ids[0]);
        await append(context, ids[1]);
        await append(context, ids[2], "unrelated");
        const attempts: string[] = [];
        const command: LocalCommand = {
          id: "test.replay",
          execute: async (operation) => {
            attempts.push(operation.id);
            return operation.id === ids[0] ? { status } : acknowledged;
          },
        };
        f.runtime.registerCommand(command);
        const quarantine = vi.spyOn(f.storage, "quarantine");
        await f.flush();
        expect(quarantine).toHaveBeenCalledExactlyOnceWith(
          scopeA,
          ids[0],
          status,
        );
        expect(attempts).toEqual([ids[0], ids[2]]);
        expect(await f.storage.operations(scopeA, 100)).toEqual([]);
        await f.reopen();
        f.runtime.registerCommand(command);
        await f.flush();
        expect(attempts).toEqual([ids[0], ids[2]]);
        const saved = await (
          await f.runtime.context()
        ).query({ collection: "notes", ids: ["same-entity"], limit: 1 });
        expect(saved.records[0]).toMatchObject({
          value: { text: ids[1] },
          pendingOperation: ids[1],
        });
      },
    );
  });
}

// The native seam retains its serial slot through actual COMMIT, not through the
// command's JS deadline. This driver uses real file-backed SQLite statements.
async function gatedSqlite() {
  const directory = mkdtempSync(join(tmpdir(), "local-replay-native-"));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, "client-data.sqlite");
  const database = new DatabaseSync(filename);
  database.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL");
  let tail: Promise<unknown> = Promise.resolve();
  let gate: (() => Promise<void>) | undefined;
  let active = 0,
    maximumActive = 0;
  const sql: CacheSqlConnection = {
    async run(query, values = []) {
      database.prepare(query).run(...values);
    },
    async all<T>(query: string, values = []) {
      return database.prepare(query).all(...values) as T[];
    },
  };
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const result = tail.catch(() => undefined).then(work);
    tail = result;
    return result;
  };
  const storage = await createSqliteLocalDataStorage({
    run: (query, values) => serial(() => sql.run(query, values)),
    all: <T>(
      query: string,
      values?: Parameters<CacheSqlConnection["all"]>[1],
    ) => serial(() => sql.all<T>(query, values)),
    transaction: (work) =>
      serial(async () => {
        active++;
        maximumActive = Math.max(maximumActive, active);
        database.exec("BEGIN IMMEDIATE");
        try {
          const result = await work(sql);
          const hold = gate;
          gate = undefined;
          if (hold) await hold();
          database.exec("COMMIT");
          return result;
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        } finally {
          active--;
        }
      }),
  });
  cleanup.push(async () => {
    await tail;
    database.close();
  });
  const runtime = new LocalDataRuntime(async () => storage);
  vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
  runtime.setAvailable(false);
  runtime.setScope(scopeA);
  await runtime.context();
  cleanup.push(() => runtime.dispose());
  return {
    runtime,
    storage,
    filename,
    hold(work: () => Promise<void>) {
      gate = work;
    },
    get maximumActive() {
      return maximumActive;
    },
    async flush() {
      runtime.setAvailable(true);
      await runtime.flush();
    },
  };
}

describe("replay deadline versus serialized native durability", () => {
  it.each(["execute-commit", "receipt-commit"] as const)(
    "does not cancel or overlap an already-started %s transaction",
    async (phase) => {
      const f = await gatedSqlite();
      const context = await f.runtime.context();
      await append(context, ids[0]);
      await append(context, ids[1], "unrelated");
      const original = await f.storage.operations(scopeA, 100);
      const entered = deferred(),
        completion = deferred();
      // Even a failed assertion must let accepted native work finish before close.
      cleanup.push(() => completion.resolve());
      f.hold(async () => {
        entered.resolve();
        await completion.promise;
      });
      let execution!: ReturnType<LocalCommand["execute"]>;
      let peerRan = false;
      const batch: LocalBatch = {
        origin: "remote",
        upserts: [projection("atomic")],
        checkpoint: checkpoint("atomic"),
      };
      f.runtime.registerCommand({
        id: "test.replay",
        execute: (operation, child) => {
          if (operation.id !== ids[0]) {
            peerRan = true;
            return Promise.resolve(acknowledged);
          }
          execution = (async () => {
            if (phase === "execute-commit") await child.commit(batch);
            return {
              ...acknowledged,
              records: batch.upserts,
              checkpoint: batch.checkpoint,
            };
          })();
          return execution;
        },
      });
      const clock = deadlineClock();
      let settled = false;
      const work = f.flush().then(() => {
        settled = true;
      });
      await entered.promise;
      const refused =
        phase === "execute-commit"
          ? expect(execution).rejects.toMatchObject({ code: "retired" })
          : undefined;
      await clock.advance(15_000);
      // A timed execute can move to another entity, but its ACK queues behind the
      // real native transaction. A timely execute's outer ACK has no request timer.
      expect(peerRan).toBe(phase === "execute-commit");
      expect(settled).toBe(false);
      const observer = new DatabaseSync(f.filename, { readOnly: true });
      try {
        expect(
          observer.prepare("SELECT * FROM local_checkpoints").all(),
        ).toEqual([]);
        expect(
          observer
            .prepare(
              "SELECT * FROM local_records WHERE collection = 'library-items'",
            )
            .all(),
        ).toEqual([]);
      } finally {
        observer.close();
      }
      completion.resolve();
      await refused;
      await work;
      expect(f.maximumActive).toBe(1);
      expect(await context.checkpoint("replay-projection")).toEqual(
        checkpoint("atomic"),
      );
      expect(
        (await context.query({ collection: "library-items", limit: 1 }))
          .records[0].value,
      ).toEqual({ text: "atomic" });
      expect(await f.storage.operations(scopeA, 100)).toEqual(
        phase === "execute-commit" ? [original[0]] : [],
      );
    },
  );
});
