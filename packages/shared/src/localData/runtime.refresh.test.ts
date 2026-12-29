import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCacheScope } from "../clientCache/identity";
import type {
  LocalDataStorage,
  LocalReadContext,
  LocalResource,
} from "./contracts";
import { createIndexedDbLocalDataStorage } from "./indexedDbStorage";
import { projectedRecord, readRecord } from "./records";
import { LocalDataRuntime } from "./runtime";
import { createLocalSqliteFixture } from "./testing/sqliteFixture";

const scopeA = createCacheScope("https://refresh-handoff.test", "Account-A");
const scopeB = createCacheScope("https://refresh-handoff.test", "Account-B");
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function fixture(adapter: "sqlite" | "indexeddb") {
  let storage: LocalDataStorage;
  if (adapter === "sqlite") {
    const sql = await createLocalSqliteFixture();
    cleanup.push(sql.close);
    storage = sql.storage;
  } else {
    vi.stubGlobal("BroadcastChannel", undefined);
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    const factory = new IDBFactory();
    const open = factory.open.bind(factory);
    vi.spyOn(factory, "open").mockImplementation((name, version) => {
      const request = open(name, version);
      request.addEventListener("success", () => {
        const connection = request.result;
        cleanup.push(() => connection.close());
      });
      return request;
    });
    storage = await createIndexedDbLocalDataStorage(factory);
  }
  const runtime = new LocalDataRuntime(async () => storage);
  const wake = vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
  cleanup.push(() => runtime.dispose());
  runtime.setScope(scopeA);
  return { runtime, wake, context: await runtime.context() };
}

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function publish(context: LocalReadContext, version: number) {
  await context.commit({
    origin: "remote",
    upserts: [
      projectedRecord("resource-snapshots", "refresh-handoff", { version }),
    ],
  });
}

function resourceFor(
  synchronize: (context: LocalReadContext) => Promise<void>,
): LocalResource<{ version: number }> {
  return {
    feature: "navigation",
    id: "refresh-handoff",
    collections: ["resource-snapshots"],
    async read(context) {
      const row = await readRecord(
        context,
        "resource-snapshots",
        "refresh-handoff",
      );
      return {
        data: row?.value as { version: number } | undefined,
        complete: Boolean(row),
      };
    },
    synchronize: vi.fn(synchronize),
  };
}

describe.each(["sqlite", "indexeddb"] as const)(
  "refresh invalidation on real %s storage",
  (adapter) => {
    it.each([false, true])(
      "coalesces post-publication invalidation without changing explicit authority (%s)",
      async (force) => {
        const { runtime, context } = await fixture(adapter);
        const committed = barrier(),
          settle = barrier();
        let calls = 0;
        const resource = resourceFor(async (context) => {
          await publish(context, ++calls);
          if (calls === 1) {
            committed.release();
            await settle.promise;
          }
        });
        const initial = runtime.synchronize(resource);
        await committed.promise;
        expect((await resource.read(context)).data).toEqual({ version: 1 });
        runtime.requestRefresh();
        const first = runtime.synchronize(resource, force);
        const second = runtime.synchronize(resource, force);
        expect(calls).toBe(1);
        settle.release();
        await Promise.all([initial, first, second]);
        expect(calls).toBe(2);
        expect((await resource.read(context)).data).toEqual({ version: 2 });
        expect(resource.synchronize).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({ scope: scopeA, refreshRequested: force }),
        );
        await runtime.synchronize(resource);
        expect(calls).toBe(2);
      },
    );

    it("does not let asynchronous completion validation swallow an invalidation", async () => {
      const { runtime, context } = await fixture(adapter);
      const validating = barrier(),
        validation = barrier();
      let calls = 0,
        validations = 0;
      const resource = resourceFor(async (context) => {
        await publish(context, ++calls);
      });
      resource.isSynchronizationComplete = async () => {
        if (++validations === 1) {
          validating.release();
          await validation.promise;
        }
        return true;
      };
      await runtime.synchronize(resource);
      const shared = runtime.synchronize(resource);
      await validating.promise;
      runtime.requestRefresh();
      validation.release();
      await shared;
      expect(calls).toBe(2);
      expect((await resource.read(context)).data).toEqual({ version: 2 });
    });

    it("never continues a rejected flight, preserving backoff and an explicit retry", async () => {
      const { runtime, context } = await fixture(adapter);
      const committed = barrier(),
        settle = barrier();
      const failure = new Error("controlled transport failure");
      let calls = 0;
      const resource = resourceFor(async (context) => {
        await publish(context, ++calls);
        if (calls === 1) {
          committed.release();
          await settle.promise;
          throw failure;
        }
      });
      const initial = runtime.synchronize(resource);
      await committed.promise;
      runtime.requestRefresh();
      const outcomes = Promise.allSettled([
        initial,
        runtime.synchronize(resource),
        runtime.synchronize(resource),
      ]);
      settle.release();
      expect(await outcomes).toEqual([
        { status: "rejected", reason: failure },
        { status: "rejected", reason: failure },
        { status: "rejected", reason: failure },
      ]);
      expect(runtime.refreshState(resource.id)).toBe("failed");
      await runtime.synchronize(resource);
      expect(calls).toBe(1);
      expect((await resource.read(context)).data).toEqual({ version: 1 });
      await runtime.synchronize(resource, true);
      expect(calls).toBe(2);
      expect((await resource.read(context)).data).toEqual({ version: 2 });
    });

    it("does not enqueue an old caller after an account ABA switch", async () => {
      const { runtime } = await fixture(adapter);
      const committed = barrier(),
        settle = barrier();
      let calls = 0;
      const resource = resourceFor(async (context) => {
        await publish(context, ++calls);
        committed.release();
        await settle.promise;
      });
      const initial = runtime.synchronize(resource);
      await committed.promise;
      runtime.requestRefresh();
      const outcome = runtime.synchronize(resource).catch((error) => error);
      runtime.setScope(scopeB);
      await runtime.context();
      runtime.setScope(scopeA);
      const current = await runtime.context();
      settle.release();
      await initial;
      expect(await outcome).toMatchObject({ code: "retired" });
      expect(calls).toBe(1);
      expect((await resource.read(current)).data).toEqual({ version: 1 });
    });

    it("defers the continuation when reachability disappears", async () => {
      const { runtime, context } = await fixture(adapter);
      const committed = barrier(),
        settle = barrier();
      let calls = 0;
      const resource = resourceFor(async (context) => {
        await publish(context, ++calls);
        if (calls === 1) {
          committed.release();
          await settle.promise;
        }
      });
      const initial = runtime.synchronize(resource);
      await committed.promise;
      runtime.requestRefresh();
      const shared = runtime.synchronize(resource);
      runtime.setAvailable(false);
      settle.release();
      await Promise.all([initial, shared]);
      expect(calls).toBe(1);
      expect(runtime.refreshState(resource.id)).toBe("deferred");
      expect((await resource.read(context)).data).toEqual({ version: 1 });
      runtime.setAvailable(true);
      await runtime.synchronize(resource);
      expect(calls).toBe(2);
    });

    it("hands an invalidated in-flight recipe to one promptly scheduled fresh read", async () => {
      const { runtime, wake, context } = await fixture(adapter);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      wake.mockRestore();
      const committed = barrier(),
        settle = barrier();
      const firstFinished = barrier(),
        secondFinished = barrier();
      let calls = 0;
      const resource = resourceFor(async (context) => {
        await publish(context, ++calls);
        if (calls === 1) {
          committed.release();
          await settle.promise;
        }
      });
      runtime.registerRecipe({
        id: "refresh-handoff:recipe",
        feature: "navigation",
        kind: "metadata",
        async run() {
          await runtime.synchronize(resource);
          if (calls === 1) firstFinished.release();
          else secondFinished.release();
          return false;
        },
      });
      await vi.advanceTimersByTimeAsync(250);
      await committed.promise;
      runtime.requestRefresh();
      await vi.advanceTimersByTimeAsync(250);
      expect(calls).toBe(1);
      settle.release();
      await firstFinished.promise;
      await vi.advanceTimersByTimeAsync(250);
      await secondFinished.promise;
      expect(calls).toBe(2);
      expect((await resource.read(context)).data).toEqual({ version: 2 });
      await vi.advanceTimersByTimeAsync(5000);
      expect(calls).toBe(2);
    });

    it("finishes local cleanup offline and promptly resumes remote work on reconnect", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const { runtime, wake } = await fixture(adapter);
      wake.mockRestore();
      runtime.setAvailable(false, true);
      const remote = vi.fn(async () => false);
      let batches = 0;
      runtime.registerRecipe({
        id: "remote",
        feature: "navigation",
        kind: "metadata",
        run: remote,
      });
      runtime.registerRecipe({
        id: "cleanup",
        feature: "navigation",
        kind: "metadata",
        localOnly: true,
        run: async () => ++batches < 3,
      });
      await vi.advanceTimersByTimeAsync(250);
      expect(batches).toBe(1);
      await vi.advanceTimersByTimeAsync(2750);
      expect(batches).toBe(3);
      expect(remote).not.toHaveBeenCalled();
      expect(runtime.canSynchronize()).toBe(false);

      // Completed local work has a distant due timer; reconnect must bring
      // newly eligible remote preparation forward, not wait for that timer.
      runtime.setAvailable(true);
      await vi.advanceTimersByTimeAsync(250);
      expect(remote).toHaveBeenCalledOnce();
      expect(runtime.canSynchronize()).toBe(true);
    });

    it("keeps sync online but waits for the last call to release network preparation", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const { runtime, wake } = await fixture(adapter);
      wake.mockRestore();
      const prepare = vi.fn(async () => false);
      runtime.registerRecipe({
        id: "covers",
        feature: "navigation",
        kind: "asset",
        run: prepare,
      });
      const first = runtime.deferNetworkPreparation();
      const second = runtime.deferNetworkPreparation();
      first();
      first();
      await vi.advanceTimersByTimeAsync(1000);
      expect(runtime.canSynchronize()).toBe(true);
      expect(prepare).not.toHaveBeenCalled();

      second();
      await vi.advanceTimersByTimeAsync(250);
      expect(prepare).toHaveBeenCalledOnce();
    });

    it("honors a recipe cooldown while continuing pages promptly and waking for accepted mutations", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const { runtime, wake } = await fixture(adapter);
      wake.mockRestore();
      const pageFinished = [barrier(), barrier(), barrier()];
      let calls = 0;
      runtime.registerRecipe({
        id: "statistics:history",
        feature: "statistics",
        kind: "metadata",
        refreshMs: 30 * 60_000,
        async run() {
          pageFinished[calls].release();
          return ++calls === 1;
        },
      });
      await vi.advanceTimersByTimeAsync(250);
      await pageFinished[0].promise;
      await vi.advanceTimersByTimeAsync(1500);
      await pageFinished[1].promise;
      expect(calls).toBe(2);
      await vi.advanceTimersByTimeAsync(6 * 60_000);
      expect(calls).toBe(2);
      runtime.requestRefresh(["statistics"]);
      await vi.advanceTimersByTimeAsync(250);
      await pageFinished[2].promise;
      expect(calls).toBe(3);
    });

    it("services every due peer promptly instead of leaving the next resource behind an idle timer", async () => {
      const { runtime, wake, context } = await fixture(adapter);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      wake.mockRestore();
      const firstFinished = barrier(),
        peerFinished = barrier(),
        refreshed = barrier();
      let calls = 0;
      const continued = resourceFor(async (context) => {
        await publish(context, ++calls);
      });
      const summary = {
        ...resourceFor(async () => undefined),
        id: "refresh-handoff:peer",
      };
      runtime.registerRecipe({
        id: continued.id,
        feature: "navigation",
        kind: "metadata",
        async run() {
          await runtime.synchronize(continued);
          if (calls === 1) firstFinished.release();
          else refreshed.release();
          return false;
        },
      });
      runtime.registerRecipe({
        id: summary.id,
        feature: "navigation",
        kind: "metadata",
        async run() {
          await runtime.synchronize(summary);
          peerFinished.release();
          return false;
        },
      });
      await vi.advanceTimersByTimeAsync(250);
      await firstFinished.promise;
      // Round-robin now puts Summary before Continue, exactly as Home can be
      // ordered when initial rendering lasts beyond the first preparation tick.
      runtime.requestRefresh();
      await vi.advanceTimersByTimeAsync(250);
      await peerFinished.promise;
      await vi.advanceTimersByTimeAsync(500);
      expect(calls).toBe(2);
      await refreshed.promise;
      expect((await continued.read(context)).data).toEqual({ version: 2 });
      expect(summary.synchronize).toHaveBeenCalledOnce();
    });

    it("brings an idle preparation timer forward after an accepted mutation", async () => {
      const { runtime, wake, context } = await fixture(adapter);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      wake.mockRestore();
      const firstFinished = barrier(),
        secondFinished = barrier();
      let calls = 0;
      const resource = resourceFor(async (context) => {
        await publish(context, ++calls);
      });
      runtime.registerRecipe({
        id: "refresh-handoff:recipe",
        feature: "navigation",
        kind: "metadata",
        async run() {
          await runtime.synchronize(resource);
          if (calls === 1) firstFinished.release();
          else secondFinished.release();
          return false;
        },
      });
      await vi.advanceTimersByTimeAsync(250);
      await firstFinished.promise;
      runtime.requestRefresh();
      await vi.advanceTimersByTimeAsync(249);
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await secondFinished.promise;
      expect(calls).toBe(2);
      expect((await resource.read(context)).data).toEqual({ version: 2 });
    });
  },
);
