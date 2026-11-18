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

const disposers: Array<() => void> = [];
afterEach(() => {
  cleanup();
  disposers
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose());
  vi.restoreAllMocks();
});
function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
async function fixture() {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://local-updates.test", "alice"));
  const local = await createHookLocalDataFixture(cache);
  local.runtime.setAvailable(false);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  disposers.push(() => {
    client.clear();
    local.dispose();
    cache.dispose();
  });
  const resource: LocalResource<number> = {
    feature: "navigation",
    id: "navigation:updates",
    collections: ["resource-snapshots"],
    async read(context) {
      const row = await readRecord(context, "resource-snapshots", "updates");
      return { data: row?.value as number | undefined, complete: Boolean(row) };
    },
    async synchronize() {},
  };
  const save = async (value: number) =>
    (await local.runtime.context()).commit({
      origin: "remote",
      upserts: [projectedRecord("resource-snapshots", "updates", value)],
    });
  const mount = () =>
    renderHook(() => ({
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
  return { ...local, cache, client, resource, save, mount };
}

it("shares one durable reread across observers instead of cancelling and duplicating native reads", async () => {
  const owner = await fixture();
  await owner.save(0);
  const entered = barrier(),
    held = barrier();
  const original = owner.resource.read;
  const read = vi
    .spyOn(owner.resource, "read")
    .mockImplementation(async (context) => {
      const result = await original(context);
      if (result.data === 1) {
        entered.release();
        await held.promise;
      }
      return result;
    });
  const view = owner.mount();
  try {
    await waitFor(() => expect(view.result.current.first.data).toBe(0));
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => {
      await owner.save(1);
      await entered.promise;
    });
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => {
      await owner.save(2);
      await owner.save(3);
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(view.result.current.first.data).toBe(0);
    expect(view.result.current.first.isLoading).toBe(false);
    await act(async () => held.release());
    await waitFor(() => {
      expect(view.result.current.first.data).toBe(3);
      expect(view.result.current.second.data).toBe(3);
      expect(owner.client.isFetching()).toBe(0);
    });
    expect(read).toHaveBeenCalledTimes(3);
  } finally {
    held.release();
  }
});

it("rereads after a commit that overlaps the initial database read, without losing publication", async () => {
  const owner = await fixture();
  const entered = barrier(),
    held = barrier();
  const original = owner.resource.read;
  let first = true;
  const read = vi
    .spyOn(owner.resource, "read")
    .mockImplementation(async (context) => {
      const result = await original(context);
      if (first) {
        first = false;
        entered.release();
        await held.promise;
      }
      return result;
    });
  const view = owner.mount();
  try {
    await entered.promise;
    await act(async () => {
      await owner.save(1);
    });
    await act(async () => held.release());
    await waitFor(() => {
      expect(view.result.current.first.data).toBe(1);
      expect(view.result.current.second.data).toBe(1);
      expect(owner.client.isFetching()).toBe(0);
    });
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    held.release();
  }
});

it("keeps a foreground acquisition loading across a completed background page and held completion check", async () => {
  const owner = await fixture();
  const page = barrier(),
    validating = barrier(),
    validation = barrier(),
    publication = barrier();
  const background = {
    ...owner.resource,
    async synchronize() {
      await page.promise;
    },
  };
  owner.resource.isSynchronizationComplete = async (context) => {
    validating.release();
    await validation.promise;
    return Boolean(await readRecord(context, "resource-snapshots", "updates"));
  };
  owner.resource.synchronize = async () => {
    await publication.promise;
    await owner.save(1);
  };
  owner.client.setQueryData(
    [
      "local-data",
      owner.cache.getScope(),
      owner.runtime.getAdmission()!.epoch,
      "navigation",
      owner.resource.id,
    ],
    { complete: false },
  );
  owner.runtime.setAvailable(true);
  const work = owner.runtime.synchronize(background);
  const view = owner.mount();
  try {
    await waitFor(() => expect(view.result.current.first.isLoading).toBe(true));
    await act(async () => {
      page.release();
      await work;
      await validating.promise;
    });
    await waitFor(() => expect(owner.client.isFetching()).toBe(0));
    expect(owner.runtime.refreshState(owner.resource.id)).toBe("idle");
    expect(view.result.current.first.data).toBeUndefined();
    expect(view.result.current.first.isLoading).toBe(true);
    expect(view.result.current.first.failure).toBeNull();
    await act(async () => validation.release());
    await waitFor(() =>
      expect(owner.runtime.refreshState(owner.resource.id)).toBe("running"),
    );
    expect(view.result.current.first.isLoading).toBe(true);
    await act(async () => publication.release());
    await waitFor(() => expect(view.result.current.first.data).toBe(1));
    expect(view.result.current.first.isLoading).toBe(false);
  } finally {
    page.release();
    validation.release();
    publication.release();
  }
});
