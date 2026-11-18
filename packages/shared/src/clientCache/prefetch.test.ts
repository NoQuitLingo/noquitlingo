import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "./clientReadCache";
import { createMemoryCacheStorage } from "./memoryStorage";
import type { CacheResource } from "./types";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const resource = (id: string): CacheResource<string> => ({
  domain: "podcast-catalog",
  representation: "test-v1",
  id,
  validate: (data): data is string => typeof data === "string",
  fetch: vi.fn(async () => ({ status: "modified" as const, data: id })),
});
const owners: ClientReadCache[] = [];
function owner(storage: ReturnType<typeof createMemoryCacheStorage>) {
  const cache = new ClientReadCache(storage);
  cache.setScope("account-a");
  owners.push(cache);
  return cache;
}
afterEach(() => {
  owners.splice(0).forEach((cache) => cache.dispose());
  vi.useRealTimers();
});

describe("background cache prefetch", () => {
  it("lets foreground reads publish immediately but waits for actual persistence beyond the UI deadline", async () => {
    vi.useFakeTimers();
    const storage = createMemoryCacheStorage();
    const gate = deferred();
    const commit = storage.commit;
    vi.spyOn(storage, "commit").mockImplementation(async (...args) => {
      await gate.promise;
      return commit(...args);
    });
    const cache = owner(storage);
    const foreground = resource("favorites");
    expect((await cache.read(foreground)).source).toBe("network");
    const background = resource("playlists");
    const done = vi.fn();
    const warming = cache
      .prefetch(background, { signal: new AbortController().signal })
      .then(done);
    await vi.advanceTimersByTimeAsync(2100);
    expect(background.fetch).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    gate.resolve();
    await warming;
    expect(background.fetch).toHaveBeenCalledOnce();
    expect((await storage.usage()).entries).toBe(2);
  });

  it("waits for its own commit and shares an in-flight foreground read", async () => {
    const storage = createMemoryCacheStorage();
    const cache = owner(storage);
    const fetching = deferred();
    const committing = deferred();
    const commit = storage.commit;
    vi.spyOn(storage, "commit").mockImplementation(async (...args) => {
      await committing.promise;
      return commit(...args);
    });
    const value = resource("favorites");
    vi.mocked(value.fetch).mockImplementation(async () => {
      await fetching.promise;
      return { status: "modified", data: "favorites" };
    });
    const warmed = vi.fn();
    const warm = cache
      .prefetch(value, { signal: new AbortController().signal })
      .then(warmed);
    await vi.waitFor(() => expect(value.fetch).toHaveBeenCalledOnce());
    const foreground = cache.read(value);
    fetching.resolve();
    expect((await foreground).data).toBe("favorites");
    expect(warmed).not.toHaveBeenCalled();
    committing.resolve();
    await warm;
    expect(value.fetch).toHaveBeenCalledOnce();
    expect((await storage.usage()).entries).toBe(1);
  });

  it("lets a foreground consumer keep the shared request when warming is cancelled", async () => {
    const storage = createMemoryCacheStorage();
    const cache = owner(storage);
    const gate = deferred();
    const value = resource("favorites");
    vi.mocked(value.fetch).mockImplementation(async ({ signal }) => {
      await gate.promise;
      expect(signal.aborted).toBe(false);
      return { status: "modified", data: "favorites" };
    });
    const controller = new AbortController();
    const warm = cache.prefetch(value, { signal: controller.signal });
    const cancelled = expect(warm).rejects.toMatchObject({ code: "obsolete" });
    await vi.waitFor(() => expect(value.fetch).toHaveBeenCalledOnce());
    const foreground = cache.read(value);
    controller.abort();
    gate.resolve();
    await cancelled;
    expect((await foreground).data).toBe("favorites");
    expect(value.fetch).toHaveBeenCalledOnce();
  });

  it.each(["cancel", "account", "invalidate"])(
    "does not start a queued prefetch after %s",
    async (change) => {
      const storage = createMemoryCacheStorage();
      const cache = owner(storage);
      const gate = deferred();
      const commit = storage.commit;
      vi.spyOn(storage, "commit").mockImplementation(async (...args) => {
        await gate.promise;
        return commit(...args);
      });
      await cache.read(resource("foreground"));
      const background = resource("background");
      const controller = new AbortController();
      const warm = cache.prefetch(background, { signal: controller.signal });
      const rejected = expect(warm).rejects.toMatchObject({ code: "obsolete" });
      if (change === "cancel") controller.abort();
      if (change === "account") cache.setScope("account-b");
      if (change === "invalidate") await cache.refresh(["podcast-catalog"]);
      gate.resolve();
      await rejected;
      expect(background.fetch).not.toHaveBeenCalled();
    },
  );
});
