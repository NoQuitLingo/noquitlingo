// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createCacheScope } from "../clientCache/identity";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import type { LocalResource } from "../localData/contracts";
import { projectedRecord, readRecord } from "../localData/records";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
import { useLocalDataResource } from "./useLocalDataResource";

const dispose: Array<() => void> = [];
afterEach(() => {
  cleanup();
  dispose
    .splice(0)
    .reverse()
    .forEach((close) => close());
  vi.restoreAllMocks();
});

it("all explicit refresh callers await a post-commit read, not a cancelled or pre-publication envelope", async () => {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://local-refresh.test", "alice"));
  const local = await createHookLocalDataFixture(cache);
  local.runtime.setAvailable(false);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  dispose.push(() => {
    client.clear();
    local.dispose();
    cache.dispose();
  });
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let initial = true;
  const resource: LocalResource<number> = {
    feature: "navigation",
    id: "navigation:manual-publication",
    collections: ["resource-snapshots"],
    async read(context) {
      const row = await readRecord(
        context,
        "resource-snapshots",
        "manual-publication",
      );
      if (initial) {
        initial = false;
        entered();
        await held;
      }
      return { data: row?.value as number | undefined, complete: Boolean(row) };
    },
    synchronize: vi.fn(async (context) => {
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord("resource-snapshots", "manual-publication", 2),
        ],
      });
    }),
  };
  const view = renderHook(() => ({
    first: useLocalDataResource({
      runtime: local.runtime,
      resource,
      queryClient: client,
    }),
    second: useLocalDataResource({
      runtime: local.runtime,
      resource,
      queryClient: client,
    }),
  }));
  try {
    await started;
    const refresh = view.result.current.first.refresh,
      reread = view.result.current.first.reread;
    local.runtime.setAvailable(true);
    let results!: Promise<Awaited<ReturnType<typeof refresh>>[]>;
    act(() => {
      results = Promise.all([refresh(), view.result.current.second.refresh()]);
    });
    await waitFor(() => {
      expect(resource.synchronize).toHaveBeenCalledTimes(1);
      expect(local.runtime.refreshState(resource.id)).toBe("idle");
    });
    await act(async () => release());
    let outcomes!: Awaited<typeof results>;
    await act(async () => {
      outcomes = await results;
    });
    expect(outcomes).toHaveLength(2);
    for (const outcome of outcomes)
      expect(outcome).toMatchObject({
        isSuccess: true,
        isError: false,
        data: { data: 2, complete: true },
      });
    await waitFor(() => {
      expect(view.result.current.first.data).toBe(2);
      expect(view.result.current.second.data).toBe(2);
    });
    expect(view.result.current.first.refresh).toBe(refresh);
    expect(view.result.current.first.reread).toBe(reread);
    expect(resource.synchronize).toHaveBeenCalledTimes(1);
  } finally {
    release();
  }
});

it("ignores unrelated sync status while observing its own refresh and admission", async () => {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://local-refresh.test", "alice"));
  const local = await createHookLocalDataFixture(cache);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  dispose.push(() => {
    client.clear();
    local.dispose();
    cache.dispose();
  });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const resource: LocalResource<number> = {
    feature: "navigation",
    id: "navigation:visible",
    collections: ["resource-snapshots"],
    read: vi.fn(async () => ({ data: 7, complete: true })),
    synchronize: async () => held,
  };
  let renders = 0;
  const view = renderHook(() => {
    renders++;
    return useLocalDataResource({
      runtime: local.runtime,
      resource,
      queryClient: client,
      synchronize: false,
    });
  });
  try {
    await waitFor(() => expect(view.result.current.data).toBe(7));
    const settledRenders = renders;
    await act(async () => {
      await local.runtime.synchronize(
        {
          ...resource,
          id: "navigation:background",
          synchronize: async () => undefined,
        },
        true,
      );
    });
    expect(renders).toBe(settledRenders);
    expect(resource.read).toHaveBeenCalledTimes(1);
    let refresh!: Promise<void>;
    act(() => {
      refresh = local.runtime.synchronize(resource, true);
    });
    expect(view.result.current.refreshStatus).toBe("running");
    expect(view.result.current.data).toBe(7);
    await act(async () => {
      release();
      await refresh;
    });
    expect(view.result.current.refreshStatus).toBe("idle");
    await act(async () => {
      cache.setScope(null);
    });
    expect(view.result.current.data).toBeUndefined();
    expect(view.result.current.availability).toBe("restricted");
  } finally {
    release();
  }
});

it("does not start synchronization from a previous account's retained refresh callbacks", async () => {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://local-refresh.test", "alice"));
  const local = await createHookLocalDataFixture(cache);
  local.runtime.setAvailable(false);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  dispose.push(() => {
    client.clear();
    local.dispose();
    cache.dispose();
  });
  const synchronize = vi.fn(
    async (context: Parameters<LocalResource<number>["synchronize"]>[0]) => {
      await context.commit({
        origin: "remote",
        upserts: [projectedRecord("resource-snapshots", "retired-refresh", 2)],
      });
    },
  );
  const resource: LocalResource<number> = {
    feature: "navigation",
    id: "navigation:retired-refresh",
    collections: ["resource-snapshots"],
    async read(context) {
      const row = await readRecord(
        context,
        "resource-snapshots",
        "retired-refresh",
      );
      return { data: row?.value as number | undefined, complete: Boolean(row) };
    },
    synchronize,
  };
  const view = renderHook(
    ({ enabled }) =>
      useLocalDataResource({
        runtime: local.runtime,
        resource,
        queryClient: client,
        enabled,
      }),
    { initialProps: { enabled: true } },
  );
  await waitFor(() => expect(client.isFetching()).toBe(0));
  const refresh = view.result.current.refresh;
  const revalidate = view.result.current.revalidate;
  await act(async () => {
    view.rerender({ enabled: false });
    cache.setScope(createCacheScope("https://local-refresh.test", "bob"));
    await local.runtime.context();
  });
  local.runtime.setAvailable(true);
  await act(async () => {
    await expect(refresh()).rejects.toMatchObject({ code: "retired" });
    await expect(revalidate()).rejects.toMatchObject({ code: "retired" });
  });
  expect(synchronize).not.toHaveBeenCalled();
  const context = await local.runtime.context();
  expect(
    await readRecord(context, "resource-snapshots", "retired-refresh"),
  ).toBeUndefined();
});
