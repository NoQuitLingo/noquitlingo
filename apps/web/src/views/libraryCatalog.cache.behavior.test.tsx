// @vitest-environment jsdom
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { authService } from "@lumoralingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
  type ClientCacheStorage,
} from "@lumoralingo/shared/client-cache";
import {
  AUDIOBOOK_SHELF_ID,
  COMIC_SHELF_ID,
  COMIC_DISPLAY_STATE_ID,
  audiobookShelfLocalResource,
  comicShelfLocalResource,
  comicDisplayStateLocalResource,
  registerLibraryPreparation,
  type PreparationRecipe,
} from "@lumoralingo/shared/local-data";
import {
  createWebLocalFixture,
  businessJson,
  type WebLocalFixture,
} from "../test/localDataFixture";
let business: WebLocalFixture | undefined;
let unregisterLibrary: (() => void) | undefined;
let recipes: PreparationRecipe[] = [];
const aliceScope = createCacheScope("https://backend.test", "alice");
const mocks = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  client: null as unknown as QueryClient,
  request: vi.fn(),
  local: vi.fn(),
  shared: false,
  runtime: 0,
  now: 0,
}));
vi.mock("../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: { settings: { betaFeaturesEnabled: true } },
  }),
}));

vi.mock("../lib/webClientCache", () => ({
  getWebClientCache: () => mocks.cache,
  getWebClientReadQueryClient: () => mocks.client,
}));
vi.mock("../api/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/auth")>()),
  authFetch: mocks.request,
}));
vi.mock("../api/audiobookLocalContent", () => ({
  desktopLocalAudiobookSharesActiveBackend: async () => mocks.shared,
}));
vi.mock("../api/audiobook", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/audiobook")>()),
  listDesktopLocalAudiobooks: mocks.local,
}));
vi.mock("../components/layout/AppTopNav", () => ({ default: () => null }));
vi.mock("../context/AudiobookPlaybackContext", () => ({
  useAudiobookPlayback: () => ({
    book: null,
    contentOrigin: "remote",
    errorCode: null,
    isLoading: false,
    isPlaying: false,
    playChapter: vi.fn(),
    retry: vi.fn(),
    toggle: vi.fn(),
  }),
}));
vi.mock("../currentActivity/useDetailedActivitySource", () => ({
  useDetailedActivitySource: () => {},
}));
vi.mock("../utils/analyticsTracker", () => ({ trackEvent: vi.fn() }));
vi.mock("./navDashboard/coverCard", () => ({
  CoverArtwork: () => null,
  CoverCard: () => <div data-testid="audiobook-cover" />,
  backButtonClass: "",
  elevatedCardClass: "",
  titleGlyph: () => "AB",
  withTone: () => "",
}));
import AudiobookLibraryView from "./audiobook/AudiobookLibraryView";
import ComicLibraryView from "./comic/ComicLibraryView";
import { ToastProvider } from "../components/ui/Toast";
vi.mock("../api/comic", () => ({
  refreshVisualReadingIndex: vi.fn(async () => undefined),
}));

const books = [
  {
    id: "one",
    title: "Cached audiobook",
    author: "Author",
    track_count: 3,
    canonical_id: "edition-one",
    transcript_status: "completed",
    source_kind: "operator",
    managed: false,
    subscribed: false,
    has_subtitles: true,
  },
];
const comics = {
  items: [
    {
      id: "one",
      source_id: "comic:one:0",
      title: "Cached comic",
      page_count: 8,
      metadata: {},
      progress: null,
    },
  ],
};
async function runtime(
  storage: ClientCacheStorage = createMemoryCacheStorage(),
  available = true,
  scope = aliceScope,
) {
  unregisterLibrary?.();
  mocks.cache = new ClientReadCache(storage, { now: () => mocks.now });
  mocks.cache.setScope(scope);
  if (business) await business.reopen(mocks.cache, available);
  else business = await createWebLocalFixture(mocks.cache);
  mocks.client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // Observe registration without replacing any recipe implementation. Invoke
  // the actual bounded ordinary recipes below; never seed SQL or HTTP caches.
  const registered = vi.spyOn(business.runtime, "registerRecipe");
  unregisterLibrary = registerLibraryPreparation(
    business.runtime,
    mocks.request,
  );
  recipes = registered.mock.calls.map(([recipe]) => recipe);
}
async function restart(available = true) {
  const scope = mocks.cache.getScope()!;
  cleanup();
  mocks.client.clear();
  mocks.cache.dispose();
  // New disposable cache + QueryClient, same business SQLite filename.
  await runtime(createMemoryCacheStorage(), available, scope);
}
const directory = {
  sources: [
    {
      source_db_id: 1,
      source_id: "builtin:audiobook:local",
      source_type: "audiobook",
      title: "Audiobooks",
      item_count: books.length,
      items: [],
    },
    {
      source_db_id: 2,
      source_id: "builtin:visual-reading:local",
      source_type: "visual-reading",
      title: "Comics",
      item_count: comics.items.length,
      items: [],
    },
  ],
};
const isDirectory = (path: string) => path.includes("local-source-library");
function audiobookResponse(
  path: string,
  items: Record<string, unknown>[] = books,
) {
  const params = new URL(path, "https://backend.test").searchParams;
  const limit = Number(params.get("limit")),
    offset = Number(params.get("offset"));
  return businessJson({
    items: items.slice(offset, offset + limit),
    total: items.length,
    limit,
    offset,
  });
}
function response(path: string) {
  return isDirectory(path)
    ? businessJson(directory)
    : path.includes("audiobook/library")
      ? audiobookResponse(path)
      : businessJson(comics);
}
function resources(kind: "audiobook" | "comic") {
  return kind === "audiobook"
    ? [audiobookShelfLocalResource(mocks.request)]
    : [
        comicShelfLocalResource(mocks.request),
        comicDisplayStateLocalResource(mocks.request),
      ];
}
async function committedShelf(kind: "audiobook" | "comic", ids = ["one"]) {
  await waitFor(async () => {
    const context = await business!.runtime.context();
    for (const resource of resources(kind)) {
      const saved = await context.checkpoint(resource.id);
      expect(saved?.coverage).toBe("complete");
      expect(saved?.snapshot).toBeTruthy();
      expect(
        (await resource.read(context)).data?.items.map((row) => row.id),
      ).toEqual(ids);
      const members = (
        await context.query({
          collection: "library-memberships",
          parent: resource.id,
          limit: 200,
        })
      ).records.filter((row) => row.revision === saved!.snapshot);
      expect(members).toHaveLength(ids.length);
      const entities = (
        await context.query({
          collection: "library-items",
          parent: resource.id,
          limit: 200,
        })
      ).records.filter((row) => row.revision === saved!.snapshot);
      expect(
        entities.map((row) => (row.value as { id: string }).id).sort(),
      ).toEqual([...ids].sort());
      expect(business!.runtime.refreshState(resource.id)).not.toBe("running");
    }
  });
}
async function ordinaryPreparation(kind: "audiobook" | "comic") {
  const ids =
    kind === "audiobook"
      ? ["library:directory", AUDIOBOOK_SHELF_ID]
      : ["library:directory", COMIC_SHELF_ID, COMIC_DISPLAY_STATE_ID];
  await act(async () => {
    for (const id of ids) {
      const recipe = recipes.find((candidate) => candidate.id === id);
      expect(recipe).toBeDefined();
      expect(await recipe!.run(await business!.runtime.context())).toBe(false);
    }
  });
  await committedShelf(kind);
}
async function restrictedShelf(kind: "audiobook" | "comic") {
  await waitFor(async () => {
    for (const resource of resources(kind)) {
      await expect(
        resource.read(await business!.runtime.context()),
      ).rejects.toMatchObject({ code: "restricted" });
      expect(business!.runtime.refreshState(resource.id)).not.toBe("running");
    }
  });
}
function shelfCalls() {
  return mocks.request.mock.calls.filter(([path]) => !isDirectory(String(path)))
    .length;
}
const mount = (Screen: React.ComponentType) =>
  render(
    <MemoryRouter>
      <ToastProvider>
        <Screen />
      </ToastProvider>
    </MemoryRouter>,
  );
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(async () => {
  mocks.request.mockReset();
  mocks.local.mockReset();
  vi.spyOn(authService, "captureRuntimeGuard").mockImplementation(() => {
    const version = mocks.runtime;
    return () => version === mocks.runtime;
  });
  mocks.runtime++;
  mocks.now = Date.now();
  mocks.shared = false;
  await runtime();
  mocks.local.mockResolvedValue(null);
  mocks.request.mockImplementation(async (path: string) => response(path));
});
afterEach(() => {
  cleanup();
  mocks.client.clear();
  unregisterLibrary?.();
  unregisterLibrary = undefined;
  business?.dispose();
  business = undefined;
  mocks.cache.dispose();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe.each([
  ["audiobook", AudiobookLibraryView, "Cached audiobook", "Audiobooks"],
  ["comic", ComicLibraryView, "Cached comic", "Comics"],
] as const)("Web %s library", (_kind, Screen, title, categoryTitle) => {
  it("restores cached cards before held network/local discovery, keeps them after failure and retries", async () => {
    await ordinaryPreparation(_kind);
    const view = mount(Screen);
    await screen.findByText(title);
    expect(
      screen.getByRole("heading", { level: 1, name: categoryTitle }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    await waitFor(() =>
      expect(mocks.local.mock.calls.length > 0 || _kind === "comic").toBe(true),
    );
    await waitFor(async () =>
      expect(
        (
          await business!.storage.checkpoint(
            mocks.cache.getScope()!,
            "library:directory",
          )
        )?.coverage,
      ).toBe("complete"),
    );
    await committedShelf(_kind);
    view.unmount();
    mocks.now += 61_000;
    const remote = deferred<Response>();
    const local = deferred<null>();
    mocks.request.mockImplementation((path: string) =>
      isDirectory(path)
        ? Promise.resolve(businessJson(directory))
        : remote.promise,
    );
    await restart();
    mocks.local.mockImplementation(() => local.promise);
    mount(Screen);
    expect(await screen.findByText(title)).toBeTruthy();
    await waitFor(() =>
      expect(
        resources(_kind).every(
          (resource) =>
            business!.runtime.refreshState(resource.id) === "running",
        ),
      ).toBe(true),
    );
    await act(async () => {
      remote.resolve(new Response(null, { status: 503 }));
      local.resolve(null);
    });
    await waitFor(() =>
      expect(
        resources(_kind).every(
          (resource) =>
            business!.runtime.refreshState(resource.id) === "failed",
        ),
      ).toBe(true),
    );
    await committedShelf(_kind);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText(title)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /refresh/i }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Couldn't refresh the library.",
    );
    expect(screen.getByText(title)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss notification" }),
    );
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    mocks.request.mockImplementation(async (path: string) => response(path));
    fireEvent.click(screen.getByRole("button", { name: /refresh/i }));
    await waitFor(() =>
      expect(
        resources(_kind).every(
          (resource) => business!.runtime.refreshState(resource.id) === "idle",
        ),
      ).toBe(true),
    );
    await committedShelf(_kind);
    await waitFor(() => expect(screen.getByText(title)).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
  it.each([403, 404, 410])(
    "withdraws old cards on exact backend/account scope change and confirmed HTTP %s denial",
    async (status) => {
      mount(Screen);
      await screen.findByText(title);
      await committedShelf(_kind);
      mocks.request.mockImplementation(async (path: string) =>
        isDirectory(path)
          ? businessJson(directory)
          : new Response(null, { status: 503 }),
      );
      act(() => {
        mocks.runtime++;
        mocks.cache.setScope(createCacheScope("https://other.test", "alice"));
      });
      expect(screen.queryByText(title)).toBeNull();
      await screen.findByRole("button", { name: "Try again" });
      mocks.request.mockImplementation(async (path: string) => response(path));
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await screen.findByText(title);
      await committedShelf(_kind);
      if (_kind === "audiobook") {
        mocks.shared = true;
        mocks.local.mockResolvedValue({
          sharesActiveBackend: true,
          items: books,
        });
      }
      mocks.request.mockImplementation(async (path: string) =>
        isDirectory(path)
          ? businessJson(directory)
          : new Response(null, { status }),
      );
      fireEvent.click(screen.getByRole("button", { name: /refresh/i }));
      await restrictedShelf(_kind);
      await waitFor(() => expect(screen.queryByText(title)).toBeNull());
      await screen.findByRole("button", { name: "Try again" });
      const reads = shelfCalls();
      mocks.request.mockImplementation(async (path: string) => response(path));
      await restart();
      mount(Screen);
      expect(screen.queryByText(title)).toBeNull();
      await screen.findByRole("button", { name: "Try again" });
      await restrictedShelf(_kind);
      expect(screen.queryByText(title)).toBeNull();
      expect(shelfCalls()).toBe(reads);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await screen.findByText(title);
      await committedShelf(_kind);
    },
  );
});

it("uses one searchable comic grid, filters collections, and keeps problems on covers", async () => {
  const comicCatalog = {
    items: [
      {
        id: "recent",
        source_id: "comic:recent:0",
        title: "Recent comic",
        page_count: 12,
        metadata: {},
        progress: {
          source_type: "comic",
          source_id: "comic:recent:0",
          anchor: { kind: "page", index: 3 },
          is_completed: false,
          updated_at: "2026-09-21T10:00:00Z",
          completed_at: null,
        },
      },
      {
        id: "new",
        source_id: "comic:new:0",
        title: "New comic",
        page_count: 8,
        metadata: {},
        progress: null,
      },
      {
        id: "problem",
        source_id: "comic:problem:0",
        title: "Problem comic",
        page_count: 0,
        metadata: { problem_reason: "unsupported_format" },
        progress: null,
      },
    ],
  };
  const collectionDirectory = {
    sources: [
      {
        source_db_id: 202,
        source_id: "builtin:visual-reading:local",
        source_type: "visual-reading",
        title: "Local Comic Library",
        item_count: 3,
        items: [],
        library_collections: [
          {
            collection_db_id: 601,
            collection_key: "intent:reading-now",
            title: "Reading now",
            summary: "Comics already in progress",
            item_count: 1,
            origin: "ai",
            pinned_home: false,
            match_rules: { item_ids: ["recent"] },
          },
        ],
        classification_status: {
          status: "completed",
          pending_item_count: 0,
        },
      },
    ],
  };
  mocks.request.mockImplementation(async (path: string) =>
    Response.json(
      path.includes("local-source-library")
        ? collectionDirectory
        : comicCatalog,
    ),
  );

  mount(ComicLibraryView);
  await screen.findByText("Recent comic");

  expect(screen.queryByRole("heading", { name: "Recently read" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "New" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Problem files" })).toBeNull();
  expect(screen.getByText("3 items")).toBeTruthy();
  expect(screen.getByTitle("Unsupported format")).toHaveTextContent(
    "Unsupported format",
  );

  fireEvent.click(await screen.findByRole("button", { name: "Reading now" }));
  await waitFor(() => {
    expect(screen.getByText("Recent comic")).toBeTruthy();
    expect(screen.queryByText("New comic")).toBeNull();
    expect(screen.queryByText("Problem comic")).toBeNull();
  });

  fireEvent.click(screen.getByRole("button", { name: "All collections" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search comics" }), {
    target: { value: "problem" },
  });
  await waitFor(() => {
    expect(screen.getByText("Problem comic")).toBeTruthy();
    expect(screen.queryByText("Recent comic")).toBeNull();
    expect(screen.queryByText("New comic")).toBeNull();
  });
});

it("merges explicit audiobook mirrors only after live device discovery and never persists its paths", async () => {
  const local = deferred<{ items: object[]; sharesActiveBackend: boolean }>();
  mocks.local.mockReturnValue(local.promise);
  mount(AudiobookLibraryView);
  await screen.findByText("Cached audiobook");
  expect(
    screen.getAllByRole("button", {
      name: "Play Remote server audiobook Cached audiobook",
    }),
  ).toHaveLength(2);
  await act(async () => {
    local.resolve({
      sharesActiveBackend: false,
      items: [
        {
          ...books[0],
          title: "Local edition",
          file_path: "C:/private/local-book",
          origin: "local",
        },
        {
          ...books[0],
          title: "Unrelated local collision",
          canonical_id: "different-edition",
          file_path: "C:/private/colliding-book",
        },
      ],
    });
  });
  expect(
    await screen.findAllByRole("button", {
      name: "Play This computer + remote server audiobook Local edition",
    }),
  ).toHaveLength(2);
  expect(
    await screen.findAllByRole("button", {
      name: "Play This computer audiobook Unrelated local collision",
    }),
  ).toHaveLength(2);
  await committedShelf("audiobook");
  const context = await business!.runtime.context();
  expect(
    (await audiobookShelfLocalResource(mocks.request).read(context)).data
      ?.items,
  ).toMatchObject([
    {
      id: "one",
      title: "Cached audiobook",
      canonical_id: "edition-one",
      track_count: 3,
    },
  ]);
  const records = await Promise.all(
    ["library-items", "library-memberships", "library-sources"].map(
      (collection) =>
        context.query({
          collection: collection as
            "library-items" | "library-memberships" | "library-sources",
          limit: 200,
        }),
    ),
  );
  expect(JSON.stringify(records)).not.toMatch(
    /C:\/private|file_path|Local edition|Unrelated local collision/,
  );
  expect(
    (await context.query({ collection: "resource-snapshots", limit: 200 }))
      .records,
  ).toEqual([]);
});

it("discards a late Desktop union after an account ABA transition", async () => {
  // Leave the transport guard permissive; exercise actual cache/store admission.
  vi.mocked(authService.captureRuntimeGuard).mockReturnValue(() => true);
  const oldLocal = deferred<{
    items: object[];
    sharesActiveBackend: boolean;
  }>();
  mocks.local.mockReturnValueOnce(oldLocal.promise).mockResolvedValue(null);
  mount(AudiobookLibraryView);
  await screen.findByText("Cached audiobook");
  await committedShelf("audiobook");
  const initialAdmission = mocks.cache.getAdmission();
  act(() => {
    mocks.runtime++;
    mocks.cache.setScope(createCacheScope("https://backend.test", "bob"));
  });
  await waitFor(() => expect(mocks.local).toHaveBeenCalledTimes(2));
  act(() => {
    mocks.runtime++;
    mocks.cache.setScope(createCacheScope("https://backend.test", "alice"));
  });
  await waitFor(() => expect(mocks.local).toHaveBeenCalledTimes(3));
  expect(mocks.cache.getAdmission().scope).toBe(initialAdmission.scope);
  expect(mocks.cache.getAdmission().epoch).toBeGreaterThan(
    initialAdmission.epoch,
  );
  expect(mocks.cache.getAdmission()).not.toBe(initialAdmission);
  await screen.findByText("Cached audiobook");
  await committedShelf("audiobook");
  await act(async () => {
    oldLocal.resolve({
      sharesActiveBackend: false,
      items: [{ id: "private", title: "Old private device book" }],
    });
  });
  expect(screen.queryByText("Old private device book")).toBeNull();
});

it.each([[[]], [books]])(
  "keeps the authenticated shelf when the shared-sidecar catalog is %j",
  async (localBooks) => {
    mocks.shared = true;
    mocks.local.mockResolvedValue({
      sharesActiveBackend: true,
      items: localBooks,
    });
    const operatorBooks = Array.from({ length: 5 }, (_, index) => ({
      id: `operator-${index}`,
      title: `Operator book ${index + 1}`,
      source_kind: "operator",
      managed: false,
      subscribed: false,
      has_subtitles: false,
      transcript_status: "none",
      track_count: 2,
    }));
    const rss = {
      id: "rss-new",
      title: "Subscribed audiobook",
      source_kind: "rss",
      managed: true,
      has_subtitles: false,
      transcript_status: "none",
      subscribed: true,
      feed_id: 42,
      track_count: 3,
    };
    mocks.request.mockImplementation(async (path: string) =>
      Response.json(
        path.includes("local-source-library")
          ? {
              sources: [
                {
                  source_db_id: 101,
                  source_id: "builtin:audiobook:local",
                  source_type: "audiobook",
                  title: "Audiobook Library",
                  item_count: 5,
                  items: [],
                  library_collections: [
                    {
                      collection_db_id: 501,
                      collection_key: "system:unclassified",
                      title: "Unclassified",
                      summary: "",
                      item_count: 5,
                      origin: "system",
                      pinned_home: false,
                      match_rules: {
                        item_ids: operatorBooks.map((book) => book.id),
                      },
                    },
                  ],
                },
              ],
            }
          : (() => {
              const params = new URL(path, "https://backend.test").searchParams;
              const limit = Number(params.get("limit")),
                offset = Number(params.get("offset"));
              const items = [...operatorBooks, rss];
              return {
                items: items.slice(offset, offset + limit),
                total: items.length,
                limit,
                offset,
              };
            })(),
      ),
    );
    mount(AudiobookLibraryView);
    expect(
      await screen.findAllByRole("button", {
        name: "Play Remote server audiobook Subscribed audiobook",
      }),
    ).toHaveLength(2);
    expect(screen.getByText("6 items")).toBeTruthy();
    expect(screen.queryByText("Cached audiobook")).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", { name: "Unclassified" }),
    );
    for (const book of operatorBooks)
      expect(screen.getByText(book.title)).toBeTruthy();
    expect(screen.queryByText(rss.title)).toBeNull();
    expect(screen.getByText("5 items")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "All collections" }));
    expect(screen.getByText(rss.title)).toBeTruthy();
  },
);

it.each([403, 404, 410])(
  "keeps shared-sidecar audiobook origin auto but never resurrects it after an active-backend HTTP %s denial",
  async (status) => {
    mocks.shared = true;
    mocks.local.mockResolvedValue({ sharesActiveBackend: true, items: books });
    mount(AudiobookLibraryView);
    expect(
      await screen.findAllByRole("button", {
        name: "Play This computer audiobook Cached audiobook",
      }),
    ).toHaveLength(2);
    await committedShelf("audiobook");
    mocks.request.mockImplementation(async (path: string) =>
      isDirectory(path)
        ? businessJson(directory)
        : new Response(null, { status }),
    );
    fireEvent.click(screen.getByRole("button", { name: /refresh/i }));
    await restrictedShelf("audiobook");
    await waitFor(() =>
      expect(screen.queryByText("Cached audiobook")).toBeNull(),
    );
    await screen.findByRole("button", { name: "Try again" });
    const reads = shelfCalls();
    mocks.request.mockImplementation(async (path: string) => response(path));
    await restart();
    mount(AudiobookLibraryView);
    await screen.findByRole("button", { name: "Try again" });
    await restrictedShelf("audiobook");
    expect(screen.queryByText("Cached audiobook")).toBeNull();
    expect(shelfCalls()).toBe(reads);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findAllByRole("button", {
        name: "Play This computer audiobook Cached audiobook",
      }),
    ).toHaveLength(2);
    await committedShelf("audiobook");
  },
);
