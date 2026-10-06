import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createCacheScope } from "../clientCache/identity";
import { navigationSummaryResource } from "../clientCache/resources/navigation";
import {
  bindLocalDataRuntime,
  type LocalDataRuntime,
} from "../localData/runtime";
import { navigationContinueLocalResource } from "../localData/features/navigation";
import { snapshotLocalResource } from "../localData/snapshot";
import { createLocalSqliteFixture } from "../localData/testing/sqliteFixture";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { useNavigationReadModel } from "./useNavigationReadModel";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const scope = createCacheScope("https://home.test", "a");
const continued = (title = "Continue book") => ({
  items: [
    {
      id: "book",
      source_type: "epub",
      content_id: "book",
      mode: "reading",
      title,
      path: "/reading?source_id=epub:book:0",
    },
  ],
});
const summary = () => ({
  schema_version: "1",
  collections: {
    reading: {
      count: 1,
      previews: [
        {
          id: "book",
          source_type: "epub",
          item_id: "book",
          title: "Shelf book",
        },
      ],
    },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
});
let cache: ClientReadCache;
let local: LocalDataRuntime;
let database: Awaited<ReturnType<typeof createLocalSqliteFixture>>;
let queries: ReturnType<typeof createClientReadQueryClient>;
let request: ReturnType<
  typeof vi.fn<(path: string, init?: RequestInit) => Promise<Response>>
>;
let renderer: ReactTestRenderer | undefined;
let model: ReturnType<typeof useNavigationReadModel>;
let locale: string;
let includeDeviceLocal: boolean;
function View() {
  model = useNavigationReadModel({
    cache,
    request,
    locale,
    includeDeviceLocal,
    queryClient: queries.client,
  });
  return <>{model.data.continued.value?.items[0]?.title ?? "pending"}</>;
}
async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
async function mount() {
  await act(async () => {
    renderer = create(<View />);
  });
  await flush();
}
async function owners() {
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(scope);
  local = bindLocalDataRuntime(cache, async () => database.storage);
  // No preparation registry: only the two mounted Home resources acquire data.
  await local.context();
  queries = createClientReadQueryClient(cache);
}
async function warm() {
  await local.synchronize(
    navigationContinueLocalResource(local, request, {
      locale,
      includeDeviceLocal,
    }),
  );
  await local.synchronize(
    snapshotLocalResource(
      "navigation",
      navigationSummaryResource(request, { locale, previewLimit: 12 }),
    ),
  );
}
beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  const log = console.error;
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (!String(args[0]).includes("react-test-renderer is deprecated"))
      log(...args);
  });
  database = await createLocalSqliteFixture();
  locale = "en-US";
  includeDeviceLocal = false;
  request = vi.fn(async (path: string) =>
    Response.json(path.includes("/continue?") ? continued() : summary()),
  );
  await owners();
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  queries.dispose();
  local.dispose();
  cache.dispose();
  database.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Home durable read model", () => {
  it("starts only two lightweight reads on admission, without a preparation registry gate", async () => {
    cache.setScope(null);
    await mount();
    expect(request).not.toHaveBeenCalled();
    expect(model.data.continued.isLoading).toBe(true);
    await act(async () => {
      cache.setScope(scope);
      await local.context();
    });
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.map(([path]) => path).sort()).toEqual([
      "/api/content/continue?limit=20",
      "/api/content/source-summary?preview_limit=12",
    ]);
    expect(model.data.continued.value?.items[0].title).toBe("Continue book");
  });

  it("reuses committed Query data synchronously on remount without repeating fresh acquisition", async () => {
    await mount();
    await act(async () => renderer!.unmount());
    request.mockClear().mockReturnValue(new Promise(() => undefined));
    await act(async () => {
      renderer = create(<View />);
    });
    expect(model.data.continued.value?.items[0].title).toBe("Continue book");
    expect(model.data.summary.value?.collections.reading.count).toBe(1);
    expect(model.data.continued.isLoading).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it("publishes old committed metadata independently before held remote validation", async () => {
    await warm();
    vi.setSystemTime(Date.now() + 8 * 60 * 60_000);
    request.mockReturnValue(new Promise(() => undefined));
    await mount();
    expect(model.data.continued.value?.items[0].title).toBe("Continue book");
    expect(model.data.summary.value?.collections.reading.count).toBe(1);
    expect(model.data.continued.isRefreshing).toBe(true);
  });

  it("joins a held acquisition across navigation instead of duplicating requests", async () => {
    await warm();
    vi.setSystemTime(Date.now() + 6 * 60_000);
    const replies: Array<(response: Response) => void> = [];
    request
      .mockClear()
      .mockImplementation(
        () => new Promise((resolve) => replies.push(resolve)),
      );
    await mount();
    expect(request).toHaveBeenCalledTimes(2);
    await act(async () => renderer!.unmount());
    await mount();
    expect(model.data.summary.value?.collections.reading.count).toBe(1);
    expect(request).toHaveBeenCalledTimes(2);
    const paths = request.mock.calls.map(([path]) => path);
    await act(async () =>
      replies.forEach((reply, index) =>
        reply(
          Response.json(
            paths[index].includes("/continue?")
              ? continued("Revalidated")
              : summary(),
          ),
        ),
      ),
    );
    await flush();
    expect(model.data.continued.value?.items[0].title).toBe("Revalidated");
  });

  it("does not renew durable validation time when an offline refresh keeps old metadata", async () => {
    await warm();
    const id = navigationContinueLocalResource(local, request, { locale }).id;
    const saved = await (await local.context()).checkpoint(id);
    vi.setSystemTime(Date.now() + 8 * 60 * 60_000);
    request.mockRejectedValue(new TypeError("offline"));
    await mount();
    expect(model.data.continued.value?.items[0].title).toBe("Continue book");
    expect(model.data.summary.value?.collections.reading.count).toBe(1);
    expect(await (await local.context()).checkpoint(id)).toEqual(saved);
    request
      .mockClear()
      .mockImplementation(async (path) =>
        Response.json(
          path.includes("/continue?") ? continued("Online again") : summary(),
        ),
      );
    await act(async () => {
      await model.actions.refresh();
    });
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
    expect(model.data.continued.value?.items[0].title).toBe("Online again");
  });

  it.each([16 * 60_000, 8 * 60 * 60_000, 2 * 24 * 60 * 60_000])(
    "restores durable Continue on a cold offline owner at age %s without a TTL",
    async (age) => {
      await warm();
      queries.dispose();
      local.dispose();
      cache.dispose();
      vi.setSystemTime(Date.now() + age);
      await owners();
      request.mockClear().mockRejectedValue(new TypeError("offline"));
      await mount();
      expect(model.data.continued.value?.items[0].title).toBe("Continue book");
      expect(model.data.continued.availability).toBe("ready");
      expect(model.data.continued.coverage).toBe("complete");
      expect(model.data.continued.isLoading).toBe(false);
      expect(model.data.continued.isRefreshing).toBe(false);
      expect(request).toHaveBeenCalledTimes(2);
    },
  );

  it("readmits old Query metadata synchronously on remount while acquisition is held", async () => {
    await mount();
    await act(async () => {
      vi.setSystemTime(Date.now() + 8 * 60 * 60_000);
      renderer!.unmount();
    });
    request.mockClear().mockReturnValue(new Promise(() => undefined));
    await act(async () => {
      renderer = create(<View />);
    });
    expect(model.data.continued.value?.items[0].title).toBe("Continue book");
    expect(model.data.continued.isLoading).toBe(false);
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("restores a known-empty Continue result without treating it as missing", async () => {
    request.mockImplementation(async (path) =>
      Response.json(path.includes("/continue?") ? { items: [] } : summary()),
    );
    await warm();
    vi.setSystemTime(Date.now() + 8 * 60 * 60_000);
    request.mockRejectedValue(new TypeError("offline"));
    await mount();
    expect(model.data.continued.value).toEqual({ items: [] });
    expect(model.data.continued.isLoading).toBe(false);
  });

  it("refreshes summary without refetching Continue or hiding admitted metadata", async () => {
    await mount();
    request.mockClear().mockRejectedValue(new TypeError("offline"));
    await act(async () => {
      await model.actions.refreshSummary();
    });
    await flush();
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toContain("/source-summary?");
    expect(model.data.summary.value?.collections.reading.count).toBe(1);
    expect(model.data.continued.value?.items[0].title).toBe("Continue book");
  });

  it("withdraws denied data; ordinary revalidation cannot retry it, but an explicit action can", async () => {
    await mount();
    request
      .mockClear()
      .mockImplementation(async () => Response.json({}, { status: 403 }));
    await act(async () => {
      await model.actions.refresh();
    });
    await flush();
    expect(model.data.continued.value).toBeUndefined();
    expect(model.data.summary.value).toBeUndefined();
    expect(model.data.continued.availability).toBe("restricted");
    expect(model.data.summary.availability).toBe("restricted");
    const count = request.mock.calls.length;
    vi.setSystemTime(Date.now() + 6 * 60_000);
    await act(async () => {
      await model.actions.revalidate();
    });
    await flush();
    expect(request).toHaveBeenCalledTimes(count);
    request.mockImplementation(async (path) =>
      Response.json(
        path.includes("/continue?") ? continued("Allowed") : summary(),
      ),
    );
    await act(async () => {
      await model.actions.refresh();
    });
    await flush();
    expect(model.data.continued.value?.items[0].title).toBe("Allowed");
    expect(model.data.summary.value?.collections.reading.count).toBe(1);
  });

  it("rejects old replies across A-to-B-to-A", async () => {
    const waiting: Array<(response: Response) => void> = [];
    request.mockImplementation(() => new Promise((done) => waiting.push(done)));
    await mount();
    const old = waiting.splice(0);
    await act(async () => {
      cache.setScope(createCacheScope("https://home.test", "b"));
      cache.setScope(scope);
      await local.context();
    });
    await flush();
    await act(async () =>
      old.forEach((done) => done(Response.json(continued("Old")))),
    );
    await flush();
    expect(model.data.continued.value).toBeUndefined();
    expect(model.data.summary.value).toBeUndefined();
  });

  it("separates Desktop variation while reusing locale-independent shelf metadata", async () => {
    await mount();
    request.mockClear().mockReturnValue(new Promise(() => undefined));
    locale = "ja-JP";
    await act(async () => renderer!.update(<View />));
    await flush();
    expect(model.data.continued.value?.items[0].title).toBe("Continue book");
    expect(model.data.summary.value?.collections.reading.count).toBe(1);
    expect(request).not.toHaveBeenCalled();
    includeDeviceLocal = true;
    await act(async () => renderer!.update(<View />));
    await flush();
    expect(model.data.continued.value).toBeUndefined();
    expect(model.data.summary.value?.collections.reading.count).toBe(1);
    expect(
      request.mock.calls.some(([path]) =>
        path.includes("include_device_local=true"),
      ),
    ).toBe(true);
  });
});
