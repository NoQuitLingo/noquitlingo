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
  type ClientCacheStorage,
} from "@lumoralingo/shared/client-cache";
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
function runtime(storage: ClientCacheStorage = createMemoryCacheStorage()) {
  mocks.cache = new ClientReadCache(storage, { now: () => mocks.now });
  mocks.cache.setScope("https://backend.test|alice");
  mocks.client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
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
beforeEach(() => {
  vi.spyOn(authService, "captureRuntimeGuard").mockImplementation(() => {
    const version = mocks.runtime;
    return () => version === mocks.runtime;
  });
  mocks.runtime++;
  mocks.now = Date.now();
  mocks.shared = false;
  runtime();
  mocks.local.mockResolvedValue(null);
  mocks.request.mockImplementation(async (path: string) =>
    Response.json(path.includes("catalog/comic") ? comics : books),
  );
});
afterEach(() => {
  cleanup();
  mocks.client.clear();
  mocks.cache.dispose();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe.each([
  ["audiobook", AudiobookLibraryView, "Cached audiobook", "Audiobooks"],
  ["comic", ComicLibraryView, "Cached comic", "Comics"],
] as const)("Web %s library", (_kind, Screen, title, categoryTitle) => {
  it("restores cached cards before held network/local discovery, keeps them after failure and retries", async () => {
    const storage = createMemoryCacheStorage();
    mocks.cache.dispose();
    mocks.client.clear();
    runtime(storage);
    const view = mount(Screen);
    await screen.findByText(title);
    expect(
      screen.getByRole("heading", { level: 1, name: categoryTitle }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    await waitFor(() =>
      expect(mocks.local.mock.calls.length > 0 || _kind === "comic").toBe(true),
    );
    view.unmount();
    mocks.client.clear();
    mocks.cache.dispose();
    mocks.now += 61_000;
    runtime(storage);
    const remote = deferred<Response>();
    const local = deferred<null>();
    mocks.request.mockImplementation(() => remote.promise);
    mocks.local.mockImplementation(() => local.promise);
    mount(Screen);
    expect(await screen.findByText(title)).toBeTruthy();
    await act(async () => {
      remote.resolve(new Response(null, { status: 503 }));
      local.resolve(null);
    });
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
    mocks.request.mockImplementation(async (path: string) =>
      Response.json(path.includes("catalog/comic") ? comics : books),
    );
    fireEvent.click(screen.getByRole("button", { name: /refresh/i }));
    await waitFor(() => expect(screen.getByText(title)).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
  it("withdraws old cards on exact backend/account scope change and confirmed denial", async () => {
    mount(Screen);
    await screen.findByText(title);
    mocks.request.mockRejectedValue(new Error("offline"));
    act(() => {
      mocks.runtime++;
      mocks.cache.setScope("https://other.test|alice");
    });
    expect(screen.queryByText(title)).toBeNull();
    await screen.findByRole("button", { name: "Try again" });
    mocks.request.mockImplementation(async (path: string) =>
      Response.json(path.includes("catalog/comic") ? comics : books),
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText(title);
    await act(async () => {
      await mocks.cache.invalidateScope(
        "https://other.test|alice",
        ["navigation", "user-state-preview"],
        "forbidden",
      );
    });
    expect(screen.queryByText(title)).toBeNull();
  });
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
      ],
    });
  });
  expect(
    await screen.findAllByRole("button", {
      name: "Play This computer + remote server audiobook Local edition",
    }),
  ).toHaveLength(2);
  const stored = await mocks.cache.usage();
  expect(stored.entries).toBe(1);
});

it("discards a late Desktop union after an account ABA transition", async () => {
  const oldLocal = deferred<{
    items: object[];
    sharesActiveBackend: boolean;
  }>();
  mocks.local.mockReturnValueOnce(oldLocal.promise).mockResolvedValue(null);
  mount(AudiobookLibraryView);
  await screen.findByText("Cached audiobook");
  act(() => {
    mocks.runtime++;
    mocks.cache.setScope("bob");
  });
  await waitFor(() => expect(mocks.local).toHaveBeenCalledTimes(2));
  act(() => {
    mocks.runtime++;
    mocks.cache.setScope("https://backend.test|alice");
  });
  await act(async () => {
    oldLocal.resolve({
      sharesActiveBackend: false,
      items: [{ id: "private", title: "Old private device book" }],
    });
  });
  expect(screen.queryByText("Old private device book")).toBeNull();
});

it.each([[], books])(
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
      track_count: 2,
    }));
    const rss = {
      id: "rss-new",
      title: "Subscribed audiobook",
      source_kind: "rss",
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
          : { items: [...operatorBooks, rss], total: 6, limit: 200, offset: 0 },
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

it("keeps shared-sidecar audiobook origin auto but never resurrects it after an active-backend denial", async () => {
  mocks.shared = true;
  mocks.local.mockResolvedValue({ sharesActiveBackend: true, items: books });
  mount(AudiobookLibraryView);
  expect(
    await screen.findAllByRole("button", {
      name: "Play This computer audiobook Cached audiobook",
    }),
  ).toHaveLength(2);
  await act(async () => {
    await mocks.cache.invalidateScope(
      "https://backend.test|alice",
      ["navigation"],
      "forbidden",
    );
  });
  expect(screen.queryByText("Cached audiobook")).toBeNull();
});
