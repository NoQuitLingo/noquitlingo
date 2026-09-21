// @vitest-environment jsdom

import {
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
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { QueryClient } from "@tanstack/react-query";
import { createI18nRuntime } from "@lumoralingo/i18n";
import { I18nProvider } from "@lumoralingo/i18n/react";

const mocks = vi.hoisted(() => ({
  listAudiobooks: vi.fn(),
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
  listDownloads: vi.fn(async () => []),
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
  }) => <img alt={alt} className={className} src={src} />,
}));
vi.mock("../../api/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/auth")>()),
  authFetch: async () => {
    const items = await mocks.listAudiobooks();
    return Response.json({ items, total: items.length, limit: 200, offset: 0 });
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
    mocks.client.clear();
    mocks.cache.dispose();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    mocks.cache = new ClientReadCache(createMemoryCacheStorage());
    mocks.cache.setScope("alice");
    mocks.client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    mocks.localCatalog.mockResolvedValue(null);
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

  it.each([
    { locale: "en-US", label: "Back", home: "Home" },
    { locale: "zh-CN", label: "返回", home: "首页" },
  ] as const)(
    "labels history navigation as $label in $locale and returns to the previous shelf",
    async ({ locale, label, home }) => {
      vi.spyOn(window.history, "state", "get").mockReturnValue({ idx: 2 });
      const runtime = await createI18nRuntime({ locale });
      const shelf = "/sources?collection=audiobook";
      render(
        <I18nProvider runtime={runtime}>
          <MemoryRouter initialEntries={["/nav", shelf, "/audiobook"]}>
            <AudiobookLibraryView />
            <LocationProbe />
          </MemoryRouter>
        </I18nProvider>,
      );

      const backButton = await screen.findByRole("button", { name: label });
      expect(screen.queryByRole("button", { name: home })).toBeNull();
      fireEvent.click(backButton);
      expect(screen.getByLabelText("current location").textContent).toBe(shelf);
    },
  );

  it("keeps the Home fallback when Back has no previous history entry", async () => {
    vi.spyOn(window.history, "state", "get").mockReturnValue({ idx: 0 });
    vi.spyOn(window.history, "length", "get").mockReturnValue(1);
    render(
      <MemoryRouter initialEntries={["/audiobook"]}>
        <AudiobookLibraryView />
        <LocationProbe />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("current location").textContent).toBe("/nav");
  });

  it("offers RSS, file, and folder methods from one Add audiobook action", async () => {
    render(
      <MemoryRouter>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Add audiobook" }),
    );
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
    expect(mocks.openFilePicker).toHaveBeenCalledOnce();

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
      name: "Subscribe to an audiobook feed",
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
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));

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
          name: "Subscribe to an audiobook feed",
        }),
      ).toBeNull();
    });
  });

  it("keeps the primary card action and desktop controls as sibling buttons", async () => {
    const { container } = render(
      <MemoryRouter>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );

    const openButton = await screen.findByRole("button", {
      name: "Open Remote server audiobook Alice's Adventures",
    });
    fireEvent.click(
      screen.getByRole("button", {
        name: "More options for Alice's Adventures",
      }),
    );
    const favoriteButton = screen.getByRole("menuitem", {
      name: "Add Alice's Adventures to favorites",
    });
    const playButton = screen.getByRole("button", {
      name: "Play Remote server audiobook Alice's Adventures",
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
      screen.getByRole("menuitem", {
        name: "Remove Alice's Adventures from favorites",
      }),
    ).not.toBeNull();
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: "Close options for Alice's Adventures",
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

  it("unsubscribes a subscribed RSS audiobook from its cover menu", async () => {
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
      screen.getByRole("menuitem", {
        name: "Unsubscribe from Alice's Adventures",
      }),
    );

    const dialog = screen.getByRole("dialog", { name: "Unsubscribe" });
    expect(within(dialog).getByText("Alice's Adventures")).not.toBeNull();
    expect(
      within(dialog).getByText(
        /Downloads, progress, and learning history stay/,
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
      screen.getByRole("menuitem", {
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
        "We couldn't unsubscribe. This audiobook is still in your library. Try again.",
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
  });

  it("shows colliding local and remote books and retains the selected origin", async () => {
    mocks.localCatalog.mockResolvedValue({
      sharesActiveBackend: false,
      items: [
        {
          id: "same-id",
          title: "Device edition",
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
      await screen.findByRole("button", {
        name: "Open This computer audiobook Device edition",
      }),
    ).not.toBeNull();
    expect(
      await screen.findByRole("button", {
        name: "Open Remote server audiobook Cloud edition",
      }),
    ).not.toBeNull();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Open This computer audiobook Device edition",
      }),
    );
    expect(screen.getByLabelText("current location").textContent).toBe(
      "/audiobook/same-id?origin=local",
    );
  });
});
