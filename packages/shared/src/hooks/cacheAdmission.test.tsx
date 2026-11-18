import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { CacheReadError } from "../clientCache/errors";
import type { CacheFetchResult, CacheResource } from "../clientCache/types";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { useClientReadModel } from "./useClientReadModel";
import { useClientReadQuery } from "./useClientReadQuery";
import { useClientReadInfiniteQuery } from "./useClientReadInfiniteQuery";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
type Data = { title: string };
const modified = (title: string): CacheFetchResult<Data> => ({
  status: "modified",
  data: { title },
});
let cache: ClientReadCache;
let queries: ReturnType<typeof createClientReadQueryClient>;
let renderer: ReactTestRenderer | undefined;
let fetcher: ReturnType<typeof vi.fn<CacheResource<Data>["fetch"]>>;
let model: {
  title?: string;
  loading: boolean;
  error: unknown;
  retry(): unknown;
};
const resource = (): CacheResource<Data> => ({
  domain: "user-state-preview",
  representation: "admission-v1",
  id: "same-resource",
  validate: (value): value is Data =>
    Boolean(value && typeof (value as Data).title === "string"),
  fetch: fetcher,
});
function Plain() {
  const view = useClientReadModel(cache, resource(), true, queries.client);
  model = {
    title: view.data.value?.title,
    loading: view.data.isLoading,
    error: view.data.error,
    retry: view.actions.refresh,
  };
  return null;
}
function Single() {
  const view = useClientReadQuery({
    cache,
    queryClient: queries.client,
    resource: resource(),
    queryKey: ["admission"],
  });
  model = {
    title: view.data?.title,
    loading: view.isLoading,
    error: view.error,
    retry: view.refetch,
  };
  return null;
}
function Infinite() {
  const view = useClientReadInfiniteQuery({
    cache,
    queryClient: queries.client,
    resource,
    queryKey: ["admission"],
    initialPageParam: 0,
    getNextPageParam: () => undefined,
  });
  model = {
    title: view.data?.pages[0]?.title,
    loading: view.isLoading,
    error: view.error,
    retry: view.refetch,
  };
  return null;
}
async function flush() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  const log = console.error;
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (!String(args[0]).includes("react-test-renderer is deprecated"))
      log(...args);
  });
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("alice");
  queries = createClientReadQueryClient(cache);
  fetcher = vi.fn(async () => modified("saved"));
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  queries.dispose();
  cache.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

for (const View of [Plain, Single, Infinite]) {
  describe(View.name, () => {
    const mount = async () => {
      await act(async () => {
        renderer = create(<View />);
      });
      await flush();
    };
    it.each([null, "bob"])(
      "restarts after batched alice -> %s -> alice and rejects late old results",
      async (between) => {
        let finish!: (value: CacheFetchResult<Data>) => void;
        fetcher.mockReturnValueOnce(
          new Promise((resolve) => {
            finish = resolve;
          }),
        );
        await mount();
        expect(model.loading).toBe(true);
        fetcher.mockResolvedValue(modified("new admission"));
        await act(async () => {
          cache.setScope(between);
          cache.setScope("alice");
        });
        await flush();
        expect(model.title).toBe("new admission");
        expect(model.loading).toBe(false);
        expect(fetcher).toHaveBeenCalledTimes(2);
        finish(modified("obsolete admission"));
        await flush();
        expect(model.title).toBe("new admission");
        expect(model.error).toBeNull();
      },
    );
    it.each([true, false])(
      "does not inherit denial in a new admission (batched=%s)",
      async (batched) => {
        await mount();
        await act(async () => {
          await cache.invalidateScope(
            "alice",
            [resource().domain],
            "forbidden",
          );
        });
        await flush();
        expect(model.title).toBeUndefined();
        expect(fetcher).toHaveBeenCalledOnce();
        fetcher.mockResolvedValue(modified("allowed again"));
        await act(async () => {
          cache.setScope("bob");
          if (batched) cache.setScope("alice");
        });
        if (!batched) {
          await flush();
          await act(async () => cache.setScope("alice"));
        }
        await flush();
        expect(model.title).toBe("allowed again");
        expect(model.loading).toBe(false);
        expect(model.error).toBeNull();
      },
    );
    it("keeps persistent keys and freshness across admission, but refreshes in place within an admission", async () => {
      await mount();
      const admission = cache.getAdmission();
      await act(async () => {
        cache.setScope(null);
        cache.setScope("alice");
      });
      await flush();
      expect(model.title).toBe("saved");
      expect(fetcher).toHaveBeenCalledOnce();
      expect(cache.getAdmission()).not.toBe(admission);
      const next = cache.getAdmission();
      let finish!: (value: CacheFetchResult<Data>) => void;
      fetcher.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      await act(async () => {
        await cache.refresh([resource().domain]);
      });
      await flush();
      expect(cache.getAdmission()).toBe(next);
      expect(model.title).toBe("saved");
      finish(modified("refreshed"));
      await flush();
      expect(model.title).toBe("refreshed");
      expect(await cache.usage()).toMatchObject({ entries: 1 });
    });
    it("still requires explicit retry after a same-admission denial", async () => {
      await mount();
      fetcher.mockRejectedValueOnce(new CacheReadError("forbidden"));
      await act(async () => {
        await model.retry();
      });
      await flush();
      expect(model.title).toBeUndefined();
      await act(async () => {
        await cache.refresh([resource().domain]);
      });
      await flush();
      expect(fetcher).toHaveBeenCalledTimes(2);
      fetcher.mockResolvedValue(modified("explicit retry"));
      await act(async () => {
        await model.retry();
      });
      await flush();
      expect(model.title).toBe("explicit retry");
    });
  });
}
