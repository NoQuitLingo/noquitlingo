import type { ReactNode } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { authService } from "@noquitlingo/api";
import { getPodcastTranscriptionJobsBatch } from "../../api/podcast";
import { createI18nRuntime } from "@noquitlingo/i18n";
import { I18nProvider } from "@noquitlingo/i18n/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadItemState } from "../../context/podcast/usePodcastDownloadManager";

const capabilities = vi.hoisted(() => vi.fn());
vi.mock("@noquitlingo/shared/client-policy", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@noquitlingo/shared/client-policy")
  >()),
  useClientCapabilities: capabilities,
}));

const mocks = vi.hoisted(() => ({
  addToast: vi.fn(),
  getPodcastFavorites: vi.fn(),
  playEpisode: vi.fn(),
  cancelDownload: vi.fn(),
  removeDownload: vi.fn(),
  startDownload: vi.fn(),
  downloadState: {} as Record<number, DownloadItemState>,
  finishedEpisodes: new Set<number>(),
  offlineEpisodes: new Set<number>(),
}));

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    className,
    data,
    itemContent,
  }: {
    className?: string;
    data: unknown[];
    itemContent: (index: number, item: unknown) => ReactNode;
  }) => (
    <div className={className}>
      {data.map((item, index) => (
        <div key={index}>{itemContent(index, item)}</div>
      ))}
    </div>
  ),
}));

vi.mock("../../components/podcast/PodcastLayout", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../../components/podcast/PodcastCoverPlayButton", () => ({
  default: ({ onClick }: { onClick?: () => void }) => (
    <button onClick={onClick}>Play cover</button>
  ),
}));

vi.mock("../../components/podcast/EpisodeSwipeCard", () => ({
  default: ({
    children,
    className,
    episodeId,
  }: {
    children: ReactNode;
    className?: string;
    episodeId: number | string;
  }) => (
    <div className={className} data-testid={`favorite-surface-${episodeId}`}>
      {children}
    </div>
  ),
}));

vi.mock("../../components/podcast/PlaylistPickerDialog", () => ({
  default: () => null,
}));

vi.mock("../../components/ui", () => ({
  useToast: () => ({ addToast: mocks.addToast }),
  Dialog: ({ children, isOpen }: { children: ReactNode; isOpen?: boolean }) =>
    isOpen ? <div>{children}</div> : null,
  DialogButton: ({ children }: { children: ReactNode }) => (
    <button>{children}</button>
  ),
}));

vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: { settings: { transcriptionRemoteUrl: "" } },
  }),
}));

vi.mock("../../context/DesktopRuntimeContext", () => ({
  useOptionalDesktopRuntime: () => null,
}));

vi.mock("../../context/PodcastContext", () => ({
  usePodcast: () => ({
    cancelDownload: mocks.cancelDownload,
    currentEpisode: null,
    downloadState: mocks.downloadState,
    finishedEpisodes: mocks.finishedEpisodes,
    isPlaying: false,
    offlineEpisodes: mocks.offlineEpisodes,
    playEpisode: mocks.playEpisode,
    removeDownload: mocks.removeDownload,
    startDownload: mocks.startDownload,
  }),
}));

vi.mock("../../utils/desktopBridge", () => ({
  isDesktopRuntime: () => Boolean(window.noQuitLingoDesktop),
  getDesktopPodcastTranscription: () =>
    window.noQuitLingoDesktop?.podcastTranscription,
}));

vi.mock("../../utils/podcastFavorites", () => ({
  getPodcastFavorites: mocks.getPodcastFavorites,
  removePodcastFavoriteEpisode: vi.fn(),
}));

vi.mock("../../api/podcast", () => ({
  getPodcastTranscriptionJobsBatch: vi.fn(async () => ({ jobs: {} })),
  saveTranscriptionResult: vi.fn(),
}));

import PodcastFavoritesView from "./PodcastFavoritesView";

const favoriteItems = [
  {
    episode: {
      id: 42,
      title: "Transcript not generated",
      audio_url: "https://example.com/42.mp3",
      transcript_status: "none",
    },
    feed: { id: 7, title: "Learning Feed" },
    favorited_at: "2026-07-09T00:00:00Z",
  },
  {
    episode: {
      id: 43,
      title: "Transcript ready",
      audio_url: "https://example.com/43.mp3",
      transcript_status: "completed",
    },
    feed: { id: 7, title: "Learning Feed" },
    favorited_at: "2026-07-08T00:00:00Z",
  },
  {
    episode: {
      id: 44,
      title: "Transcript failed",
      audio_url: "https://example.com/44.mp3",
      transcript_status: "failed",
    },
    feed: { id: 7, title: "Learning Feed" },
    favorited_at: "2026-07-07T00:00:00Z",
  },
];

describe("PodcastFavoritesView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capabilities.mockReturnValue({
      features: {
        podcast_transcription: {
          state: "available",
          desktop_executor: "server",
        },
      },
    });
    mocks.downloadState = {};
    mocks.offlineEpisodes = new Set();
    mocks.getPodcastFavorites.mockResolvedValue(favoriteItems);
  });

  afterEach(() => {
    authService.setSessionScope(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("checks saved copies before Cloud jobs and withdraws readiness when the copy is removed", async () => {
    authService.setSessionScope("favorite-owner");
    vi.spyOn(authService, "getVerifiedLocalSubject").mockResolvedValue(
      "listener",
    );
    const matches = Promise.withResolvers<number[]>();
    const ready = vi.fn(() => matches.promise);
    vi.stubGlobal("noQuitLingoDesktop", {
      connectedOnly: true,
      podcastTranscription: { ready },
    });
    mocks.offlineEpisodes = new Set([42, 44]);
    const view = () => (
      <MemoryRouter>
        <PodcastFavoritesView />
      </MemoryRouter>
    );
    const { rerender } = render(view());
    const row = within(await screen.findByTestId("favorite-surface-42"));
    await waitFor(() =>
      expect(ready).toHaveBeenCalledWith("favorite-owner", [42, 44]),
    );
    expect(getPodcastTranscriptionJobsBatch).not.toHaveBeenCalled();
    await act(async () => matches.resolve([42]));
    expect(
      row.getByRole("button", { name: /enter intensive listening/i }),
    ).toBeEnabled();
    expect(getPodcastTranscriptionJobsBatch).toHaveBeenCalledExactlyOnceWith([
      43, 44,
    ]);
    mocks.offlineEpisodes = new Set();
    rerender(view());
    expect(
      await row.findByRole("button", { name: "Generate transcript" }),
    ).toBeEnabled();
  });

  it("shows safe retryable copy when favorites cannot load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.getPodcastFavorites.mockRejectedValue(
      new Error("GET /favorites?token=secret failed"),
    );

    render(
      <MemoryRouter>
        <PodcastFavoritesView />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't load your favorite episodes. Check your connection and try again.",
    );
    expect(screen.queryByText(/token=secret/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(mocks.getPodcastFavorites).toHaveBeenCalledTimes(2),
    );
  });

  it("keeps completed transcripts readable without offering generation, retry or restart when Desktop has no executor", async () => {
    capabilities.mockReturnValue({
      features: {
        podcast_transcription: {
          state: "available",
          desktop_executor: "unavailable",
          mobile_input: "mobile_upload",
        },
      },
    });
    render(
      <MemoryRouter>
        <PodcastFavoritesView />
      </MemoryRouter>,
    );
    await screen.findByText("Transcript not generated");
    expect(
      screen.queryByRole("button", { name: "Generate transcript" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: /Tap to retry|hold to retranscribe/i,
      }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: /open intensive listening/i }),
    ).toBeInTheDocument();
  });

  it("uses lightweight desktop rows and keeps transcript state on the book action", async () => {
    render(
      <MemoryRouter>
        <PodcastFavoritesView />
      </MemoryRouter>,
    );

    await screen.findByText("Transcript not generated");

    expect(screen.queryByText("Transcript Missing")).not.toBeInTheDocument();
    expect(screen.queryByText("Transcript Ready")).not.toBeInTheDocument();
    expect(screen.queryByText("Transcript Failed")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Tap to open. Press and hold to retranscribe."),
    ).not.toBeInTheDocument();

    expect(
      screen.getByRole("button", { name: "Generate transcript" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Click to enter intensive listening. Press and hold to retranscribe.",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Transcription failed. Tap to retry.",
      }),
    ).toBeInTheDocument();

    expect(screen.getByTestId("podcast-favorites-list")).toHaveClass(
      "rounded-xl",
    );
    expect(screen.getByTestId("favorite-surface-42")).toHaveClass(
      "border-b",
      "border-border-subtle",
      "bg-surface-canvas/40",
      "hover:bg-surface-raisedHover/60",
    );
    expect(screen.getByTestId("favorite-surface-42")).not.toHaveClass(
      "backdrop-blur-sm",
    );
    expect(screen.getAllByTitle("Remove from favorites")[0]).toHaveClass(
      "h-10",
      "w-10",
      "rounded-lg",
    );
    expect(
      screen.getByRole("button", { name: "By favorite time" }),
    ).toHaveClass("border-transparent");
    expect(screen.queryByText("NOW")).not.toBeInTheDocument();
  });

  it("explains a terminal insecure download without offering Retry for it", async () => {
    mocks.downloadState = {
      42: {
        status: "error",
        progress: 0,
        errorCode: "insecure_audio_source",
        retryable: false,
      },
      43: { status: "error", progress: 0 },
    };
    render(
      <MemoryRouter>
        <PodcastFavoritesView />
      </MemoryRouter>,
    );

    const insecure = within(await screen.findByTestId("favorite-surface-42"));
    expect(insecure.getByRole("status")).toHaveTextContent(
      "This episode uses an unencrypted audio connection",
    );
    const retry = { name: "Download failed. Click to retry." };
    expect(insecure.queryByRole("button", retry)).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId("favorite-surface-43")).getByRole(
        "button",
        retry,
      ),
    ).toBeEnabled();
  });

  it("shows transfer progress only on the downloading favorite and keeps listening progress separate", async () => {
    const first = favoriteItems[0];
    mocks.getPodcastFavorites.mockResolvedValue([
      {
        ...first,
        episode: {
          ...first.episode,
          position_seconds: 24,
          duration_seconds: 120,
        },
      },
      favoriteItems[1],
    ]);
    mocks.downloadState = { 42: { status: "downloading", progress: 0 } };
    const view = () => (
      <MemoryRouter>
        <PodcastFavoritesView />
      </MemoryRouter>
    );
    const { rerender } = render(view());
    const progress = await screen.findByRole("progressbar", {
      name: "Download progress for Transcript not generated",
    });
    expect(progress).not.toHaveAttribute("aria-valuenow");
    expect(progress).toHaveTextContent("Downloading…");

    mocks.downloadState = { 42: { status: "downloading", progress: 64 } };
    rerender(view());
    const row = within(screen.getByTestId("favorite-surface-42"));
    expect(progress).toHaveAttribute("aria-valuenow", "64");
    expect(progress).toHaveTextContent("Downloading 64%");
    expect(row.getByText("20% complete")).toBeVisible();
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    fireEvent.click(row.getByRole("button", { name: "Cancel download" }));
    expect(mocks.cancelDownload).toHaveBeenCalledExactlyOnceWith(42);
  });

  it("reformats existing cards on a locale change without reloading favorites", async () => {
    const runtime = await createI18nRuntime({ locale: "en-US" });
    render(
      <I18nProvider runtime={runtime}>
        <MemoryRouter>
          <PodcastFavoritesView />
        </MemoryRouter>
      </I18nProvider>,
    );
    const formattedFavorite = () =>
      runtime.t("podcast:favorites.favoritedOn", {
        date: runtime.formatter.formatInstant(favoriteItems[0].favorited_at, {
          year: "numeric",
          month: "short",
          day: "numeric",
        }),
      });
    const englishMetadata = formattedFavorite();
    expect(await screen.findByText(englishMetadata)).toBeVisible();
    // Settle the initial transcription-status read before changing only locale.
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await runtime.changeLocale("de-DE");
    });
    expect(formattedFavorite()).not.toBe(englishMetadata);
    expect(screen.getByText(formattedFavorite())).toBeVisible();
    expect(screen.queryByText(englishMetadata)).not.toBeInTheDocument();
    expect(mocks.getPodcastFavorites).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getAllByRole("button", { name: "Play cover" })[0]);
    expect(mocks.playEpisode).toHaveBeenCalledTimes(1);
    expect(mocks.playEpisode).toHaveBeenCalledWith(
      expect.objectContaining({ id: 42 }),
      expect.objectContaining({ id: 7 }),
      null,
      null,
      expect.objectContaining({
        sourceName: runtime.t("podcast:tabs.favorites"),
        entryPoint: "favorites",
      }),
    );
  });

  it("identifies Favorites as the playback entry point", async () => {
    render(
      <MemoryRouter>
        <PodcastFavoritesView />
      </MemoryRouter>,
    );

    await screen.findByText("Transcript not generated");
    fireEvent.click(screen.getAllByRole("button", { name: "Play cover" })[0]);

    expect(mocks.playEpisode).toHaveBeenCalledWith(
      expect.objectContaining({ id: 42 }),
      expect.objectContaining({ id: 7 }),
      null,
      null,
      {
        mode: "single",
        sourceName: "Favorites",
        entryPoint: "favorites",
        orderMode: "ordered",
      },
    );
  });
});
