import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useClientReadModel } from "./useClientReadModel";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { CacheReadError } from "../clientCache/errors";
import type { CacheFetchResult, CacheResource } from "../clientCache/types";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
type Data = { title: string };
const modified = (title: string): CacheFetchResult<Data> => ({
  status: "modified",
  data: { title },
});
let renderer: ReactTestRenderer | undefined;
let cache: ClientReadCache;
let queries: ReturnType<typeof createClientReadQueryClient>;
let resource: CacheResource<Data>;
let model: ReturnType<typeof useClientReadModel<Data>>;
let fetcher: ReturnType<typeof vi.fn<CacheResource<Data>["fetch"]>>;
async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
async function mount() {
  function View() {
    model = useClientReadModel(cache, resource, true, queries.client);
    return <title>{model.data.value?.title ?? "empty"}</title>;
  }
  await act(async () => {
    renderer = create(<View />);
  });
  await flush();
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
  cache.setScope("account-a");
  queries = createClientReadQueryClient(cache);
  fetcher = vi.fn(async () => modified("saved"));
  resource = {
    domain: "user-state-preview",
    representation: "test-v1",
    id: "home",
    fetch: fetcher,
    validate: (value): value is Data =>
      Boolean(value && typeof (value as Data).title === "string"),
  };
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  queries.dispose();
  cache.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("cache read view-model adapter over the shared Query owner", () => {
  it("retires visible content immediately when a separate live owner denies it", async () => {
    await mount();
    expect(model.data.value?.title).toBe("saved");
    await act(async () => {
      await cache.invalidateScope(
        "account-a",
        ["user-state-preview"],
        "forbidden",
      );
    });
    await flush();
    expect(model.data.value).toBeUndefined();
    expect(model.data.error?.code).toBe("forbidden");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("publishes local content before remote completion and keeps it on a transient failure", async () => {
    await cache.read(resource);
    await vi.advanceTimersByTimeAsync(6_000);
    let reject!: (error: unknown) => void;
    fetcher.mockImplementationOnce(
      () =>
        new Promise((_done, fail) => {
          reject = fail;
        }),
    );
    await mount();
    expect(model.data.value?.title).toBe("saved");
    expect(model.data.isLoading).toBe(false);
    expect(model.data.isRefreshing).toBe(true);
    reject(new CacheReadError("unavailable"));
    await flush();
    expect(model.data.value?.title).toBe("saved");
    expect(model.data.cacheResult?.refreshFailed).toBe(true);
    expect(model.data.isRefreshing).toBe(false);
  });

  it("does not display an empty success before the initial request finishes", async () => {
    fetcher.mockReturnValue(new Promise(() => undefined));
    await mount();
    expect(model.data.isLoading).toBe(true);
    expect(model.data.value).toBeUndefined();
  });

  it("clears denied content, does not retry automatically, and permits a manual retry", async () => {
    await cache.read(resource);
    await mount();
    fetcher.mockRejectedValueOnce(new CacheReadError("forbidden"));
    await act(async () => {
      await model.actions.refresh();
    });
    await flush();
    expect(model.data.value).toBeUndefined();
    expect(model.data.error?.code).toBe("forbidden");
    await act(async () => {
      await model.actions.revalidate();
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    fetcher.mockResolvedValue(modified("allowed again"));
    await act(async () => {
      await model.actions.refresh();
    });
    await flush();
    expect(model.data.value?.title).toBe("allowed again");
  });

  it("retains the admitted view past cache age while allowing a fresh result to arrive", async () => {
    await cache.read(resource);
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 1000);
    let resolve!: (value: CacheFetchResult<Data>) => void;
    fetcher.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await mount();
    expect(model.data.value?.title).toBe("saved");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(model.data.value?.title).toBe("saved");
    expect(model.data.error).toBeNull();
    resolve(modified("fresh"));
    await flush();
    expect(model.data.value?.title).toBe("fresh");
    expect(model.data.error).toBeNull();
  });

  it("never publishes an old account response after a scope change", async () => {
    let resolve!: (value: CacheFetchResult<Data>) => void;
    fetcher.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await mount();
    fetcher.mockResolvedValue(modified("new account"));
    await act(async () => cache.setScope("account-b"));
    await flush();
    expect(model.data.value?.title).toBe("new account");
    resolve(modified("old account"));
    await flush();
    expect(model.data.value?.title).toBe("new account");
    await act(async () => cache.setScope(null));
    expect(model.data.value).toBeUndefined();
  });

  it("refreshes after a domain mutation without accepting the old generation", async () => {
    await cache.read(resource);
    await mount();
    fetcher.mockResolvedValue(modified("updated"));
    await act(async () => {
      await cache.invalidate([resource.domain]);
    });
    await flush();
    expect(model.data.value?.title).toBe("updated");
  });
});
