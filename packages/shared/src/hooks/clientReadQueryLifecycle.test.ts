import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import {
  bindClientReadQueryCache,
  clientReadQueryMeta,
  createClientReadQueryClient,
} from "./clientReadQueryLifecycle";

describe("cache-backed query runtime lifetime", () => {
  it("removes affected detached snapshots but leaves mounted hooks and other query domains to their owners", async () => {
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope("a");
    const client = new QueryClient();
    const stop = bindClientReadQueryCache(client, cache);
    await client.fetchQuery({
      queryKey: ["shelf"],
      queryFn: async () => "old",
      meta: clientReadQueryMeta("a", "navigation"),
    });
    await client.fetchQuery({
      queryKey: ["stats"],
      queryFn: async () => "stats",
      meta: clientReadQueryMeta("a", "statistics"),
    });
    await client.fetchQuery({
      queryKey: ["foreign"],
      queryFn: async () => "foreign",
      meta: clientReadQueryMeta("b", "navigation"),
    });
    client.setQueryData(["not-cache-backed"], "keep");
    const observer = new QueryObserver(client, {
      queryKey: ["mounted"],
      queryFn: async () => "mounted",
      staleTime: Infinity,
      meta: clientReadQueryMeta("a", "navigation"),
    });
    const detach = observer.subscribe(() => undefined);
    await observer.refetch();
    await cache.invalidate(["navigation"]);
    expect(client.getQueryData(["shelf"])).toBeUndefined();
    expect(client.getQueryData(["stats"])).toBe("stats");
    expect(client.getQueryData(["foreign"])).toBe("foreign");
    expect(client.getQueryData(["mounted"])).toBe("mounted");
    expect(client.getQueryData(["not-cache-backed"])).toBe("keep");
    detach();
    stop();
    client.clear();
    cache.dispose();
  });

  it("drops detached account data on scope changes without clearing unrelated owners", async () => {
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope("a");
    const runtime = createClientReadQueryClient(cache);
    await runtime.client.fetchQuery({
      queryKey: ["account-a"],
      queryFn: async () => "protected",
      meta: clientReadQueryMeta("a", "navigation"),
    });
    runtime.client.setQueryData(["unrelated"], "keep");
    cache.setScope("b");
    expect(runtime.client.getQueryData(["account-a"])).toBeUndefined();
    expect(runtime.client.getQueryData(["unrelated"])).toBe("keep");
    const unmount = vi.spyOn(runtime.client, "unmount");
    runtime.dispose();
    expect(unmount).toHaveBeenCalledOnce();
    expect(runtime.client.getQueryCache().getAll()).toHaveLength(0);
    cache.dispose();
  });
});
