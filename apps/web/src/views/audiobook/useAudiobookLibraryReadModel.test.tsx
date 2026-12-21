// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authService,
  notifyContentUploadBatchCompleted,
  publishApiMutation,
  type AudiobookLibraryItem,
} from "@lumoralingo/api";
import {
  useAudiobookLibraryReadModel as useSharedAudiobookLibrary,
  useContentUploadShelfRefresh,
  useComicLibraryReadModel,
} from "@lumoralingo/shared";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@lumoralingo/shared/client-cache";
import {
  audiobookShelfLocalResource,
  LocalDataError,
  registerLibraryPreparation,
} from "@lumoralingo/shared/local-data";
import {
  createWebLocalFixture,
  type WebLocalFixture,
} from "../../test/localDataFixture";
import { createClientReadQueryClient } from "../../../../../packages/shared/src/hooks/clientReadQueryLifecycle";

const transport = vi.hoisted(() => ({
  request: vi.fn(),
  route: vi.fn(),
  local: vi.fn(),
  downloads: vi.fn(),
  localOnly: false,
}));
vi.mock("@lumoralingo/i18n/react", () => ({
  useI18n: () => ({ locale: "en-US" }),
}));
vi.mock("../../api/auth", () => ({ authFetch: transport.route }));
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

let business: WebLocalFixture;
let unregisterLibrary: () => void;
let cache: ClientReadCache;
let queries: ReturnType<typeof createClientReadQueryClient>;
let owner: string;
let epoch: number;
let rows: ReturnType<typeof book>[];
function book(id: string): AudiobookLibraryItem {
  return {
    id,
    title: id,
    source_kind: "managed",
    author: null,
    publisher: null,
    description: null,
    language: null,
    canonical_id: null,
    cover_image_url: null,
    feed_id: null,
    provenance_label: "Managed library",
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
    request: transport.route,
    locale: "en-US",
  });
}
beforeEach(async () => {
  vi.clearAllMocks();
  transport.request.mockReset();
  transport.route.mockReset();
  transport.local.mockReset();
  transport.downloads.mockReset();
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
  cache.setScope(createCacheScope("https://backend.test", owner));
  business = await createWebLocalFixture(cache);
  unregisterLibrary = registerLibraryPreparation(
    business.runtime,
    transport.route,
  );
  queries = createClientReadQueryClient(cache);
  transport.local.mockResolvedValue(null);
  transport.downloads.mockResolvedValue([]);
  // Ordinary registered directory preparation is independent of these shelf
  // acquisitions. Route it separately so shelf request bounds remain exact.
  transport.route.mockImplementation((path: string, init?: RequestInit) =>
    path.startsWith("/api/content/local-source-library")
      ? Promise.resolve(Response.json({ sources: [] }))
      : transport.request(path, init),
  );
  transport.request.mockImplementation(async (path: string) => {
    const params = new URL(path, "https://backend.test").searchParams;
    const limit = Number(params.get("limit")),
      offset = Number(params.get("offset"));
    return Response.json({
      items: rows.slice(offset, offset + limit),
      total: rows.length,
      limit,
      offset,
    });
  });
});
afterEach(() => {
  cleanup();
  queries.dispose();
  unregisterLibrary();
  business.dispose();
  cache.dispose();
  vi.restoreAllMocks();
});

describe.each([
  { name: "Web/Desktop", hook: useWebAudiobookLibrary },
  { name: "shared Mobile", hook: useSharedShelf },
])("$name audiobook shelf", ({ hook }) => {
  it("refreshes a completed own-account batch, not foreign batches or the device catalog", async () => {
    const view = renderHook(() => hook());
    // An empty shelf can already be visible while the first sync is running.
    // A notification alone would join that read instead of starting a new one.
    await waitFor(() => {
      expect(view.result.current.data.isLoading).toBe(false);
      expect(view.result.current.data.isRefreshing).toBe(false);
    });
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
    await waitFor(() => {
      expect(view.result.current.data.books).toHaveLength(1);
      expect(view.result.current.data.isRefreshing).toBe(false);
    });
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

it.each(["backend", "local", "downloads"])(
  "does not declare an empty union while its %s owner is pending",
  async (pendingOwner) => {
    let release!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    transport.local.mockResolvedValue({
      sharesActiveBackend: false,
      items: [],
    });
    const owner =
      pendingOwner === "backend"
        ? transport.request
        : pendingOwner === "local"
          ? transport.local
          : transport.downloads;
    owner.mockReturnValue(pending);
    const view = renderHook(() => useWebAudiobookLibrary());
    await waitFor(() => expect(view.result.current.data.hasContent).toBe(true));
    expect(view.result.current.data.books).toEqual([]);
    expect(view.result.current.data.isLoading).toBe(true);
    expect(view.result.current.data.isComplete).toBe(false);
    await act(async () =>
      release(
        pendingOwner === "backend"
          ? Response.json({
              items: [book("later")],
              total: 1,
              limit: 50,
              offset: 0,
            })
          : pendingOwner === "local"
            ? { sharesActiveBackend: false, items: [book("later")] }
            : [{ parentId: "later", parentTitle: "later" }],
      ),
    );
    await waitFor(() => expect(view.result.current.data.books).toHaveLength(1));
    await waitFor(() => expect(view.result.current.data.isComplete).toBe(true));
    expect(view.result.current.data.isLoading).toBe(false);
  },
);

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
    await waitFor(() => expect(transport.local).toHaveBeenCalled());
    // Discovery cannot stand in for SQL membership while admission is pending;
    // otherwise a cold persisted denial would briefly resurrect these cards.
    expect(view.result.current.data.books).toEqual([]);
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
          total: 1,
          limit: 50,
          offset: 0,
        }),
      ),
    );
    await waitFor(() =>
      expect([...view.result.current.data.removableLibraryEntryIds]).toEqual([
        ["local:local-operator", "local-operator"],
      ]),
    );
    expect(view.result.current.data.books[0].availability).toEqual(["local"]);
    transport.request.mockResolvedValueOnce(
      Response.json({ items: [], total: 0, limit: 50, offset: 0 }),
    );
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
      request: transport.route,
      locale: "en-US",
    }),
  );
  await waitFor(() => {
    expect(view.result.current.data.hasState).toBe(true);
    expect(view.result.current.data.isRefreshing).toBe(false);
  });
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
  const synchronize = vi.spyOn(business.runtime, "synchronize");
  act(() => notifyContentUploadBatchCompleted("account-b"));
  expect(transport.request).toHaveBeenCalledTimes(2);
  expect(synchronize).not.toHaveBeenCalled();
  act(() => notifyContentUploadBatchCompleted("account-a"));
  // The own-account notification synchronously launches both real owners; await
  // their SQL publication rather than initiating another refresh in the test.
  expect(
    synchronize.mock.calls.map(([resource, force]) => [resource.id, force]),
  ).toEqual([
    ["library:comic-shelf:v1", true],
    ["library:comic-display-state:v1", true],
  ]);
  await act(async () => {
    await Promise.all(synchronize.mock.results.map(({ value }) => value));
  });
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

async function reopenBusiness(available = false) {
  cleanup();
  queries.dispose();
  unregisterLibrary();
  cache.dispose();
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://backend.test", owner));
  await business.reopen(cache, available);
  queries = createClientReadQueryClient(cache);
  unregisterLibrary = registerLibraryPreparation(
    business.runtime,
    transport.route,
  );
}

function threeBooks() {
  return [
    { ...book("managed-one"), title: "Private managed one" },
    { ...book("managed-two"), title: "Private managed two" },
    {
      ...book("rss-book"),
      title: "RSS complete edition",
      source_kind: "rss" as const,
      managed: true,
      feed_id: 47,
      track_count: 343,
      provenance_label: "RSS audiobook",
    },
  ];
}
async function savedBooks() {
  return (
    (
      await audiobookShelfLocalResource(transport.route).read(
        await business.runtime.context(),
      )
    ).data?.items ?? []
  );
}
async function refreshFailure(refresh: () => Promise<unknown>) {
  let failure: unknown;
  await act(async () => {
    await refresh().catch((error: unknown) => {
      failure = error;
    });
  });
  return failure;
}

// Every restart below closes the real file-backed SQLite connection and creates
// NEW cache admission and QueryClient. No merged device/download view is stored.
describe("Web/Desktop dedicated business shelf", () => {
  it("restores two private managed books and RSS 343-chapter provenance without device/download files", async () => {
    rows = threeBooks();
    Object.assign(rows[2], {
      provider_job: "backend-private-job",
      track_statuses: { 1: "pending" },
    });
    transport.localOnly = true;
    transport.local.mockResolvedValue({
      sharesActiveBackend: true,
      items: [
        {
          ...book("device-stale"),
          local_path: "/private/local-audio",
          pending_job: "local-private-job",
        },
      ],
    });
    const online = renderHook(() => useWebAudiobookLibrary());
    await waitFor(() =>
      expect(online.result.current.data.books).toHaveLength(3),
    );
    expect(online.result.current.data.books).toMatchObject([
      {
        id: "managed-one",
        title: "Private managed one",
        source_kind: "managed",
        origin: "remote",
        availability: ["remote"],
      },
      {
        id: "managed-two",
        title: "Private managed two",
        source_kind: "managed",
        origin: "remote",
        availability: ["remote"],
      },
      {
        id: "rss-book",
        managed: true,
        source_kind: "rss",
        subscribed: true,
        feed_id: 47,
        track_count: 343,
        provenance_label: "RSS audiobook",
        origin: "remote",
        availability: ["remote"],
      },
    ]);
    expect((await savedBooks()).map((row) => row.id)).toEqual([
      "managed-one",
      "managed-two",
      "rss-book",
    ]);
    const entities = await (
      await business.runtime.context()
    ).query({ collection: "library-items", limit: 20 });
    expect(JSON.stringify(entities.records)).not.toMatch(
      /private-job|pending_job|local_path|track_statuses|catalog_key|availability|\/private\/local-audio/,
    );
    expect(
      (
        await (
          await business.runtime.context()
        ).query({ collection: "resource-snapshots", limit: 20 })
      ).records,
    ).toEqual([]);
    const reads = transport.request.mock.calls.length;
    await reopenBusiness();
    transport.request.mockRejectedValue(
      new TypeError("offline private transport details"),
    );
    const offline = renderHook(() => useWebAudiobookLibrary());
    await waitFor(() =>
      expect(offline.result.current.data.books).toHaveLength(3),
    );
    expect(
      offline.result.current.data.books.map((row) => row.catalog_key),
    ).toEqual(["remote:managed-one", "remote:managed-two", "remote:rss-book"]);
    expect(offline.result.current.data.books[2]).toMatchObject({
      managed: true,
      source_kind: "rss",
      subscribed: true,
      feed_id: 47,
      track_count: 343,
      provenance_label: "RSS audiobook",
    });
    expect([...offline.result.current.data.removableLibraryEntryIds]).toEqual([
      ["remote:managed-one", "managed-one"],
      ["remote:managed-two", "managed-two"],
    ]);
    expect(transport.request).toHaveBeenCalledTimes(reads);
    expect(transport.downloads).toHaveReturned();
  });

  it("rejects explicit refresh with a safe owner error while preserving committed metadata and reloading independent planes", async () => {
    rows = threeBooks();
    const view = renderHook(() => useWebAudiobookLibrary());
    await waitFor(() => expect(view.result.current.data.books).toHaveLength(3));
    const localReads = transport.local.mock.calls.length,
      downloadReads = transport.downloads.mock.calls.length;
    transport.request.mockResolvedValueOnce(
      new Response("private backend detail", { status: 503 }),
    );
    const failure = await refreshFailure(view.result.current.actions.refresh);
    expect(failure).toMatchObject({ code: "unavailable" });
    expect(String(failure)).not.toContain("private backend detail");
    expect(view.result.current.data.books.map((row) => row.id)).toEqual([
      "managed-one",
      "managed-two",
      "rss-book",
    ]);
    expect(view.result.current.data.removableLibraryEntryIds.size).toBe(2);
    expect(transport.local).toHaveBeenCalledTimes(localReads + 1);
    expect(transport.downloads).toHaveBeenCalledTimes(downloadReads + 1);
    transport.request.mockRejectedValueOnce(
      new TypeError("https://private.test/token=secret"),
    );
    expect(
      await refreshFailure(view.result.current.actions.refresh),
    ).toMatchObject({ code: "unavailable" });
    expect(String(view.result.current.data.failure)).not.toContain(
      "private.test",
    );
    await reopenBusiness();
    const restored = renderHook(() => useWebAudiobookLibrary());
    await waitFor(() =>
      expect(restored.result.current.data.books).toHaveLength(3),
    );
    expect(restored.result.current.data.failure).toBeNull();
  });

  it.each([403, 404, 410])(
    "persists HTTP %s withdrawal across restart without loopback/download resurrection, until explicit retry",
    async (status) => {
      rows = threeBooks();
      transport.localOnly = true;
      transport.local.mockResolvedValue({
        sharesActiveBackend: true,
        items: rows,
      });
      transport.downloads.mockResolvedValue([
        {
          parentId: "rss-book",
          parentTitle: "Retained RSS metadata",
          chapterCount: 343,
        },
      ]);
      const view = renderHook(() => useWebAudiobookLibrary());
      await waitFor(() =>
        expect(view.result.current.data.books).toHaveLength(3),
      );
      await waitFor(() =>
        expect(view.result.current.data.books[2].downloaded_track_count).toBe(
          1,
        ),
      );
      transport.request.mockResolvedValueOnce(
        new Response("private denied body", { status }),
      );
      const failure = await refreshFailure(view.result.current.actions.refresh);
      expect(failure).toMatchObject({
        code: status === 403 ? "forbidden" : "not-found",
      });
      await waitFor(() =>
        expect(view.result.current.data.failure).toBeInstanceOf(LocalDataError),
      );
      expect(view.result.current.data.books).toEqual([]);
      expect(view.result.current.data.removableLibraryEntryIds.size).toBe(0);
      const reads = transport.request.mock.calls.length;
      await reopenBusiness(true);
      const restored = renderHook(() => useWebAudiobookLibrary());
      expect(restored.result.current.data.books).toEqual([]);
      await waitFor(() =>
        expect(restored.result.current.data.failure).toMatchObject({
          code: "restricted",
        }),
      );
      await waitFor(() => expect(transport.local).toHaveBeenCalledTimes(3));
      expect(restored.result.current.data.books).toEqual([]);
      expect(restored.result.current.data.removableLibraryEntryIds.size).toBe(
        0,
      );
      expect(restored.result.current.data.isLoading).toBe(false);
      expect(transport.request).toHaveBeenCalledTimes(reads);
      await act(async () => {
        await restored.result.current.actions.refresh();
      });
      await waitFor(() =>
        expect(restored.result.current.data.books).toHaveLength(3),
      );
      expect(restored.result.current.data.removableLibraryEntryIds.size).toBe(
        2,
      );
    },
  );

  it("keeps genuine other-backend local/download owners ephemeral through restart and same-ID collision", async () => {
    rows = [book("collision")];
    transport.local.mockResolvedValue({
      sharesActiveBackend: false,
      items: [
        {
          ...book("collision"),
          title: "Unrelated local edition",
          local_path: "/private/device",
        },
      ],
    });
    transport.downloads.mockResolvedValue([
      {
        parentId: "retained-rss",
        parentTitle: "Retained RSS edition",
        chapterCount: 343,
      },
    ]);
    const online = renderHook(() => useWebAudiobookLibrary());
    await waitFor(() =>
      expect(online.result.current.data.books).toHaveLength(3),
    );
    await savedBooks();
    await reopenBusiness();
    const restored = renderHook(() => useWebAudiobookLibrary());
    await waitFor(() =>
      expect(restored.result.current.data.books).toHaveLength(3),
    );
    expect(
      restored.result.current.data.books.map((row) => row.catalog_key),
    ).toEqual(["local:collision", "remote:collision", "remote:retained-rss"]);
    expect([...restored.result.current.data.removableLibraryEntryIds]).toEqual([
      ["remote:collision", "collision"],
    ]);
    expect(await savedBooks()).toMatchObject([{ id: "collision" }]);
    expect(await savedBooks()).toHaveLength(1);
  });

  it("does not publish late loopback/download results across cache A-to-B-to-A admission", async () => {
    rows = [book("initial")];
    const view = renderHook(() => useWebAudiobookLibrary());
    await waitFor(() => expect(view.result.current.data.books).toHaveLength(1));
    let releaseLocal!: (value: unknown) => void;
    let releaseDownloads!: (value: unknown) => void;
    transport.local.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseLocal = resolve;
        }),
    );
    transport.downloads.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseDownloads = resolve;
        }),
    );
    let oldRefresh!: Promise<unknown>;
    act(() => {
      oldRefresh = view.result.current.actions
        .refresh()
        .catch((error: unknown) => error);
    });
    await waitFor(() => {
      expect(releaseLocal).toBeTypeOf("function");
      expect(releaseDownloads).toBeTypeOf("function");
    });
    transport.local.mockResolvedValue({
      sharesActiveBackend: false,
      items: [book("current-device")],
    });
    transport.downloads.mockResolvedValue([
      {
        parentId: "current-download",
        parentTitle: "Current retained download",
      },
    ]);
    rows = [book("current-backend")];
    // Keep the transport guard's test epoch unchanged: immutable cache admission
    // alone must fence this ABA, even though the final scope string is identical.
    act(() => {
      cache.setScope(createCacheScope("https://backend.test", "account-b"));
      cache.setScope(createCacheScope("https://backend.test", owner));
    });
    await waitFor(() =>
      expect(view.result.current.data.books.map((row) => row.id)).toEqual([
        "current-device",
        "current-backend",
        "current-download",
      ]),
    );
    await act(async () => {
      releaseLocal({
        sharesActiveBackend: false,
        items: [book("retired-device")],
      });
      releaseDownloads([
        {
          parentId: "retired-download",
          parentTitle: "Retired retained download",
        },
      ]);
      await oldRefresh;
    });
    expect(view.result.current.data.books.map((row) => row.id)).toEqual([
      "current-device",
      "current-backend",
      "current-download",
    ]);
    expect([...view.result.current.data.removableLibraryEntryIds]).toEqual([
      ["remote:current-backend", "current-backend"],
    ]);
  });

  it("keeps explicit removal durable and fences an older refresh instead of resurrecting sidecar discovery", async () => {
    rows = threeBooks();
    transport.localOnly = true;
    transport.local.mockResolvedValue({
      sharesActiveBackend: true,
      items: rows,
    });
    const view = renderHook(() => useWebAudiobookLibrary());
    await waitFor(() => expect(view.result.current.data.books).toHaveLength(3));
    let release!: (response: Response) => void;
    transport.request.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    let refresh!: Promise<unknown>;
    act(() => {
      refresh = view.result.current.actions
        .refresh()
        .catch((error: unknown) => error);
    });
    await waitFor(() => expect(release).toBeTypeOf("function"));
    act(() =>
      publishApiMutation(
        cache.getScope()!,
        "DELETE",
        "/api/content/library-entries/audiobook/managed-one",
      ),
    );
    await waitFor(() =>
      expect(view.result.current.data.books.map((row) => row.id)).toEqual([
        "managed-two",
        "rss-book",
      ]),
    );
    expect((await savedBooks()).map((row) => row.id)).toEqual([
      "managed-two",
      "rss-book",
    ]);
    let failure: unknown;
    await act(async () => {
      release(Response.json({ items: rows, total: 3, limit: 50, offset: 0 }));
      failure = await refresh;
    });
    expect(failure).toMatchObject({ code: "conflict" });
    expect(view.result.current.data.books.map((row) => row.id)).toEqual([
      "managed-two",
      "rss-book",
    ]);
    await reopenBusiness();
    const restored = renderHook(() => useWebAudiobookLibrary());
    await waitFor(() =>
      expect(restored.result.current.data.books).toHaveLength(2),
    );
    expect([...restored.result.current.data.removableLibraryEntryIds]).toEqual([
      ["remote:managed-two", "managed-two"],
    ]);
    rows = rows.filter((row) => row.id !== "managed-one");
    business.runtime.setAvailable(true);
    await act(async () => {
      await restored.result.current.actions.refresh();
    });
    expect(restored.result.current.data.books.map((row) => row.id)).toEqual([
      "managed-two",
      "rss-book",
    ]);
  });
});

it("fences a retired A-to-B-to-A subscription and releases it on unmount", () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  const view = renderHook(() => useContentUploadShelfRefresh(cache, refresh));
  act(() => {
    epoch++;
    cache.setScope(createCacheScope("https://backend.test", "account-b"));
    cache.setScope(createCacheScope("https://backend.test", "account-a"));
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
