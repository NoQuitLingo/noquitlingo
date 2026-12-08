// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { QueryClient } from "@tanstack/react-query";
import { authService } from "@lumoralingo/api";
import type { LocalAudiobookProgressRecord } from "@lumoralingo/shared";
import { getWebI18nRuntime } from "../../i18n/webI18n";
import { authFetch } from "../../api/auth";
import { registerLibraryPreparation } from "@lumoralingo/shared/local-data";
import {
  createWebLocalFixture,
  type WebLocalFixture,
} from "../../test/localDataFixture";
const scope = createCacheScope("https://audiobook.test", "alice");
let business: WebLocalFixture;
let unregisterLibrary: () => void;

const mocks = vi.hoisted(() => ({
  listAudiobooks: vi.fn(),
  renderCover: vi.fn(),
  collectionSource: null as Record<string, unknown> | null,
  localCatalog: vi.fn(),
  cache: null as unknown as ClientReadCache,
  client: null as unknown as QueryClient,
  openFilePicker: vi.fn(),
  openFolderPicker: vi.fn(),
  previewAudiobookFeed: vi.fn(),
  subscribeAudiobookFeed: vi.fn(),
  unsubscribeAudiobookFeed: vi.fn(),
  getAudiobookBookDetails: vi.fn(),
  loadAudiobookProgress: vi.fn(),
  playback: {
    book: null,
    contentOrigin: "remote",
    errorCode: null,
    isLoading: false,
    isPlaying: false,
    playChapter: vi.fn(),
    retry: vi.fn(),
    toggle: vi.fn(),
  },
  listDownloads: vi.fn(),
}));
vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: { settings: { betaFeaturesEnabled: false } },
  }),
}));

vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => mocks.cache,
  getWebClientReadQueryClient: () => mocks.client,
}));

vi.mock("../../components/layout/AppTopNav", () => ({
  default: () => <nav aria-label="App navigation" />,
}));
vi.mock("../../components/CachedImage", () => ({
  default: ({
    alt = "",
    className,
    src,
  }: {
    alt?: string;
    className?: string;
    src: string;
  }) => {
    mocks.renderCover(src);
    return <img alt={alt} className={className} src={src} />;
  },
}));
vi.mock("../../api/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/auth")>()),
  authFetch: async (path: string) => {
    if (path.startsWith("/api/content/local-source-library")) {
      return Response.json({
        sources: mocks.collectionSource ? [mocks.collectionSource] : [],
      });
    }
    const catalog = (await mocks.listAudiobooks()).map(
      (item: Record<string, unknown>) => ({
        source_kind: "operator",
        managed: item.source_kind === "managed" || item.source_kind === "rss",
        subscribed: false,
        track_count: 0,
        has_subtitles: false,
        transcript_status: "none",
        ...item,
      }),
    );
    const params = new URL(path, "https://audiobook.test").searchParams;
    const limit = Number(params.get("limit")),
      offset = Number(params.get("offset"));
    return Response.json({
      items: catalog.slice(offset, offset + limit),
      total: catalog.length,
      limit,
      offset,
    });
  },
}));
vi.mock("../../api/audiobookLocalContent", () => ({
  desktopLocalAudiobookSharesActiveBackend: async () => false,
}));

vi.mock("../../utils/audiobookDownloads", () => ({
  listAudiobookDownloads: mocks.listDownloads,
  subscribeAudiobookDownloads: () => () => undefined,
}));

vi.mock("../../utils/audiobookProgressPersistence", () => ({
  loadAudiobookProgress: mocks.loadAudiobookProgress,
}));

vi.mock("../../context/AudiobookPlaybackContext", () => ({
  useAudiobookPlayback: () => mocks.playback,
}));

vi.mock("../../features/content-upload/ContentUploadExperience", () => ({
  useOptionalWebContentUploads: () => ({
    openFilePicker: mocks.openFilePicker,
    openFolderPicker: mocks.openFolderPicker,
    canSelectFolders: true,
  }),
}));

vi.mock("../../api/audiobook", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/audiobook")>();
  return {
    ...actual,
    listDesktopLocalAudiobooks: mocks.localCatalog,
    previewAudiobookFeed: mocks.previewAudiobookFeed,
    subscribeAudiobookFeed: mocks.subscribeAudiobookFeed,
    unsubscribeAudiobookFeed: mocks.unsubscribeAudiobookFeed,
    getAudiobookBookDetails: mocks.getAudiobookBookDetails,
  };
});

import AudiobookLibraryPage from "./AudiobookLibraryView";
import { libraryHubPrimaryActionClass } from "../../components/library/libraryHubStyles";
import { ToastProvider } from "../../components/ui/Toast";
const AudiobookLibraryView = () => (
  <ToastProvider>
    <AudiobookLibraryPage />
  </ToastProvider>
);

function LocationProbe() {
  const location = useLocation();
  return (
    <output aria-label="current location">{`${location.pathname}${location.search}`}</output>
  );
}

describe("AudiobookLibraryView card actions", () => {
  afterEach(() => {
    cleanup();
    unregisterLibrary();
    business.dispose();
    mocks.cache.dispose();
    authService.setSessionScope(null);
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    window.localStorage.clear();
    mocks.cache = new ClientReadCache(createMemoryCacheStorage());
    mocks.cache.setScope(scope);
    authService.setSessionScope(scope);
    business = await createWebLocalFixture(mocks.cache);
    mocks.client = business.client;
    unregisterLibrary = registerLibraryPreparation(business.runtime, authFetch);
    mocks.collectionSource = {
      source_db_id: 101,
      source_id: "builtin:audiobook:local",
      source_type: "audiobook",
      title: "Audiobook Library",
      item_count: 0,
      items: [],
      library_collections: [],
      classification_status: null,
    };
    mocks.localCatalog.mockResolvedValue(null);
    mocks.listDownloads.mockResolvedValue([]);
    mocks.previewAudiobookFeed.mockResolvedValue({
      preview_revision: "preview-1",
      preview_token: "token-1",
      title: "The RSS Book",
      author: "Narrator",
      publisher: "Example Audio",
      description: null,
      language: "en",
      cover_url: null,
      chapter_count: 1,
      unsupported_entry_count: 0,
      known_duration_seconds: 120,
      duration_complete: true,
      ordering_basis: "document",
      ordering_ambiguous: false,
      chapters: [
        {
          preview_id: "chapter-1",
          display_order: 0,
          title: "Chapter One",
          duration_seconds: 120,
          file_size_bytes: null,
          mime_type: "audio/mpeg",
        },
      ],
      chapters_truncated: false,
    });
    mocks.subscribeAudiobookFeed.mockResolvedValue({
      status: "subscribed",
      feed_id: 42,
      book: { id: "rss-book" },
    });
    mocks.unsubscribeAudiobookFeed.mockResolvedValue({
      status: "unsubscribed",
    });
    mocks.getAudiobookBookDetails.mockResolvedValue({
      id: "alice",
      title: "Alice's Adventures",
      author: "Lewis Carroll",
      source_kind: "managed",
      chapters: [
        {
          track_id: "alice-1",
          track_index: 0,
          display_order: 0,
          title: "Down the Rabbit-Hole",
          availability: "available",
          duration_seconds: 300,
          transcript_status: "ready",
        },
      ],
    });
    mocks.loadAudiobookProgress.mockResolvedValue(null);
    mocks.playback.book = null;
    mocks.playback.contentOrigin = "remote";
    mocks.playback.errorCode = null;
    mocks.playback.isLoading = false;
    mocks.playback.isPlaying = false;
    mocks.playback.playChapter.mockResolvedValue(undefined);
    mocks.listAudiobooks.mockResolvedValue([
      {
        id: "alice",
        title: "Alice's Adventures",
        author: "Lewis Carroll",
        track_count: 13,
        transcript_status: "completed",
        cover_image_url: "/api/content/audiobook/books/alice/cover",
        source_kind: "rss",
        subscribed: true,
        feed_id: 42,
        catalog_key: "remote:alice",
        availability: ["remote"],
        origin: "remote",
      },
    ]);
  });

  it("treats Audiobooks as a Library category root without a local Back action", async () => {
    render(
      <MemoryRouter initialEntries={["/library", "/audiobook"]}>
        <AudiobookLibraryView />
        <LocationProbe />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { level: 1, name: "Audiobooks" }),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.getByLabelText("current location").textContent).toBe(
      "/audiobook",
    );
  });

  it("defers the cold skeleton and keeps library controls out of an empty load", async () => {
    let finish!: () => void;
    mocks.listAudiobooks.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve([]);
        }),
    );
    render(
      <MemoryRouter initialEntries={["/audiobook"]}>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );

    expect(screen.queryByRole("status", { name: /Loading/ })).toBeNull();
    expect(
      screen.queryByRole("searchbox", { name: "Search audiobooks" }),
    ).toBeNull();
    expect(await screen.findByRole("status", { name: /Loading/ })).toBeTruthy();
    expect(
      screen.queryByRole("searchbox", { name: "Search audiobooks" }),
    ).toBeNull();

    await act(async () => finish());
    expect(
      await screen.findByRole("heading", { name: "No audiobooks yet" }),
    ).toBeTruthy();
    expect(screen.queryByRole("status", { name: /Loading/ })).toBeNull();
  });

  it("filters local audiobooks by collection while keeping RSS books in All and search", async () => {
    mocks.collectionSource = {
      source_db_id: 101,
      source_id: "builtin:audiobook:local",
      source_type: "audiobook",
      title: "Audiobook Library",
      item_count: 1,
      items: [],
      library_collections: [
        {
          collection_db_id: 501,
          collection_key: "intent:mysteries",
          title: "Mysteries",
          summary: "Mystery audiobooks",
          item_count: 1,
          origin: "ai",
          pinned_home: false,
          match_rules: { item_ids: ["local-mystery"] },
        },
      ],
      classification_status: {
        status: "completed",
        pending_item_count: 0,
      },
    };
    mocks.listAudiobooks.mockResolvedValue([
      {
        id: "local-mystery",
        title: "Local Mystery",
        author: "A. Sleuth",
        source_kind: "managed",
        catalog_key: "remote:local-mystery",
        availability: ["remote"],
        origin: "remote",
      },
      {
        id: "rss-history",
        title: "RSS History",
        author: "A. Historian",
        source_kind: "rss",
        subscribed: true,
        feed_id: 77,
        catalog_key: "remote:rss-history",
        availability: ["remote"],
        origin: "remote",
      },
    ]);

    render(
      <MemoryRouter
        initialEntries={["/audiobook?collection=intent%3Amysteries"]}
      >
        <AudiobookLibraryView />
      </MemoryRouter>,
    );

    const mysteries = await screen.findByRole("button", {
      name: "Mysteries",
    });
    await waitFor(() =>
      expect(mysteries.getAttribute("aria-pressed")).toBe("true"),
    );
    expect(
      screen.getAllByRole("button", {
        name: "Play Remote server audiobook Local Mystery",
      }),
    ).toHaveLength(2);
    expect(
      screen.queryAllByRole("button", {
        name: "Play Remote server audiobook RSS History",
      }),
    ).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "All collections" }));
    expect(
      await screen.findAllByRole("button", {
        name: "Play Remote server audiobook RSS History",
      }),
    ).toHaveLength(2);

    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search audiobooks" }),
      {
        target: { value: "rss historian" },
      },
    );
    await waitFor(() => {
      expect(
        screen.getAllByRole("button", {
          name: "Play Remote server audiobook RSS History",
        }),
      ).toHaveLength(2);
      expect(
        screen.queryAllByRole("button", {
          name: "Play Remote server audiobook Local Mystery",
        }),
      ).toHaveLength(0);
    });
  });

  it("keeps filters and unknown totals while a matching book is on a pending catalog page", async () => {
    const catalog = Array.from({ length: 51 }, (_, index) => ({
      id: `book-${index}`,
      title: index === 50 ? "Later title" : `Book ${index}`,
      source_kind: "managed",
    }));
    let release!: (value: typeof catalog) => void;
    const pending = new Promise<typeof catalog>((resolve) => {
      release = resolve;
    });
    mocks.collectionSource = {
      source_id: "builtin:audiobook:local",
      source_type: "audiobook",
      title: "Audiobooks",
      source_db_id: 101,
      item_count: 51,
      items: [],
      library_collections: [
        {
          collection_db_id: 1,
          collection_key: "manual:later",
          title: "Later",
          item_count: 1,
          origin: "manual",
          pinned_home: false,
          match_rules: { item_ids: ["book-50"] },
        },
      ],
    };
    mocks.listAudiobooks
      .mockImplementationOnce(async () => catalog)
      .mockReturnValue(pending);
    render(
      <MemoryRouter>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );
    await screen.findAllByRole("button", {
      name: "Play Remote server audiobook Book 0",
    });
    const all = await screen.findByRole("button", { name: "All collections" });
    expect(within(all).getByText("—")).toBeTruthy();
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search audiobooks" }),
      {
        target: { value: "Later title" },
      },
    );
    expect(
      (await screen.findByRole("status", { name: /Loading/ })).querySelector(
        ".cover-reveal-points",
      ),
    ).not.toBeNull();
    expect(screen.queryByText("No matching audiobooks")).toBeNull();
    expect(
      screen.getByRole("searchbox", { name: "Search audiobooks" }),
    ).toBeTruthy();
    await act(async () => release(catalog));
    await screen.findAllByRole("button", {
      name: "Play Remote server audiobook Later title",
    });
    await waitFor(() => expect(within(all).getByText("51")).toBeTruthy());
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search audiobooks" }),
      {
        target: { value: "absent" },
      },
    );
    expect(screen.getByText("No matching audiobooks")).toBeTruthy();
  });

  it("offers RSS, file, and folder methods from one Add audiobook action", async () => {
    render(
      <MemoryRouter>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );

    const addAudiobookButton = await screen.findByRole("button", {
      name: "Add audiobook",
    });
    expect(addAudiobookButton.className).toBe(libraryHubPrimaryActionClass);
    expect(addAudiobookButton.textContent).toBe("Add");
    fireEvent.click(addAudiobookButton);
    expect(
      screen
        .getByRole("dialog", { name: "Add audiobook" })
        .getAttribute("data-dialog-presentation"),
    ).toBe("responsive-sheet");
    expect(screen.getByTestId("audiobook-add-methods").className).toContain(
      "sm:grid-cols-3",
    );
    expect(
      screen.getByRole("button", { name: "Add RSS audiobook" }),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    expect(mocks.openFilePicker).toHaveBeenCalledExactlyOnceWith("audiobook");

    fireEvent.click(screen.getByRole("button", { name: "Add audiobook" }));
    fireEvent.click(screen.getByRole("button", { name: "Add folder" }));
    expect(mocks.openFolderPicker).toHaveBeenCalledOnce();
  });

  it("opens the add flow from the route and subscribes to a previewed RSS feed", async () => {
    render(
      <MemoryRouter initialEntries={["/audiobook?add=1"]}>
        <AudiobookLibraryView />
        <LocationProbe />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Add audiobook" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Add audiobook" }).className,
    ).toContain("max-w-3xl");
    fireEvent.click(screen.getByRole("button", { name: "Add RSS audiobook" }));
    const rssHeading = screen.getByRole("heading", {
      name: "Add RSS audiobook",
    });
    expect(rssHeading).not.toBeNull();
    const rssDialog = rssHeading.closest('[role="dialog"]');
    expect(rssDialog).not.toBeNull();
    expect((rssDialog as HTMLElement).className).toContain("max-w-3xl");
    expect(
      within(rssDialog as HTMLElement)
        .getByRole("button", { name: "Back" })
        .parentElement?.contains(rssHeading),
    ).toBe(true);

    fireEvent.change(screen.getByRole("textbox", { name: "RSS feed URL" }), {
      target: { value: "https://example.com/book.xml" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview feed" }));

    expect(await screen.findByText("The RSS Book")).not.toBeNull();
    expect(screen.getByText(/Chapter One/)).not.toBeNull();
    const synchronize = vi.spyOn(business.runtime, "synchronize");
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));

    // Fence the real shelf/directory work launched by Subscribe, not just HTTP
    // request entry. The spy preserves the runtime's SQL acquisition/commit.
    await waitFor(() =>
      expect(
        synchronize.mock.calls
          .filter(([, force]) => force === true)
          .map(([resource]) => resource.id),
      ).toEqual(["library:audiobook-shelf:v1", "library:directory"]),
    );
    await act(async () => {
      await Promise.all(
        synchronize.mock.results
          .filter((_, index) => synchronize.mock.calls[index][1] === true)
          .map(({ value }) => value),
      );
    });

    await waitFor(() => {
      expect(mocks.previewAudiobookFeed).toHaveBeenCalledWith(
        "https://example.com/book.xml",
      );
      expect(mocks.subscribeAudiobookFeed).toHaveBeenCalledOnce();
      expect(mocks.listAudiobooks).toHaveBeenCalledTimes(2);
      expect(screen.getByLabelText("current location").textContent).toBe(
        "/audiobook",
      );
      expect(
        screen.queryByRole("dialog", {
          name: "Add RSS audiobook",
        }),
      ).toBeNull();
    });
  });

  it("keeps sibling artwork idle when an audiobook menu opens and closes", async () => {
    mocks.listAudiobooks.mockResolvedValue(
      ["North", "South"].map((title, index) => ({
        id: `book-${index}`,
        title,
        source_kind: "rss",
        subscribed: true,
        feed_id: index + 1,
        cover_image_url: `/api/content/audiobook/books/book-${index}/cover`,
      })),
    );
    render(
      <MemoryRouter>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );
    const north = await screen.findByRole("button", {
      name: "More options for North",
    });
    expect(
      screen.getByRole("button", { name: "More options for South" }),
    ).not.toBeNull();
    const southCoverRenders = () =>
      mocks.renderCover.mock.calls.filter(([src]) =>
        src.includes("/book-1/cover"),
      ).length;
    const before = southCoverRenders();
    expect(before).toBeGreaterThan(0);

    fireEvent.click(north);
    fireEvent.click(north);
    expect(north.getAttribute("aria-expanded")).toBe("false");
    expect(southCoverRenders()).toBe(before);
  });

  it("keeps the primary card action and desktop controls as sibling buttons", async () => {
    const { container } = render(
      <MemoryRouter>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );

    const [playButton, openButton] = await screen.findAllByRole("button", {
      name: "Play Remote server audiobook Alice's Adventures",
    });
    fireEvent.click(
      screen.getByRole("button", {
        name: "More options for Alice's Adventures",
      }),
    );
    const favoriteButton = screen.getByRole("button", {
      name: "Add Alice's Adventures to favorites",
    });

    expect(container.querySelector("button button")).toBeNull();
    expect(openButton.contains(favoriteButton)).toBe(false);
    expect(openButton.contains(playButton)).toBe(false);
    expect(
      container.querySelector(
        'img[src*="/api/content/audiobook/books/alice/cover"]',
      ),
    ).not.toBeNull();
    const trackBadge = screen.getByText("13 tracks");
    expect(trackBadge.className).toContain("absolute bottom-3 start-3");
    expect(trackBadge.className).not.toMatch(/status-|action-/);
    const metadata = screen.getByText("Transcribed · Remote server");
    expect(metadata.className).toContain("text-text-muted");
    expect(metadata.className).not.toMatch(/status-|action-/);

    fireEvent.click(favoriteButton);
    fireEvent.click(
      screen.getByRole("button", {
        name: "More options for Alice's Adventures",
      }),
    );
    expect(
      screen.getByRole("button", {
        name: "Remove Alice's Adventures from favorites",
      }),
    ).not.toBeNull();
    fireEvent.click(
      screen.getByRole("button", {
        name: "More options for Alice's Adventures",
      }),
    );

    fireEvent.click(playButton);
    await waitFor(() => {
      expect(mocks.getAudiobookBookDetails).toHaveBeenCalledWith(
        "alice",
        "remote",
      );
      expect(mocks.playback.playChapter).toHaveBeenCalledWith(
        expect.objectContaining({ id: "alice" }),
        expect.objectContaining({ track_id: "alice-1" }),
        { contentOrigin: "remote", startPositionSeconds: 0 },
      );
    });
  });

  it.each([
    {
      state: "timestamped legacy cursor",
      trackId: null,
      timed: true,
      conflicted: false,
      rss: false,
      expected: ["alice-2", 27],
    },
    {
      state: "conflicted cursor",
      trackId: "alice-2",
      timed: true,
      conflicted: true,
      rss: false,
      expected: ["alice-2", 0],
    },
    {
      state: "untimestamped server default",
      trackId: null,
      timed: false,
      conflicted: false,
      rss: false,
      expected: ["alice-1", 0],
    },
    {
      state: "index-only RSS cursor",
      trackId: null,
      timed: true,
      conflicted: false,
      rss: true,
      expected: ["alice-1", 0],
    },
  ])(
    "starts the playable chapter and position for a $state",
    async ({ trackId, timed, conflicted, rss, expected }) => {
      const chapters = [
        {
          track_id: "alice-1",
          track_index: 1,
          display_order: 0,
          availability: "available",
        },
        {
          track_id: "alice-2",
          track_index: 0,
          display_order: 1,
          availability: "available",
        },
      ];
      mocks.getAudiobookBookDetails.mockResolvedValue({
        id: "alice",
        source_kind: rss ? "rss" : "managed",
        chapters,
      });
      const saved = {
        bookId: "alice",
        origin: "remote",
        trackIndex: 0,
        trackId,
        mediaRevision: null,
        positionSeconds: 27,
        durationSeconds: 300,
        isFinished: false,
        lastMode: "listen",
        updatedAt: timed ? "2026-01-04T00:00:00Z" : null,
      } as const;
      mocks.loadAudiobookProgress.mockResolvedValue({
        ...saved,
        schema: 1,
        ownerScope: scope,
        localUpdatedAt: 1,
        localSequence: 1,
        pending: null,
        conflict: conflicted
          ? { server: { ...saved, positionSeconds: 11 }, detectedAt: 2 }
          : null,
      } satisfies LocalAudiobookProgressRecord);
      render(
        <MemoryRouter>
          <AudiobookLibraryView />
        </MemoryRouter>,
      );
      const [playButton] = await screen.findAllByRole("button", {
        name: "Play Remote server audiobook Alice's Adventures",
      });
      fireEvent.click(playButton);
      await waitFor(() =>
        expect(mocks.playback.playChapter).toHaveBeenCalledWith(
          expect.objectContaining({ id: "alice" }),
          expect.objectContaining({ track_id: expected[0] }),
          { contentOrigin: "remote", startPositionSeconds: expected[1] },
        ),
      );
    },
  );

  it("unsubscribes a subscribed RSS audiobook from its cover menu", async () => {
    const removalRequest = vi.spyOn(authService, "authFetch");
    render(
      <MemoryRouter>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );

    fireEvent.click(
      await screen.findByRole("button", {
        name: "More options for Alice's Adventures",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Unsubscribe from Alice's Adventures",
      }),
    );

    const dialog = screen.getByRole("dialog", { name: "Unsubscribe" });
    expect(within(dialog).getByText("Alice's Adventures")).not.toBeNull();
    expect(
      within(dialog).getByText(
        "You’ll keep your downloads, playback progress, and learning history.",
      ),
    ).not.toBeNull();

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Unsubscribe now" }),
    );

    await waitFor(() => {
      expect(mocks.unsubscribeAudiobookFeed).toHaveBeenCalledWith(42);
      expect(mocks.listAudiobooks).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("dialog", { name: "Unsubscribe" })).toBeNull();
    });
    expect(removalRequest).not.toHaveBeenCalled();
  });

  it.each(["operator", "managed"] as const)(
    "removes an admitted %s entry without changing playback, downloads, or RSS subscriptions",
    async (sourceKind) => {
      vi.spyOn(authService, "getSessionScope").mockReturnValue(scope);
      const itemId = `${sourceKind} / exact? entry`;
      mocks.listAudiobooks.mockResolvedValue([
        { id: itemId, title: "Account Book", source_kind: sourceKind },
      ]);
      if (sourceKind === "operator")
        mocks.localCatalog.mockResolvedValue({
          sharesActiveBackend: true,
          items: [
            { id: itemId, title: "Account Book", source_kind: sourceKind },
          ],
        });
      const request = vi.spyOn(authService, "authFetch").mockResolvedValue(
        Response.json({
          kind: "audiobook",
          item_id: itemId,
          status: "removed",
        }),
      );
      const { container } = render(
        <MemoryRouter>
          <AudiobookLibraryView />
        </MemoryRouter>,
      );
      fireEvent.click(
        await screen.findByRole("button", {
          name: "More options for Account Book",
        }),
      );
      const remove = screen.getByRole("button", {
        name: "Remove Account Book from your library",
      });
      expect(container.querySelector("button button")).toBeNull();
      fireEvent.click(remove);
      const t = getWebI18nRuntime().t.bind(getWebI18nRuntime());
      let dialog = screen.getByRole("dialog", {
        name: t("content:libraryRemoval.title"),
      });
      expect(within(dialog).getByText("Account Book")).not.toBeNull();
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(request).not.toHaveBeenCalled();
      fireEvent.click(
        screen.getByRole("button", { name: "More options for Account Book" }),
      );
      fireEvent.click(
        screen.getByRole("button", {
          name: "Remove Account Book from your library",
        }),
      );
      dialog = screen.getByRole("dialog");
      fireEvent.click(
        within(dialog).getByRole("button", {
          name: t("content:libraryRemoval.confirm"),
        }),
      );
      await waitFor(() =>
        expect(request).toHaveBeenCalledExactlyOnceWith(
          `/api/content/library-entries/audiobook/${encodeURIComponent(itemId)}`,
          { method: "DELETE", signal: expect.any(AbortSignal) },
        ),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(mocks.unsubscribeAudiobookFeed).not.toHaveBeenCalled();
      expect(mocks.getAudiobookBookDetails).not.toHaveBeenCalled();
      expect(mocks.playback.playChapter).not.toHaveBeenCalled();
      expect(mocks.playback.toggle).not.toHaveBeenCalled();
      expect(mocks.listAudiobooks).toHaveBeenCalledTimes(1);
      expect(mocks.listDownloads).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps a failed removal inline and retries without exposing an unknown error", async () => {
    mocks.listAudiobooks.mockResolvedValue([
      { id: "managed-book", title: "Managed Book", source_kind: "managed" },
    ]);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let reject!: (error: Error) => void;
    const request = vi
      .spyOn(authService, "authFetch")
      .mockImplementationOnce(
        () =>
          new Promise<Response>((_, fail) => {
            reject = fail;
          }),
      )
      .mockResolvedValueOnce(
        Response.json({
          kind: "audiobook",
          item_id: "managed-book",
          status: "removed",
        }),
      );
    render(
      <MemoryRouter>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "More options for Managed Book",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Remove Managed Book from your library",
      }),
    );
    const t = getWebI18nRuntime().t.bind(getWebI18nRuntime());
    const confirm = screen.getByRole("button", {
      name: t("content:libraryRemoval.confirm"),
    });
    await act(async () => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
    });
    expect(request).toHaveBeenCalledTimes(1);
    within(screen.getByRole("dialog"))
      .getAllByRole("button")
      .forEach((button) =>
        expect((button as HTMLButtonElement).disabled).toBe(true),
      );
    // The row remains present until authoritative cache withdrawal, not an
    // optimistic local splice while the operation is pending.
    expect(
      screen.getByRole("heading", { name: "Managed Book" }),
    ).not.toBeNull();
    await act(async () =>
      reject(new Error("/private/file https://private.example?token=secret")),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      t("content:libraryRemoval.failed"),
    );
    expect(document.body.textContent).not.toMatch(
      /private\.example|token=secret|\/private\/file/,
    );
    const signal = request.mock.calls[0][1]?.signal;
    fireEvent.click(
      screen.getByRole("button", { name: t("content:libraryRemoval.confirm") }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][1]?.signal).toBe(signal);
  });

  it("does not expose account removal for device-only or retained-download entries", async () => {
    vi.spyOn(authService, "getSessionScope").mockReturnValue(scope);
    const request = vi.spyOn(authService, "authFetch");
    mocks.listAudiobooks.mockResolvedValue([]);
    mocks.localCatalog.mockResolvedValue({
      sharesActiveBackend: false,
      items: [
        { id: "device-book", title: "Device Book", source_kind: "operator" },
      ],
    });
    mocks.listDownloads.mockResolvedValue([
      {
        parentId: "download-book",
        parentTitle: "Retained Book",
        chapterCount: 1,
      },
    ]);
    render(
      <MemoryRouter>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole("heading", { name: "Device Book" }),
    ).not.toBeNull();
    expect(
      await screen.findByRole("heading", { name: "Retained Book" }),
    ).not.toBeNull();
    for (const title of ["Device Book", "Retained Book"]) {
      const options = screen.getByRole("button", {
        name: `More options for ${title}`,
      });
      fireEvent.click(options);
      expect(
        screen.getByRole("button", { name: `Add ${title} to favorites` }),
      ).not.toBeNull();
      expect(
        screen.queryByRole("button", { name: /from your library/ }),
      ).toBeNull();
      fireEvent.click(options);
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps the unsubscribe confirmation retryable when the request fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.unsubscribeAudiobookFeed.mockRejectedValueOnce(
      new Error("private backend detail"),
    );

    render(
      <MemoryRouter>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );

    fireEvent.click(
      await screen.findByRole("button", {
        name: "More options for Alice's Adventures",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Unsubscribe from Alice's Adventures",
      }),
    );
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Unsubscribe" })).getByRole(
        "button",
        { name: "Unsubscribe now" },
      ),
    );

    expect(
      await screen.findByText(
        "Subscription not removed. The audiobook is still in your library.",
      ),
    ).not.toBeNull();
    expect(screen.getByRole("dialog", { name: "Unsubscribe" })).not.toBeNull();
    expect(mocks.listAudiobooks).toHaveBeenCalledOnce();
  });

  it("shows safe recovery guidance and retries a failed library request", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.listAudiobooks
      .mockRejectedValueOnce(
        new Error(
          "GET https://private.example/library failed with token=secret",
        ),
      )
      .mockResolvedValueOnce([]);

    render(
      <MemoryRouter>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Audiobooks unavailable" }),
    ).not.toBeNull();
    expect(
      screen.getByText("We couldn't load your audiobooks. Try again."),
    ).not.toBeNull();
    expect(screen.queryByText(/private\.example|token=secret/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(mocks.listAudiobooks).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByRole("heading", { name: "No audiobooks yet" }),
    ).not.toBeNull();
    const shelf = within(screen.getByRole("main"));
    expect(shelf.getAllByRole("button")).toEqual([
      shelf.getByRole("button", { name: "Add audiobook" }),
    ]);
    expect(shelf.queryByRole("searchbox")).toBeNull();
  });

  it("shows colliding local and remote books and retains the selected origin", async () => {
    mocks.localCatalog.mockResolvedValue({
      sharesActiveBackend: false,
      items: [
        {
          id: "same-id",
          title: "Device edition",
          source_kind: "operator",
          catalog_key: "local:same-id",
          availability: ["local"],
          origin: "local",
        },
      ],
    });
    mocks.listAudiobooks.mockResolvedValue([
      {
        id: "same-id",
        title: "Cloud edition",
        source_kind: "managed",
        catalog_key: "remote:same-id",
        availability: ["remote"],
        origin: "remote",
      },
    ]);

    render(
      <MemoryRouter>
        <AudiobookLibraryView />
        <LocationProbe />
      </MemoryRouter>,
    );

    expect(
      await screen.findAllByRole("button", {
        name: "Play This computer audiobook Device edition",
      }),
    ).toHaveLength(2);
    expect(
      await screen.findAllByRole("button", {
        name: "Play Remote server audiobook Cloud edition",
      }),
    ).toHaveLength(2);

    fireEvent.click(
      screen.getByRole("button", { name: "More options for Device edition" }),
    );
    expect(
      screen.queryByRole("button", {
        name: "Remove Device edition from your library",
      }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "More options for Cloud edition" }),
    ).not.toBeNull();
    fireEvent.click(
      screen.getAllByRole("button", {
        name: "Play This computer audiobook Device edition",
      })[1],
    );
    await waitFor(() => {
      expect(mocks.getAudiobookBookDetails).toHaveBeenCalledWith(
        "same-id",
        "local",
      );
      expect(mocks.playback.playChapter).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        { contentOrigin: "local", startPositionSeconds: 0 },
      );
    });
    expect(screen.getByLabelText("current location").textContent).toBe("/");
  });
});
