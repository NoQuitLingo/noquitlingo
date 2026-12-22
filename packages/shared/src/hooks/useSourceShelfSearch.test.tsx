import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalSourceLibrarySource } from "@noquitlingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import {
  useSourceShelfSearch,
  type SourceShelfSearchRequest,
} from "./useSourceShelfSearch";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const response = (title: string, more = false) => ({
  sources: [
    {
      source_db_id: 1,
      source_id: "builtin:reading:local",
      source_type: "reading",
      title: "Books",
      item_count: 2,
      has_more_items: more,
      items: [
        {
          item_db_id: title === "First" ? 1 : 2,
          item_id: title,
          title,
          item_type: "epub",
          mode_capabilities: { reading: "native" },
        },
      ],
    },
  ] as LocalSourceLibrarySource[],
});
let cache: ClientReadCache;
let renderer: ReactTestRenderer | undefined;
let model: ReturnType<typeof useSourceShelfSearch>;
let query: string;
let revision = 0;
let search: ReturnType<
  typeof vi.fn<
    (input: SourceShelfSearchRequest) => Promise<ReturnType<typeof response>>
  >
>;
function View() {
  model = useSourceShelfSearch({
    cache,
    collectionKey: null,
    pageSize: 1,
    query,
    revision,
    search,
    sourceId: "builtin:reading:local",
  });
  return <>{model.data.items.map((item) => item.title).join(",")}</>;
}
async function tick(ms = 250) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function mount() {
  await act(async () => {
    renderer = create(<View />);
  });
  await tick();
}
beforeEach(() => {
  vi.useFakeTimers();
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("user:server-a");
  query = "book";
  revision = 0;
  search = vi.fn(async () => response("First"));
});
afterEach(async () => {
  await act(async () => {
    renderer?.unmount();
  });
  renderer = undefined;
  cache.dispose();
  vi.useRealTimers();
});

describe("online shelf search lifecycle", () => {
  it("hides another backend's result immediately and rejects its late response", async () => {
    await mount();
    expect(model.data.items[0].title).toBe("First");
    let finishOld!: (value: ReturnType<typeof response>) => void;
    search.mockImplementationOnce(
      () =>
        new Promise((done) => {
          finishOld = done;
        }),
    );
    query = "changed";
    await act(async () => {
      renderer!.update(<View />);
    });
    await tick();
    let finishNew!: (value: ReturnType<typeof response>) => void;
    search.mockImplementationOnce(
      () =>
        new Promise((done) => {
          finishNew = done;
        }),
    );
    await act(async () => {
      cache.setScope("user:server-b");
    });
    expect(model.data.items).toEqual([]);
    await tick();
    await act(async () => {
      finishNew(response("New server"));
    });
    await act(async () => {
      finishOld(response("Old server"));
    });
    expect(model.data.items.map((item) => item.title)).toEqual(["New server"]);
    await act(async () => {
      cache.setScope(null);
    });
    expect(model.data.items).toEqual([]);
    await tick();
    expect(search).toHaveBeenCalledTimes(3);
  });

  it("rereads the loaded window when committed membership changes without retyping", async () => {
    search.mockResolvedValueOnce(response("First", true));
    await mount();
    search.mockResolvedValueOnce(response("Second"));
    await act(async () => {
      await model.actions.loadMore();
    });
    expect(model.data.items.map((item) => item.title)).toEqual([
      "First",
      "Second",
    ]);
    search.mockResolvedValueOnce(response("Second"));
    revision++;
    await act(async () => {
      renderer!.update(<View />);
    });
    await tick();
    expect(search.mock.calls[2][0]).toMatchObject({
      itemsOffset: 0,
      itemsLimit: 2,
      searchQuery: "book",
    });
    expect(model.data.items.map((item) => item.title)).toEqual(["Second"]);
  });

  it("keeps a resolved no-match state visible while rereading the same query", async () => {
    search.mockResolvedValueOnce({
      sources: response("First").sources.map((source) => ({
        ...source,
        item_count: 0,
        items: [],
      })),
    });
    await mount();
    expect(model.data.items).toEqual([]);
    expect(model.data.isInitialLoading).toBe(false);

    search.mockResolvedValueOnce(response("New book"));
    revision++;
    await act(async () => {
      renderer!.update(<View />);
    });
    expect(model.data.isInitialLoading).toBe(false);
    expect(model.data.items).toEqual([]);
    await tick();
    expect(model.data.items.map((item) => item.title)).toEqual(["New book"]);
  });

  it("retains valid search rows on page failure and only retries explicitly", async () => {
    search.mockResolvedValueOnce(response("First", true));
    await mount();
    search.mockRejectedValueOnce(new Error("unavailable"));
    await act(async () => {
      await model.actions.loadMore();
    });
    expect(model.data.items[0].title).toBe("First");
    expect(model.data.error).toBeTruthy();
    await act(async () => {
      await model.actions.loadMore();
    });
    expect(search).toHaveBeenCalledTimes(2);
    search.mockResolvedValueOnce(response("Second"));
    await act(async () => {
      await model.actions.retry();
    });
    expect(search.mock.calls[2][0].itemsOffset).toBe(1);
    expect(model.data.items.map((item) => item.title)).toEqual([
      "First",
      "Second",
    ]);
    expect(model.data.error).toBeNull();
  });

  it("keeps populated results on a reread failure and retries the window, not the next page", async () => {
    search.mockResolvedValueOnce(response("First", true));
    await mount();

    search.mockRejectedValueOnce(new Error("unavailable"));
    revision++;
    await act(async () => {
      renderer!.update(<View />);
    });
    await tick();
    expect(model.data.items[0].title).toBe("First");
    expect(model.data.error).toBeTruthy();

    search.mockResolvedValueOnce(response("Second"));
    await act(async () => {
      await model.actions.retry();
    });
    await tick();
    expect(search.mock.calls[2][0].itemsOffset).toBe(0);
    expect(model.data.items.map((item) => item.title)).toEqual(["Second"]);
    expect(model.data.error).toBeNull();
  });

  it("retries a failed initial search and does not carry its error into a new account", async () => {
    search.mockRejectedValueOnce(new Error("unavailable"));
    await mount();
    expect(model.data.error).toBeTruthy();
    expect(model.data.isInitialLoading).toBe(false);
    await act(async () => {
      await model.actions.retry();
    });
    await tick();
    expect(model.data.items[0].title).toBe("First");
    await act(async () => {
      cache.setScope("another-user");
    });
    expect(model.data.error).toBeNull();
    expect(model.data.items).toEqual([]);
  });
});
