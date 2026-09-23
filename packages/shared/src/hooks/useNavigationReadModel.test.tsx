import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import {
  navigationContinueResource,
  navigationSummaryResource,
} from "../clientCache/resources/navigation";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { useNavigationReadModel } from "./useNavigationReadModel";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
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
let runtime: ReturnType<typeof createClientReadQueryClient>;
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
    queryClient: runtime.client,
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
async function warm() {
  await cache.read(navigationContinueResource(request, { locale }));
  await cache.read(
    navigationSummaryResource(request, { locale, previewLimit: 12 }),
  );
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
  cache.setScope("a");
  runtime = createClientReadQueryClient(cache);
  locale = "en-US";
  includeDeviceLocal = false;
  request = vi.fn(async (path: string) =>
    Response.json(path.includes("/continue?") ? continued() : summary()),
  );
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  runtime.dispose();
  cache.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Home read model", () => {
  it("starts only two lightweight reads on admission, without a persistence registry gate", async () => {
    cache.setScope(null);
    await mount();
    expect(request).not.toHaveBeenCalled();
    expect(model.data.continued.isLoading).toBe(true);
    await act(async () => cache.setScope("a"));
    await flush();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.map(([path]) => path).sort()).toEqual([
      "/api/content/continue?limit=20",
      "/api/content/source-summary?preview_limit=12",
    ]);
    expect(model.data.continued.value?.items[0].title).toBe("Continue book");
  });

  it("reuses eligible Query data synchronously on remount", async () => {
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

  it("publishes disk metadata independently before pending remote validation", async () => {
    await warm();
    await vi.advanceTimersByTimeAsync(61_000);
    request.mockReturnValue(new Promise(() => undefined));
    await mount();
    expect(model.data.continued.value?.items[0].title).toBe("Continue book");
    expect(model.data.summary.value?.collections.reading.count).toBe(1);
    expect(model.data.continued.isRefreshing).toBe(true);
  });

  it("revalidates restored stale snapshots after navigation cancelled their first validation", async () => {
    await warm();
    await vi.advanceTimersByTimeAsync(61_000);
    request.mockClear().mockReturnValue(new Promise(() => undefined));
    await mount();
    expect(request).toHaveBeenCalledTimes(2);
    expect(model.data.summary.value?.collections.reading.count).toBe(1);
    await act(async () => renderer!.unmount());
    await flush();
    request
      .mockClear()
      .mockImplementation(async (path) =>
        Response.json(
          path.includes("/continue?") ? continued("Revalidated") : summary(),
        ),
      );
    await mount();
    expect(request).toHaveBeenCalledTimes(2);
    expect(model.data.continued.value?.items[0].title).toBe("Revalidated");
  });

  it("does not renew freshness when a stale fallback completes after failed validation", async () => {
    await warm();
    await vi.advanceTimersByTimeAsync(61_000);
    request.mockRejectedValue(new TypeError("offline"));
    await mount();
    expect(model.data.summary.value?.collections.reading.count).toBe(1);
    await act(async () => renderer!.unmount());
    request
      .mockClear()
      .mockImplementation(async (path) =>
        Response.json(
          path.includes("/continue?") ? continued("Online again") : summary(),
        ),
      );
    await mount();
    expect(request).toHaveBeenCalledTimes(2);
    expect(model.data.continued.value?.items[0].title).toBe("Online again");
  });

  it("shows summary while an expired Continue preview remains unknown", async () => {
    await warm();
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    request.mockReturnValue(new Promise(() => undefined));
    await mount();
    expect(model.data.continued.value).toBeUndefined();
    expect(model.data.continued.isLoading).toBe(true);
    expect(model.data.summary.value?.collections.reading.count).toBe(1);
    expect(model.data.summary.isLoading).toBe(false);
  });

  it("refreshes the summary section without refetching Continue or hiding metadata", async () => {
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

  it("withdraws denied data and ordinary focus cannot retry it", async () => {
    await mount();
    request.mockClear().mockResolvedValue(Response.json({}, { status: 403 }));
    await act(async () => {
      await model.actions.refresh();
    });
    await flush();
    expect(model.data.continued.value).toBeUndefined();
    expect(model.data.summary.value).toBeUndefined();
    const count = request.mock.calls.length;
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
  });

  it("rejects pending old replies across A-to-B-to-A", async () => {
    const waiting: ((response: Response) => void)[] = [];
    request.mockImplementation(
      () =>
        new Promise((done) => {
          waiting.push(done);
        }),
    );
    await mount();
    const old = waiting.splice(0);
    await act(async () => {
      cache.setScope("b");
      cache.setScope("a");
    });
    await flush();
    old.forEach((done) => done(Response.json(continued("Old"))));
    await flush();
    expect(model.data.continued.value).toBeUndefined();
    expect(model.data.summary.value).toBeUndefined();
  });

  it("keeps locale and Desktop variation in resource identity", async () => {
    await mount();
    request.mockClear().mockReturnValue(new Promise(() => undefined));
    locale = "ja-JP";
    includeDeviceLocal = true;
    await act(async () => renderer!.update(<View />));
    await flush();
    expect(model.data.continued.value).toBeUndefined();
    expect(model.data.summary.value).toBeUndefined();
    expect(
      request.mock.calls.some(([path]) =>
        path.includes("include_device_local=true"),
      ),
    ).toBe(true);
  });
});
