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
  localOnly: false,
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
  getDesktopLocalAuthRuntime: () =>
    transport.localOnly ? { profileId: "local-owner" } : null,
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
  transport.localOnly = false;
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

describe("Web/Desktop account removal eligibility", () => {
  it("uses exact operator/managed backend IDs, excluding RSS, downloads, and unrelated same-ID local books", async () => {
    rows = [
      { ...book(" same-id "), source_kind: "operator" },
      book("managed-id"),
      { ...book("rss-id"), source_kind: "rss" },
    ];
    transport.local.mockResolvedValue({
      sharesActiveBackend: false,
      items: [
        {
          ...book("same-id"),
          source_kind: "operator",
          title: "Unrelated local edition",
        },
        book("device-only"),
      ],
    });
    transport.downloads.mockResolvedValue([
      { parentId: "download-only", parentTitle: "Retained download" },
    ]);
    const view = renderHook(() => useWebAudiobookLibrary());
    await waitFor(() => expect(view.result.current.data.books).toHaveLength(6));
    expect([...view.result.current.data.removableLibraryEntryIds]).toEqual([
      ["remote:same-id", " same-id "],
      ["remote:managed-id", "managed-id"],
    ]);
    expect(
      view.result.current.data.removableLibraryEntryIds.has("local:same-id"),
    ).toBe(false);
    expect(
      view.result.current.data.removableLibraryEntryIds.has(
        "local:device-only",
      ),
    ).toBe(false);
    expect(
      view.result.current.data.removableLibraryEntryIds.has(
        "remote:download-only",
      ),
    ).toBe(false);
    expect(
      view.result.current.data.removableLibraryEntryIds.has("remote:rss-id"),
    ).toBe(false);
  });

  it("allows a proven cross-plane merged book using the backend ID", async () => {
    rows = [
      {
        ...book("mirror"),
        canonical_id: "edition-proof",
        source_kind: "operator",
      } as ReturnType<typeof book>,
    ];
    transport.local.mockResolvedValue({
      sharesActiveBackend: false,
      items: [{ ...book("mirror"), canonical_id: "edition-proof" }],
    });
    const view = renderHook(() => useWebAudiobookLibrary());
    await waitFor(() => expect(view.result.current.data.books).toHaveLength(1));
    await waitFor(() =>
      expect(view.result.current.data.books[0].availability).toEqual([
        "local",
        "remote",
      ]),
    );
    expect([...view.result.current.data.removableLibraryEntryIds]).toEqual([
      [view.result.current.data.books[0].catalog_key, "mirror"],
    ]);
  });

  it("does not infer Local-Only removal from discovery before the authoritative core is admitted", async () => {
    transport.localOnly = true;
    transport.local.mockResolvedValue({
      sharesActiveBackend: true,
      items: [
        { ...book("local-operator"), managed: false, source_kind: "operator" },
      ],
    });
    let admit!: (response: Response) => void;
    transport.request.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          admit = resolve;
        }),
    );
    const view = renderHook(() => useWebAudiobookLibrary());
    await waitFor(() => expect(view.result.current.data.books).toHaveLength(1));
    expect(view.result.current.data.removableLibraryEntryIds.size).toBe(0);
    await act(async () =>
      admit(
        Response.json({
          items: [
            {
              ...book("local-operator"),
              managed: false,
              source_kind: "operator",
            },
          ],
        }),
      ),
    );
    await waitFor(() =>
      expect([...view.result.current.data.removableLibraryEntryIds]).toEqual([
        ["local:local-operator", "local-operator"],
      ]),
    );
    expect(view.result.current.data.books[0].availability).toEqual(["local"]);
    transport.request.mockResolvedValueOnce(Response.json({ items: [] }));
    await act(async () => {
      await view.result.current.actions.refresh();
    });
    expect(view.result.current.data.books).toEqual([]);
    expect(view.result.current.data.removableLibraryEntryIds.size).toBe(0);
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
