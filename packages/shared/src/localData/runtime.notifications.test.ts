import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCacheScope } from "../clientCache/identity";
import type { LocalChange, LocalDataStorage } from "./contracts";
import { createIndexedDbLocalDataStorage } from "./indexedDbStorage";
import { projectedRecord } from "./records";
import { LocalDataRuntime } from "./runtime";
import { createLocalSqliteFixture } from "./testing/sqliteFixture";

const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function fixture(
  adapter: "sqlite" | "indexeddb",
  subscribed = true,
  peersOnly = false,
) {
  let storage: LocalDataStorage;
  if (adapter === "sqlite") {
    const sql = await createLocalSqliteFixture();
    cleanup.push(sql.close);
    storage = sql.storage;
  } else {
    vi.stubGlobal("BroadcastChannel", undefined);
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    const factory = new IDBFactory(),
      open = factory.open.bind(factory);
    vi.spyOn(factory, "open").mockImplementation((name, version) => {
      const request = open(name, version);
      request.addEventListener("success", () => {
        const db = request.result;
        cleanup.push(() => db.close());
      });
      return request;
    });
    storage = await createIndexedDbLocalDataStorage(factory);
  }
  if (!subscribed) storage = { ...storage, subscribe: undefined };
  if (peersOnly)
    storage = {
      ...storage,
      publishesOwnCommits: undefined,
      subscribe: () => () => undefined,
    };
  const runtime = new LocalDataRuntime(async () => storage);
  vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
  runtime.setScope(createCacheScope("https://notifications.test", "alice"));
  const context = await runtime.context();
  cleanup.push(() => runtime.dispose());
  const changes: LocalChange[] = [];
  runtime.subscribe((change) => {
    if (change?.kind === "commit") changes.push(change);
  });
  return { runtime, context, storage, changes };
}
for (const adapter of ["sqlite", "indexeddb"] as const)
  describe(`commit notifications on ${adapter}`, () => {
    it.each([true, false])(
      "delivers one committed batch with subscription=%s",
      async (subscribed) => {
        const { context, changes } = await fixture(adapter, subscribed);
        await context.commit({
          origin: "remote",
          upserts: [projectedRecord("resource-snapshots", "one", 1)],
        });
        expect(changes).toHaveLength(1);
        expect(changes[0].collections).toEqual(["resource-snapshots"]);
      },
    );
    it("still publishes the caller's commit when a subscription delivers only IPC peers", async () => {
      const { context, changes } = await fixture(adapter, true, true);
      await context.commit({
        origin: "remote",
        upserts: [projectedRecord("resource-snapshots", "one", 1)],
      });
      expect(changes).toHaveLength(1);
    });
    it("preserves checkpoint-only publication identity and external storage changes", async () => {
      const { context, storage, changes } = await fixture(adapter);
      const checkpoint = {
        id: "statistics:active:UTC",
        recipe: 1,
        cursor: { id: "snapshot" },
        coverage: "complete" as const,
        snapshot: "snapshot",
        synchronizedAt: 1,
      };
      await context.commit({ origin: "remote", checkpoint });
      expect(changes).toHaveLength(1);
      expect(changes[0]).toMatchObject({
        collections: [],
        checkpoints: [checkpoint.id],
      });
      await storage.apply(
        context.scope,
        await storage.generation(context.scope),
        {
          origin: "local",
          upserts: [projectedRecord("notes", "external", { text: "fixture" })],
        },
      );
      expect(changes).toHaveLength(2);
      expect(changes[1].collections).toEqual(["notes"]);
    });
  });
