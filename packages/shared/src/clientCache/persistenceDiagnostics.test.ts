import { afterEach, expect, it, vi } from "vitest";
import { ClientReadCache } from "./clientReadCache";
import { createClientCacheDiagnostics } from "./diagnostics";
import { createMemoryCacheStorage } from "./memoryStorage";
import { createCacheKey } from "./identity";
import { CacheReadError } from "./errors";
import { CacheStorageNotStartedError } from "./storageDeadline";
import type {
  CachePersistenceObservation,
  CacheResource,
  ClientCacheStorage,
} from "./types";

const resource: CacheResource<string> = {
  domain: "navigation",
  diagnosticFamily: "home-summary",
  representation: "v1",
  id: "private-resource",
  validate: (value): value is string => typeof value === "string",
  fetch: async () => ({ status: "modified", data: "private-content" }),
};
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const flush = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
afterEach(() => vi.useRealTimers());
function setup(storage: ClientCacheStorage) {
  const diagnostics = createClientCacheDiagnostics();
  diagnostics.enablePersistenceTrace();
  const cache = new ClientReadCache(storage, { diagnostics });
  cache.setScope("private-account");
  return {
    cache,
    diagnostics,
    phases: () => diagnostics.persistenceSnapshot().events.map((e) => e.phase),
  };
}

it("is opt-in, bounded, detached and projects only fixed dimensions", () => {
  const diagnostics = createClientCacheDiagnostics();
  const event: CachePersistenceObservation = {
    operation: 1,
    family: "continue",
    phase: "candidate",
    elapsedMs: 1,
  };
  diagnostics.persistence(event);
  expect(diagnostics.persistenceSnapshot().events).toEqual([]);
  diagnostics.enablePersistenceTrace();
  for (let i = 0; i < 300; i++)
    diagnostics.persistence({
      ...event,
      secret: "private-token",
    } as CachePersistenceObservation);
  for (const bad of [
    { family: "private-key" },
    { phase: "__proto__" },
    { elapsedMs: NaN },
    { operation: Infinity },
  ])
    diagnostics.persistence({
      ...event,
      ...bad,
    } as CachePersistenceObservation);
  const snapshot = diagnostics.persistenceSnapshot();
  expect(snapshot.events).toHaveLength(256);
  expect(snapshot.dropped).toBe(44);
  expect(snapshot.counts.continue).toEqual({ candidate: 300 });
  snapshot.events[0].operation = 90;
  snapshot.counts.continue!.candidate = 0;
  expect(diagnostics.persistenceSnapshot().events[0].operation).toBe(1);
  expect(diagnostics.persistenceSnapshot().counts.continue!.candidate).toBe(
    300,
  );
  expect(JSON.stringify(snapshot)).not.toMatch(/private-|__proto__/);
  diagnostics.enablePersistenceTrace(false);
  expect(diagnostics.persistenceSnapshot().events).toEqual([]);
});

it("accounts for outstanding candidates until the original storage read completes", async () => {
  vi.useFakeTimers();
  const base = createMemoryCacheStorage();
  const gate = deferred<void>();
  const { cache, diagnostics, phases } = setup({
    ...base,
    read: async (...args) => {
      await gate.promise;
      return base.read(...args);
    },
  });
  const result = cache.read(resource);
  await vi.advanceTimersByTimeAsync(100);
  expect((await result).source).toBe("network");
  await vi.advanceTimersByTimeAsync(1900);
  expect(phases()).toContain("candidate");
  expect(phases()).not.toContain("generation-unavailable");
  expect(phases()).not.toContain("stored");
  gate.resolve();
  await flush();
  expect(phases()).toContain("restore-late-completed");
  expect(phases()).toContain("stored");
  expect(
    (await base.read("private-account", createCacheKey(resource), Date.now()))
      .entry,
  ).not.toBeNull();
  expect(JSON.stringify(diagnostics.persistenceSnapshot())).not.toMatch(
    /private-/,
  );
  cache.dispose();
});

it("does not repair healthy records just because a commit acknowledgement exceeds the wait budget", async () => {
  vi.useFakeTimers();
  const base = createMemoryCacheStorage();
  const ack = deferred<void>();
  const { cache, phases } = setup({
    ...base,
    commit: async (...args) => {
      const committed = await base.commit(...args);
      await ack.promise;
      return committed;
    },
  });
  await cache.read(resource);
  await flush();
  expect(
    (await base.read("private-account", createCacheKey(resource), Date.now()))
      .entry,
  ).not.toBeNull();
  await vi.advanceTimersByTimeAsync(2000);
  expect(phases()).toContain("commit-deadline");
  expect(phases()).not.toContain("repair-start");
  expect(
    (await base.read("private-account", createCacheKey(resource), Date.now()))
      .entry,
  ).not.toBeNull();
  ack.resolve();
  await flush();
  expect(phases()).toContain("commit-late-completed");
  expect(phases()).toContain("stored");
  cache.dispose();
});

it.each(["persist", "clear", "account", "newer"] as const)(
  "keeps the original generation continuation after the display deadline: %s",
  async (action) => {
    vi.useFakeTimers();
    const base = createMemoryCacheStorage();
    const gate = deferred<void>();
    let first = true;
    const { cache, phases } = setup({
      ...base,
      read: async (...args) => {
        if (first) {
          first = false;
          await gate.promise;
        }
        return base.read(...args);
      },
    });
    const result = cache.read(resource);
    await vi.advanceTimersByTimeAsync(100);
    expect((await result).source).toBe("network");
    await vi.advanceTimersByTimeAsync(2000);
    if (action === "clear") await cache.invalidate(["navigation"]);
    if (action === "account") {
      cache.setScope("B");
      cache.setScope("private-account");
    }
    if (action === "newer")
      await cache.read(
        {
          ...resource,
          fetch: async () => ({ status: "modified", data: "new" }),
        },
        { force: true },
      );
    gate.resolve();
    await flush();
    const row = (
      await base.read("private-account", createCacheKey(resource), Date.now())
    ).entry;
    if (action === "persist") {
      expect(phases()).toContain("stored");
      expect(row?.payload).toBe(JSON.stringify("private-content"));
    } else if (action === "newer")
      expect(row?.payload).toBe(JSON.stringify("new"));
    else expect(row).toBeNull();
    cache.dispose();
  },
);

it("counts a candidate whose generation read failed before any commit", async () => {
  const base = createMemoryCacheStorage();
  const { cache, phases } = setup({
    ...base,
    read: async () => {
      throw new CacheStorageNotStartedError();
    },
  });
  expect((await cache.read(resource)).source).toBe("network");
  await flush();
  expect(phases()).toContain("candidate");
  expect(phases()).toContain("generation-unavailable");
  expect(phases()).not.toContain("commit-started");
  cache.dispose();
});

it("waits for native not-started classification instead of repairing on the outer timeout", async () => {
  vi.useFakeTimers();
  const gate = deferred<void>();
  const { cache, phases } = setup({
    ...createMemoryCacheStorage(),
    commit: async () => {
      await gate.promise;
      throw new CacheStorageNotStartedError();
    },
  });
  await cache.read(resource);
  await vi.advanceTimersByTimeAsync(2001);
  expect(phases()).toContain("commit-deadline");
  expect(phases()).not.toContain("repair-start");
  gate.resolve();
  await flush();
  expect(phases()).toContain("commit-not-started");
  expect(phases()).not.toContain("repair-start");
  cache.dispose();
});

it("records acknowledged publication separately from later repair removal", async () => {
  const base = createMemoryCacheStorage();
  let fail = false;
  const { cache, phases } = setup({
    ...base,
    commit: async (...args) => {
      if (fail) throw new Error("private-driver-error");
      return base.commit(...args);
    },
  });
  await cache.read(resource);
  await flush();
  expect(phases()).toContain("stored");
  fail = true;
  await cache.read({ ...resource, id: "another" });
  await flush();
  expect(phases()).toContain("repair-complete");
  expect((await base.usage()).entries).toBe(0);
  cache.dispose();
});

it("does not confuse rejected native admission with corruption", async () => {
  const base = createMemoryCacheStorage();
  const { cache, phases } = setup({
    ...base,
    commit: async () => {
      throw new CacheStorageNotStartedError();
    },
  });
  await cache.read(resource);
  await flush();
  expect(phases()).toContain("commit-not-started");
  expect(phases()).not.toContain("repair-start");
  cache.dispose();
});

it("keeps restoration eligible after a fast transport failure within its wait budget", async () => {
  vi.useFakeTimers();
  const base = createMemoryCacheStorage();
  const seed = setup(base);
  await seed.cache.read(resource);
  await flush();
  seed.cache.dispose();
  await vi.advanceTimersByTimeAsync(61_000);
  const gate = deferred<void>();
  const { cache } = setup({
    ...base,
    read: async (...args) => {
      await gate.promise;
      return base.read(...args);
    },
  });
  const result = cache.read({
    ...resource,
    fetch: async () => {
      throw new CacheReadError("unavailable");
    },
  });
  await vi.advanceTimersByTimeAsync(101);
  gate.resolve();
  expect(await result).toMatchObject({
    source: "disk",
    refreshFailed: true,
    data: "private-content",
  });
  cache.dispose();
});
