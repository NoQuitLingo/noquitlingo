// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authService,
  notifyContentUploadBatchCompleted,
} from "@lumoralingo/api";
import {
  useAudiobookLibraryReadModel as useSharedAudiobookLibrary,
  useContentUploadShelfRefresh,
  useComicLibraryReadModel,
} from "@lumoralingo/shared";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { createClientReadQueryClient } from "../../../../../packages/shared/src/hooks/clientReadQueryLifecycle";

const transport = vi.hoisted(() => ({
  request: vi.fn(),
  local: vi.fn(),
  downloads: vi.fn(),
}));
vi.mock("@lumoralingo/i18n/react", () => ({
  useI18n: () => ({ locale: "en-US" }),
}));
vi.mock("../../api/auth", () => ({ authFetch: transport.request }));
vi.mock("../../api/audiobook", async (load) => ({
  ...(await load<object>()),
  listDesktopLocalAudiobooks: transport.local,
}));
vi.mock("../../api/audiobookLocalContent", () => ({
  desktopLocalAudiobookSharesActiveBackend: async () => false,
}));
vi.mock("../../utils/desktopLocalAuthRuntime", () => ({
  getDesktopLocalAuthRuntime: () => null,
}));
vi.mock("../../utils/audiobookDownloads", () => ({
  listAudiobookDownloads: transport.downloads,
  subscribeAudiobookDownloads: () => () => {},
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => cache,
  getWebClientReadQueryClient: () => queries.client,
}));
import { useAudiobookLibraryReadModel as useWebAudiobookLibrary } from "./useAudiobookLibraryReadModel";

let cache: ClientReadCache;
let queries: ReturnType<typeof createClientReadQueryClient>;
let owner: string;
let epoch: number;
let rows: ReturnType<typeof book>[];
function book(id: string) {
  return {
    id,
    title: id,
    source_kind: "managed",
    managed: true,
    subscribed: true,
    track_count: 2,
    has_subtitles: false,
    transcript_status: "none",
  };
}
function useSharedShelf() {
  return useSharedAudiobookLibrary({
    cache,
    queryClient: queries.client,
    request: transport.request,
    locale: "en-US",
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  owner = "account-a";
  epoch = 1;
  rows = [];
  vi.spyOn(authService, "getSessionScope").mockImplementation(() => owner);
  vi.spyOn(authService, "captureRuntimeGuard").mockImplementation(() => {
    const current = epoch;
    return () => epoch === current;
  });
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("cache-a");
  queries = createClientReadQueryClient(cache);
  transport.local.mockResolvedValue(null);
  transport.downloads.mockResolvedValue([]);
  transport.request.mockImplementation(async () =>
    Response.json({ items: rows, total: rows.length, limit: 200, offset: 0 }),
  );
});
afterEach(() => {
  cleanup();
  queries.dispose();
  cache.dispose();
  vi.restoreAllMocks();
});

describe.each([
  { name: "Web/Desktop", hook: useWebAudiobookLibrary },
  { name: "shared Mobile", hook: useSharedShelf },
])("$name audiobook shelf", ({ hook }) => {
  it("refreshes a completed own-account batch, not foreign batches or the device catalog", async () => {
    const view = renderHook(() => hook());
    await waitFor(() => expect(view.result.current.data.isLoading).toBe(false));
    expect(view.result.current.data.books).toEqual([]);
    expect(transport.request).toHaveBeenCalledTimes(1);
    const localReads = transport.local.mock.calls.length;
    const downloadReads = transport.downloads.mock.calls.length;
    rows = [book("newly-imported")];
    act(() => notifyContentUploadBatchCompleted("account-b"));
    expect(transport.request).toHaveBeenCalledTimes(1);
    act(() => notifyContentUploadBatchCompleted("account-a"));
    await waitFor(() =>
      expect(view.result.current.data.books.map((row) => row.id)).toEqual([
        "newly-imported",
      ]),
    );
    expect(transport.request).toHaveBeenCalledTimes(2);
    expect(transport.local).toHaveBeenCalledTimes(localReads);
    expect(transport.downloads).toHaveBeenCalledTimes(downloadReads);
  });

  it("retains the admitted shelf when the optional completion refresh fails", async () => {
    rows = [book("retained")];
    const view = renderHook(() => hook());
    await waitFor(() => expect(view.result.current.data.books).toHaveLength(1));
    transport.request.mockRejectedValueOnce(new TypeError("offline"));
    act(() => notifyContentUploadBatchCompleted("account-a"));
    await waitFor(() => expect(view.result.current.data.failure).toBeTruthy());
    expect(view.result.current.data.books.map((row) => row.id)).toEqual([
      "retained",
    ]);
    expect(transport.request).toHaveBeenCalledTimes(2);
    rows = [book("retained"), book("newly-imported")];
    act(() => notifyContentUploadBatchCompleted("account-a"));
    await waitFor(() => expect(view.result.current.data.books).toHaveLength(2));
    expect(transport.request).toHaveBeenCalledTimes(3);
  });
});

it("refreshes both Comic catalog and progress after an own-account upload batch", async () => {
  let comics: object[] = [];
  transport.request.mockImplementation(async () =>
    Response.json({ items: comics }),
  );
  const view = renderHook(() =>
    useComicLibraryReadModel({
      cache,
      queryClient: queries.client,
      request: transport.request,
      locale: "en-US",
    }),
  );
  await waitFor(() => expect(view.result.current.data.hasState).toBe(true));
  expect(view.result.current.data.items).toEqual([]);
  expect(transport.request).toHaveBeenCalledTimes(2);
  comics = [
    {
      id: "new-comic",
      source_id: "comic:new-comic:0",
      title: "New comic",
      page_count: 2,
      progress: {
        source_id: "comic:new-comic:0",
        source_type: "comic",
        anchor: { kind: "page", index: 1 },
        is_completed: false,
        updated_at: null,
        completed_at: null,
      },
    },
  ];
  act(() => notifyContentUploadBatchCompleted("account-b"));
  expect(transport.request).toHaveBeenCalledTimes(2);
  act(() => notifyContentUploadBatchCompleted("account-a"));
  await waitFor(() =>
    expect(view.result.current.data.items).toMatchObject([
      {
        id: "new-comic",
        progressKnown: true,
        progress: { anchor: { kind: "page", index: 1 } },
      },
    ]),
  );
  expect(transport.request).toHaveBeenCalledTimes(4);
});

it("fences a retired A-to-B-to-A subscription and releases it on unmount", () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  const view = renderHook(() => useContentUploadShelfRefresh(cache, refresh));
  act(() => {
    epoch++;
    cache.setScope("cache-b");
    cache.setScope("cache-a");
    // Before React commits the replacement effect, the old callback is retired.
    notifyContentUploadBatchCompleted("account-a");
  });
  expect(refresh).not.toHaveBeenCalled();
  act(() => notifyContentUploadBatchCompleted("account-a"));
  expect(refresh).toHaveBeenCalledTimes(1);
  view.unmount();
  notifyContentUploadBatchCompleted("account-a");
  expect(refresh).toHaveBeenCalledTimes(1);
});
