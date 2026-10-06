import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createCacheScope } from "../clientCache/identity";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import { useLibraryCollectionsReadModel } from "./useLibraryCollectionsReadModel";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
let local: Awaited<ReturnType<typeof createHookLocalDataFixture>>;

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const sourceId = "builtin:visual-reading:local";
const library = {
  sources: [
    {
      source_db_id: 2,
      source_id: sourceId,
      source_type: "visual-reading",
      title: "Comics",
      item_count: 2,
      library_collections: [
        {
          collection_db_id: 1,
          collection_key: "intent:series",
          title: "Series",
          item_count: 2,
          origin: "intent_llm",
          pinned_home: false,
          match_rules: { item_ids: ["comic-1", "comic-2"] },
        },
      ],
      classification_status: {
        status: "awaiting_manual",
        pending_item_count: 1,
      },
      items: [],
    },
  ],
};

let cache: ClientReadCache;
let runtime: ReturnType<typeof createClientReadQueryClient>;
let request: ReturnType<
  typeof vi.fn<(path: string, init?: RequestInit) => Promise<Response>>
>;
let renderer: ReactTestRenderer | undefined;
let model: ReturnType<typeof useLibraryCollectionsReadModel>;

function View() {
  model = useLibraryCollectionsReadModel({
    cache,
    request,
    locale: "en-US",
    sourceId,
    queryClient: runtime.client,
  });
  return <>{model.data.source?.title ?? "empty"}</>;
}

async function flush() {
  await act(async () => {
    for (let index = 0; index < 10; index += 1)
      await vi.advanceTimersByTimeAsync(1);
  });
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  const log = console.error;
  vi.spyOn(console, "error").mockImplementation((...args) => {
    if (!String(args[0]).includes("react-test-renderer is deprecated"))
      log(...args);
  });
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://backend.test", "alice"));
  local = await createHookLocalDataFixture(cache);
  runtime = createClientReadQueryClient(cache);
  request = vi.fn(async () => Response.json(library));
});

afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  runtime.dispose();
  local.dispose();
  cache.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("library collection metadata read model", () => {
  it("loads collection metadata and state without requesting catalog pages", async () => {
    await act(async () => {
      renderer = create(<View />);
    });
    await flush();

    expect(model.data.source?.library_collections?.[0].title).toBe("Series");
    expect(model.data.source?.classification_status).toEqual({
      status: "awaiting_manual",
      pending_item_count: 1,
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(
      request.mock.calls.every(([path]) =>
        path.includes("items_limit=0&include_collections=true"),
      ),
    ).toBe(true);
  });
});
