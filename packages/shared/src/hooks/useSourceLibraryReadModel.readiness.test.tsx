// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createCacheScope } from "../clientCache/identity";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { LocalDataError } from "../localData/contracts";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
import { useSourceLibraryReadModel } from "./useSourceLibraryReadModel";

const disposers: Array<() => void> = [];
afterEach(() => {
  cleanup();
  for (const dispose of disposers.splice(0).reverse()) dispose();
  vi.restoreAllMocks();
});
async function fixture() {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://library.test", "alice"));
  const local = await createHookLocalDataFixture(cache);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const request = vi.fn(async () => Response.json({ sources: [] }));
  disposers.push(() => {
    client.clear();
    local.dispose();
    cache.dispose();
  });
  const mount = (sourceId: string | null) =>
    renderHook(() =>
      useSourceLibraryReadModel({
        cache,
        queryClient: client,
        request,
        locale: "en-US",
        sourceId,
      }),
    );
  return { ...local, request, mount };
}

it.each([null, "builtin:reading:local"])(
  "does not turn a complete empty directory into a missing-page error (source=%s)",
  async (sourceId) => {
    const owner = await fixture();
    const view = owner.mount(sourceId);
    await waitFor(() => {
      expect(view.result.current.data.hasDirectory).toBe(true);
      expect(view.result.current.data.isRefreshing).toBe(false);
      expect(view.result.current.data.failure).toBeNull();
    });
    expect(view.result.current.data.sources).toEqual([]);
    expect(view.result.current.data.isLoading).toBe(false);
    expect(view.result.current.data.isLoadingMore).toBe(false);
    let results!: Awaited<
      ReturnType<typeof view.result.current.actions.refresh>
    >;
    await act(async () => {
      results = await view.result.current.actions.refresh();
    });
    expect(results.every((result) => !result.isError)).toBe(true);
    expect(view.result.current.data.failure).toBeNull();
  },
);

it("reports an authoritative denial without waiting for a pending local restoration", async () => {
  const owner = await fixture();
  let release!: () => void;
  const restoration = new Promise<void>((resolve) => {
    release = resolve;
  });
  const query = owner.storage.query.bind(owner.storage);
  vi.spyOn(owner.storage, "query").mockImplementation(
    async (scope, options) => {
      await restoration;
      return query(scope, options);
    },
  );
  owner.request.mockImplementation(
    async () => new Response(null, { status: 403 }),
  );
  const view = owner.mount("builtin:reading:local");
  try {
    await waitFor(() =>
      expect(view.result.current.data.failure).toMatchObject({
        code: "forbidden",
      }),
    );
    expect(view.result.current.data.sources).toEqual([]);
  } finally {
    await act(async () => release());
  }
});

it("retries genuine local-read failures even when acquisition itself succeeded", async () => {
  const owner = await fixture();
  let failRead = true;
  const readPage = owner.storage.checkpointIdPage!.bind(owner.storage);
  vi.spyOn(owner.storage, "checkpointIdPage").mockImplementation(
    async (scope, query, signal) => {
      if (failRead && query.checkpointId === "library:directory")
        throw new LocalDataError("storage-unavailable");
      return readPage(scope, query, signal);
    },
  );
  const view = owner.mount("builtin:reading:local");
  await waitFor(() =>
    expect(view.result.current.data.failure).toMatchObject({
      code: "unavailable",
    }),
  );
  const acquired = owner.request.mock.calls.length;
  failRead = false;
  await act(async () => {
    await view.result.current.actions.retry();
  });
  await waitFor(() => expect(view.result.current.data.failure).toBeNull());
  expect(owner.request.mock.calls.length).toBeGreaterThan(acquired);
  expect(view.result.current.data.hasDirectory).toBe(true);
  expect(view.result.current.data.sources).toEqual([]);
});
