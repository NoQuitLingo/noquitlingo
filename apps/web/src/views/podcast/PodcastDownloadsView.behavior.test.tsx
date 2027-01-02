import type { ReactNode } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import * as api from "@noquitlingo/api";
import { notifyContentProgressChanged } from "@noquitlingo/shared";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWebLocalFixture } from "../../test/localDataFixture";
import * as audio from "../../utils/desktopAudioLibrary";
import { setPodcastDevicePreferences } from "../../utils/devicePodcast";

vi.mock("@noquitlingo/shared/client-policy", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@noquitlingo/shared/client-policy")
  >()),
  useClientCapabilities: () => ({
    features: {
      podcast_transcription: { state: "available", desktop_executor: "server" },
    },
  }),
}));

const mocks = vi.hoisted(() => ({
  addToast: vi.fn(),
  usePodcast: vi.fn(),
  usePodcastPlaybackProgress: vi.fn(),
  getEpisodesBatch: vi.fn(),
  readPodcastLibraryEpisodes: vi.fn(),
  getPodcastTranscriptionJobsBatch: vi.fn(),
  getFavoriteEpisodeIds: vi.fn(),
  addFavoriteEpisode: vi.fn(),
  removeFavoriteEpisode: vi.fn(),
  saveTranscriptionResult: vi.fn(),
  isDesktopRuntime: vi.fn(),
}));

vi.mock("../../components/podcast/PodcastLayout", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../../components/podcast/PlaylistPickerDialog", () => ({
  default: () => null,
}));

vi.mock("../../components/ui", () => ({
  useToast: () => ({ addToast: mocks.addToast }),
}));

vi.mock("../../context/PodcastContext", () => ({
  usePodcast: mocks.usePodcast,
  usePodcastPlaybackProgress: mocks.usePodcastPlaybackProgress,
}));

vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: { settings: { transcriptionRemoteUrl: "" } },
  }),
}));

vi.mock("@noquitlingo/shared/local-data", async (original) => ({
  ...(await original<typeof import("@noquitlingo/shared/local-data")>()),
  readPodcastLibraryEpisodes: mocks.readPodcastLibraryEpisodes,
}));

vi.mock("../../api/podcast", () => ({
  getEpisodesBatch: mocks.getEpisodesBatch,
  getPodcastTranscriptionJobsBatch: mocks.getPodcastTranscriptionJobsBatch,
  getFavoriteEpisodeIds: mocks.getFavoriteEpisodeIds,
  addFavoriteEpisode: mocks.addFavoriteEpisode,
  removeFavoriteEpisode: mocks.removeFavoriteEpisode,
  saveTranscriptionResult: mocks.saveTranscriptionResult,
}));

vi.mock("../../utils/desktopBridge", () => ({
  getDesktopLocalPodcastEpisodesBatch: vi.fn(async () => []),
  getDesktopLocalPodcastFeedDetail: vi.fn(async () => null),
  isDesktopRuntime: mocks.isDesktopRuntime,
  getDesktopPodcastTranscription: () =>
    window.noQuitLingoDesktop?.podcastTranscription,
  listDesktopTasks: vi.fn(async () => []),
  removeDesktopTask: vi.fn(async () => undefined),
  upsertDesktopLocalPodcastEpisode: vi.fn(async () => null),
  upsertDesktopTask: vi.fn(async () => undefined),
}));

import PodcastDownloadsView from "./PodcastDownloadsView";
import * as desktopTranscription from "./runDesktopPodcastTranscription";

beforeEach(() => {
  mocks.readPodcastLibraryEpisodes.mockImplementation(
    async (ids: number[]) => ({
      data: await mocks.getEpisodesBatch(ids),
      complete: true,
      source: "local",
    }),
  );
});

describe("PodcastDownloadsView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isDesktopRuntime.mockReturnValue(false);
    localStorage.clear();
    mocks.usePodcastPlaybackProgress.mockReturnValue({
      currentTime: 0,
      duration: 0,
    });
    mocks.getFavoriteEpisodeIds.mockResolvedValue({ episode_ids: [] });
    mocks.getPodcastTranscriptionJobsBatch.mockResolvedValue({ jobs: {} });
    mocks.saveTranscriptionResult.mockResolvedValue(undefined);
    mocks.getEpisodesBatch.mockResolvedValue([
      {
        episode: {
          id: 42,
          title: "Science Hour",
          audio_url: "https://example.com/science.mp3",
          duration_seconds: 1800,
          transcript_status: "none",
        },
        feed: {
          id: 7,
          title: "Learning Feed",
        },
      },
    ]);
    mocks.usePodcast.mockReturnValue({
      currentEpisode: null,
      playbackErrorEpisodeId: null,
      isPlaying: false,
      playEpisode: vi.fn(),
      togglePlayPause: vi.fn(),
      offlineEpisodes: new Set([42]),
      storageInfo: {
        used: 1048576,
        quota: 10485760,
        usedMB: "1.0",
        quotaMB: "10.0",
      },
      startDownload: vi.fn(),
      removeDownload: vi.fn(),
      clearAllDownloads: vi.fn(),
      offlineEpisodesLoading: false,
      offlineEpisodesError: false,
      reloadOfflineEpisodes: vi.fn(),
      downloadState: {
        42: { status: "downloading", progress: 64 },
      },
      cancelDownload: vi.fn(),
      finishedEpisodes: new Set(),
    });
  });

  afterEach(() => {
    api.authService.setSessionScope(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("does not show an empty state while the download index is hydrating", async () => {
    const context = mocks.usePodcast();
    mocks.usePodcast.mockReturnValue({
      ...context,
      offlineEpisodes: new Set(),
      offlineEpisodesLoading: true,
      downloadState: {},
    });
    let resolveMetadata!: (items: unknown[]) => void;
    mocks.getEpisodesBatch.mockReturnValue(
      new Promise((resolve) => {
        resolveMetadata = resolve;
      }),
    );
    const { rerender } = render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );

    expect(
      screen.queryByText("No downloaded episodes"),
    ).not.toBeInTheDocument();
    expect(mocks.getEpisodesBatch).not.toHaveBeenCalled();

    mocks.usePodcast.mockReturnValue({
      ...context,
      offlineEpisodesLoading: false,
      downloadState: {},
    });
    rerender(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );
    expect(
      screen.queryByText("No downloaded episodes"),
    ).not.toBeInTheDocument();
    await act(async () => {
      resolveMetadata([
        {
          episode: {
            id: 42,
            title: "Science Hour",
            audio_url: "https://example.com/science.mp3",
          },
          feed: { id: 7, title: "Learning Feed" },
        },
      ]);
    });
    expect(await screen.findByText("Science Hour")).toBeVisible();
    expect(
      screen.queryByText("No downloaded episodes"),
    ).not.toBeInTheDocument();
  });

  it("shows a genuine empty state only after index hydration succeeds", async () => {
    const context = mocks.usePodcast();
    mocks.usePodcast.mockReturnValue({
      ...context,
      offlineEpisodes: new Set(),
      offlineEpisodesLoading: true,
      downloadState: {},
    });
    const { rerender } = render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );
    expect(
      screen.queryByText("No downloaded episodes"),
    ).not.toBeInTheDocument();
    mocks.usePodcast.mockReturnValue({
      ...mocks.usePodcast(),
      offlineEpisodesLoading: false,
    });
    rerender(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );
    expect(await screen.findByText("No downloaded episodes")).toBeVisible();
    expect(mocks.getEpisodesBatch).not.toHaveBeenCalled();
  });

  it("shows retryable recovery rather than an empty state for an unavailable index", async () => {
    const context = mocks.usePodcast();
    mocks.usePodcast.mockReturnValue({
      ...context,
      offlineEpisodes: new Set(),
      offlineEpisodesError: true,
      downloadState: {},
    });
    render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't load your downloads",
    );
    expect(
      screen.queryByText("No downloaded episodes"),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(context.reloadOfflineEpisodes).toHaveBeenCalledOnce();
    expect(mocks.getEpisodesBatch).not.toHaveBeenCalled();
  });

  it("settles when the hydrated IDs have no available episode metadata", async () => {
    mocks.getEpisodesBatch.mockResolvedValue([]);
    render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );
    expect(await screen.findByText("No downloaded episodes")).toBeVisible();
  });

  it("discards an older metadata response after the episode ID set changes", async () => {
    let finishOld!: (items: unknown[]) => void;
    mocks.getEpisodesBatch.mockReturnValueOnce(
      new Promise((resolve) => {
        finishOld = resolve;
      }),
    );
    const { rerender } = render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );
    mocks.usePodcast.mockReturnValue({
      ...mocks.usePodcast(),
      offlineEpisodes: new Set([99]),
      downloadState: {},
    });
    mocks.getEpisodesBatch.mockResolvedValueOnce([
      {
        episode: {
          id: 99,
          title: "New download",
          audio_url: "https://example.com/new.mp3",
        },
        feed: { id: 7, title: "Learning Feed" },
      },
    ]);
    rerender(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );
    expect(await screen.findByText("New download")).toBeVisible();
    await act(async () =>
      finishOld([
        {
          episode: {
            id: 42,
            title: "Old download",
            audio_url: "https://example.com/old.mp3",
          },
          feed: { id: 7, title: "Learning Feed" },
        },
      ]),
    );
    expect(screen.getByText("New download")).toBeVisible();
    expect(screen.queryByText("Old download")).not.toBeInTheDocument();
  });

  it("shows safe retryable copy when download metadata cannot load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.getEpisodesBatch.mockRejectedValue(
      new Error("GET C:\\private\\downloads.json?token=secret failed"),
    );

    render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't load your downloads. Check your connection and try again.",
    );
    expect(screen.queryByText(/private|token=secret/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(mocks.getEpisodesBatch).toHaveBeenCalledTimes(2),
    );
  });

  it("keeps saved episodes playable while online transcription status is pending or unavailable", async () => {
    const context = mocks.usePodcast();
    mocks.usePodcast.mockReturnValue({ ...context, downloadState: {} });
    mocks.readPodcastLibraryEpisodes.mockResolvedValueOnce({
      data: [
        {
          episode: {
            id: 42,
            title: "Saved offline episode",
            audio_url: "https://audio.example/saved.mp3",
          },
          feed: { id: 7, title: "Saved feed" },
        },
      ],
      source: "local",
      complete: true,
    });
    mocks.getEpisodesBatch.mockRejectedValue(new TypeError("offline"));
    let failJobs!: (error: Error) => void;
    mocks.getPodcastTranscriptionJobsBatch.mockReturnValue(
      new Promise((_, reject) => {
        failJobs = reject;
      }),
    );
    render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Saved offline episode")).toBeVisible();
    await waitFor(() =>
      expect(mocks.getPodcastTranscriptionJobsBatch).toHaveBeenCalledWith([42]),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mocks.getEpisodesBatch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTitle("Play"));
    expect(context.playEpisode).toHaveBeenCalledWith(
      expect.objectContaining({ id: 42, title: "Saved offline episode" }),
      expect.objectContaining({ id: 7, title: "Saved feed" }),
      null,
      null,
      expect.objectContaining({ entryPoint: "downloads" }),
    );
    await act(async () => failJobs(new TypeError("offline")));
    expect(screen.getByText("Saved offline episode")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("opens a scoped desktop download before a cold metadata read completes", async () => {
    const scope = "test-backend/download-owner";
    api.authService.setSessionScope(scope);
    localStorage.setItem(
      `desktop_exported_audio_map_v2::${encodeURIComponent(scope)}`,
      JSON.stringify({
        version: 2,
        scope,
        records: {
          42: {
            path: "C:/podcasts/download.mp3",
            sourceTitle: "Indexed episode",
          },
        },
      }),
    );
    const context = mocks.usePodcast();
    mocks.isDesktopRuntime.mockReturnValue(true);
    mocks.usePodcast.mockReturnValue({ ...context, downloadState: {} });
    let finishMetadata!: (value: unknown) => void;
    mocks.readPodcastLibraryEpisodes.mockReturnValueOnce(
      new Promise((resolve) => {
        finishMetadata = resolve;
      }),
    );
    render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Indexed episode")).toBeVisible();
    fireEvent.click(screen.getByTitle("Play"));
    expect(context.playEpisode).toHaveBeenCalledWith(
      { id: 42, title: "Indexed episode", audio_url: "" },
      null,
      null,
      null,
      expect.objectContaining({ entryPoint: "downloads" }),
    );

    await act(async () =>
      finishMetadata({ data: await mocks.getEpisodesBatch([42]) }),
    );
    expect(screen.getByText("Science Hour")).toBeVisible();
    expect(screen.getByText("Learning Feed")).toBeVisible();
  });

  it("renders downloading episodes in the list without a separate task center", async () => {
    render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );

    expect(await screen.findAllByText("Science Hour")).toHaveLength(1);
    expect(screen.queryByText("Task Center")).not.toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "64",
    );
    expect(screen.getByRole("progressbar")).toHaveTextContent(
      "Downloading 64%",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel download for Science Hour" }),
    );
    expect(mocks.usePodcast().cancelDownload).toHaveBeenCalledWith(42);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText("Transcript Missing")).not.toBeInTheDocument();
  });

  it("keeps completed audio on Cancel and removes only the confirmed download", async () => {
    const context = mocks.usePodcast();
    context.removeDownload.mockResolvedValue(true);
    mocks.usePodcast.mockReturnValue({ ...context, downloadState: {} });
    render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );

    await screen.findByText("Science Hour");
    const [swipeDelete, rowDelete] = screen.getAllByRole("button", {
      name: "Delete downloaded episode",
    });
    fireEvent.click(swipeDelete);
    const dialog = screen.getByRole("dialog", { name: "Delete download?" });
    expect(dialog).toHaveTextContent("Science Hour");
    expect(dialog).toHaveAttribute("data-dialog-presentation", "compact");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(dialog).not.toBeInTheDocument();
    expect(context.removeDownload).not.toHaveBeenCalled();
    expect(screen.getByText("Science Hour")).toBeVisible();

    fireEvent.click(rowDelete);
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Delete download?" }),
      ).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => expect(screen.queryByText("Science Hour")).toBeNull());
    expect(context.removeDownload).toHaveBeenCalledExactlyOnceWith(
      42,
      "https://example.com/science.mp3",
    );
    expect(context.cancelDownload).not.toHaveBeenCalled();
  });

  it("follows saved, refreshed and late completion progress without reopening Downloads", async () => {
    const local = await vi.importActual<
      typeof import("@noquitlingo/shared/local-data")
    >("@noquitlingo/shared/local-data");
    mocks.readPodcastLibraryEpisodes.mockImplementation(
      local.readPodcastLibraryEpisodes,
    );
    mocks.isDesktopRuntime.mockReturnValue(true);
    mocks.usePodcast.mockReturnValue({
      ...mocks.usePodcast(),
      downloadState: {},
    });
    const scope = createCacheScope("https://backend.test", "listener");
    api.authService.setSessionScope(scope);
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(scope);
    const fixture = await createWebLocalFixture(cache);
    const record = (position_seconds: number, is_finished = false) => ({
      episode: {
        id: 42,
        title: "Science Hour",
        audio_url: "https://example.com/science.mp3",
        duration_seconds: 100,
        position_seconds,
        progress_percent: position_seconds,
        is_finished,
      },
      feed: { id: 7, title: "Learning Feed" },
    });
    try {
      await local.ingestPodcastRecords(await fixture.runtime.context(), [
        record(54),
      ]);
      const refresh = Promise.withResolvers<ReturnType<typeof record>[]>();
      vi.spyOn(api, "apiPost")
        .mockReturnValueOnce(refresh.promise)
        .mockResolvedValue([record(100, true)]);
      const { unmount } = render(
        <MemoryRouter>
          <PodcastDownloadsView />
        </MemoryRouter>,
      );
      expect(await screen.findByText("54% complete")).toBeVisible();
      refresh.resolve([record(100)]);
      expect(await screen.findByText("100% complete")).toBeVisible();

      act(() =>
        notifyContentProgressChanged({
          sourceType: "podcast",
          contentId: "42",
          status: "finished",
          origin: "web",
        }),
      );
      await waitFor(() =>
        expect(screen.getByTitle("Play")).toHaveAccessibleDescription(
          "Completed",
        ),
      );
      expect(screen.queryByText("100% complete")).not.toBeInTheDocument();
      unmount();
    } finally {
      fixture.dispose();
      cache.dispose();
    }
  });

  it("asks the player to resolve saved progress for a downloaded episode", async () => {
    const playEpisode = vi.fn();
    mocks.usePodcast.mockReturnValue({
      ...mocks.usePodcast(),
      playEpisode,
      downloadState: {},
    });
    render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );

    await screen.findByText("Science Hour");
    fireEvent.click(screen.getByTitle("Play"));

    expect(playEpisode).toHaveBeenCalledWith(
      expect.objectContaining({ id: 42 }),
      expect.objectContaining({ id: 7 }),
      null,
      null,
      {
        mode: "single",
        sourceName: "Downloads",
        entryPoint: "downloads",
        orderMode: "ordered",
      },
    );
  });

  it("uses the shared muted background without a redundant offline badge", async () => {
    const previousContext = mocks.usePodcast();
    mocks.usePodcast.mockReturnValue({
      ...previousContext,
      downloadState: {},
      finishedEpisodes: new Set([42]),
    });

    render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );

    const heading = await screen.findByRole("heading", {
      name: "Science Hour",
    });
    expect(screen.getByTitle("Play")).toHaveAccessibleDescription("Completed");
    expect(screen.getByText("Completed")).toHaveClass("sr-only");
    expect(screen.queryByText("Offline")).not.toBeInTheDocument();

    const episodeSurface = heading.closest(".group");
    expect(episodeSurface).toHaveClass(
      "border-b",
      "border-border-subtle",
      "bg-surface-canvas/40",
      "hover:bg-surface-raisedHover/60",
    );
    expect(episodeSurface).not.toHaveClass("bg-surface-raised/50");
    expect(screen.getByTitle("Play")).toHaveClass(
      "h-12",
      "w-12",
      "sm:h-14",
      "sm:w-14",
    );
    const desktopFavoriteAction = screen
      .getAllByTitle("Add to favorites")
      .find((element) => element.classList.contains("h-10"));
    expect(desktopFavoriteAction).toHaveClass("h-10", "w-10", "rounded-lg");
  });

  it("does not refetch metadata when only download progress changes", async () => {
    const { rerender } = render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );

    expect(await screen.findAllByText("Science Hour")).toHaveLength(1);
    expect(mocks.getEpisodesBatch).toHaveBeenCalledTimes(1);

    const previousContext = mocks.usePodcast();
    mocks.usePodcast.mockReturnValue({
      ...previousContext,
      downloadState: {
        42: { status: "downloading", progress: 65 },
      },
    });

    rerender(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );

    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "65",
    );
    await waitFor(() =>
      expect(mocks.getEpisodesBatch).toHaveBeenCalledTimes(1),
    );
  });

  it("uses an inline status description instead of a summary card", async () => {
    render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );

    await screen.findByText("Science Hour");

    const status = screen.getByRole("status", {
      name: "Offline downloads status",
    });

    expect(status).toHaveTextContent("1 episode");
    expect(status).toHaveTextContent("1 MB used");
    expect(status).not.toHaveTextContent("10% storage");
    expect(status).not.toHaveTextContent("1 used");
    expect(status).not.toHaveTextContent("Offline downloads");
    expect(status.className).toContain("justify-center");
    expect(status.className).not.toContain("rounded-2xl");
    expect(status.className).not.toContain("border");
    expect(status.className).not.toContain("bg-surface-card");
    expect(
      screen.queryByRole("button", { name: "Refresh downloads" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Clear" }),
    ).not.toBeInTheDocument();
  });

  it("shows a known audio policy reason without an ineffective retry action", async () => {
    mocks.usePodcast.mockReturnValue({
      ...mocks.usePodcast(),
      offlineEpisodes: new Set(),
      downloadState: {
        42: {
          status: "error",
          progress: 0,
          errorCode: "insecure_audio_source",
          retryable: false,
        },
      },
    });
    render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );
    expect(
      await screen.findByText(
        "This episode uses an unencrypted audio connection, which this app doesn\'t support. Choose another episode.",
      ),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /Retry download/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Cancel download/ }),
    ).toBeVisible();
  });

  it("keeps failed tasks compact with direct retry and cancellation, not playback or audio deletion", async () => {
    mocks.getEpisodesBatch.mockResolvedValue([
      {
        episode: {
          id: 42,
          title: "Broken Download",
          audio_url: "https://example.com/broken.mp3",
          duration_seconds: 900,
          transcript_status: "none",
        },
        feed: {
          id: 7,
          title: "Learning Feed",
        },
      },
    ]);
    mocks.usePodcast.mockReturnValue({
      currentEpisode: null,
      playbackErrorEpisodeId: null,
      isPlaying: false,
      playEpisode: vi.fn(),
      togglePlayPause: vi.fn(),
      offlineEpisodes: new Set(),
      storageInfo: {
        used: 1048576,
        quota: 10485760,
        usedMB: "1.0 MB",
        quotaMB: "10.0 MB",
      },
      startDownload: vi.fn(),
      removeDownload: vi.fn(),
      clearAllDownloads: vi.fn(),
      downloadState: {
        42: {
          status: "error",
          progress: 76,
          error: "GET C:\\private\\downloads.json?token=secret failed",
        },
      },
      cancelDownload: vi.fn(),
      finishedEpisodes: new Set(),
    });

    render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );

    expect(await screen.findAllByText("Broken Download")).toHaveLength(1);
    expect(screen.queryByText("Task Center")).not.toBeInTheDocument();
    expect(screen.getByText("Download failed")).toBeInTheDocument();
    const retry = screen.getByRole("button", {
      name: "Retry download for Broken Download",
    });
    expect(retry).toHaveClass("h-11", "w-11");
    expect(retry.className).not.toMatch(/rounded|bg-/);
    expect(
      screen.getByText("Failed episodes aren't saved on this device."),
    ).toBeVisible();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/76%|private|token=secret/i),
    ).not.toBeInTheDocument();
    expect(screen.queryByTitle("Play")).not.toBeInTheDocument();
    fireEvent.click(retry);
    expect(mocks.usePodcast().startDownload).toHaveBeenCalledWith(
      expect.objectContaining({ id: 42 }),
      "saved",
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Cancel download for Broken Download",
      }),
    );
    expect(mocks.usePodcast().cancelDownload).toHaveBeenCalledWith(42);
    expect(mocks.usePodcast().removeDownload).not.toHaveBeenCalled();
  });

  it("opens a saved transcript after switching from Cloud to On this device without starting a job", async () => {
    api.authService.setSessionScope("download-owner");
    vi.spyOn(api.authService, "getVerifiedLocalSubject").mockResolvedValue(
      "listener",
    );
    const ready = vi.fn(async () => []);
    vi.stubGlobal("noQuitLingoDesktop", {
      connectedOnly: true,
      podcastTranscription: { ready },
    });
    mocks.isDesktopRuntime.mockReturnValue(true);
    const context = mocks.usePodcast();
    mocks.usePodcast.mockReturnValue({ ...context, downloadState: {} });
    mocks.getEpisodesBatch.mockResolvedValue([
      {
        episode: {
          id: 42,
          title: "Science Hour",
          audio_url: "https://example.com/science.mp3",
          transcript_status: "completed",
        },
        feed: null,
      },
    ]);
    const failedReplacement = {
      jobs: { 42: { id: "replacement", episode_id: 42, status: "failed" } },
    };
    const jobs = Promise.withResolvers<typeof failedReplacement>();
    mocks.getPodcastTranscriptionJobsBatch.mockReturnValue(jobs.promise);
    const generate = vi
      .spyOn(desktopTranscription, "runDesktopPodcastTranscription")
      .mockResolvedValue(false);

    render(
      <MemoryRouter initialEntries={["/podcast/downloads"]}>
        <Routes>
          <Route path="/podcast/downloads" element={<PodcastDownloadsView />} />
          <Route
            path="/player/podcast/42"
            element={<h1>Intensive player</h1>}
          />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(mocks.getPodcastTranscriptionJobsBatch).toHaveBeenCalledWith([42]),
    );
    await act(async () => jobs.resolve(failedReplacement));
    expect(
      screen.getAllByRole("button", { name: /enter intensive listening/i })[0],
    ).toBeEnabled();

    act(() => setPodcastDevicePreferences({ provider: "device" }));
    const [book] = await screen.findAllByRole("button", {
      name: /enter intensive listening/i,
    });
    fireEvent.click(book);
    expect(
      await screen.findByRole("heading", { name: "Intensive player" }),
    ).toBeVisible();
    expect(generate).not.toHaveBeenCalled();
  });

  it("keeps cancel and private removal on the same Intensive Listening control despite a pending Cloud job", async () => {
    const scope = "download-owner";
    api.authService.setSessionScope(scope);
    vi.spyOn(api.authService, "getVerifiedLocalSubject").mockResolvedValue(
      "listener",
    );
    vi.spyOn(audio, "resolveDesktopExportedAudioForPlayback").mockResolvedValue(
      {
        path: "C:/podcasts/episode.mp3",
        size: 300,
        mtimeMs: 10,
        updatedAt: "2026-01-01",
      },
    );
    const request = Promise.withResolvers<void>();
    let saved = false;
    const device = {
      ready: vi.fn(async () => (saved ? [42] : [])),
      models: vi
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValue([{ id: "nano", installed: true }]),
      subscribe: vi.fn(() => () => {}),
      start: vi
        .fn()
        .mockReturnValueOnce(request.promise)
        .mockImplementationOnce(async () => {
          saved = true;
        }),
      cancel: vi.fn(async () => request.reject(new Error("cancelled"))),
      removeTranscript: vi.fn(async () => {
        saved = false;
      }),
    };
    vi.stubGlobal("noQuitLingoDesktop", {
      connectedOnly: true,
      podcastTranscription: device,
    });
    setPodcastDevicePreferences({ provider: "device", model: "nano" });
    mocks.isDesktopRuntime.mockReturnValue(true);
    mocks.usePodcast.mockReturnValue({
      ...mocks.usePodcast(),
      downloadState: {},
    });
    mocks.getEpisodesBatch.mockResolvedValue([
      {
        episode: {
          id: 42,
          title: "Science Hour",
          audio_url: "",
          transcript_status: "processing",
        },
        feed: null,
      },
    ]);
    const page = () =>
      render(
        <MemoryRouter>
          <PodcastDownloadsView />
        </MemoryRouter>,
      );
    const { unmount } = page();
    const generate = () =>
      screen.findByRole("button", {
        name: "Generate transcript for intensive listening",
      });
    const book = await generate();
    const originalActionCount = screen.getAllByRole("button").length;
    fireEvent.click(book);
    await waitFor(() =>
      expect(mocks.addToast).toHaveBeenCalledWith(
        "Install the selected model in Settings or choose Cloud.",
        "error",
      ),
    );
    expect(device.start).not.toHaveBeenCalled();
    fireEvent.click(await generate());
    await waitFor(() => expect(device.start).toHaveBeenCalledOnce());
    unmount();
    page();
    const stop = (await screen.findAllByTitle("Cancel transcription"))[0];
    expect(screen.getAllByRole("button")).toHaveLength(originalActionCount);
    fireEvent.click(stop);
    expect(device.cancel).toHaveBeenCalledExactlyOnceWith(
      device.start.mock.calls[0][0].requestId,
    );
    fireEvent.click(await generate());
    const [swipeBook] = await screen.findAllByTitle(
      /Right-click or hold for transcript options/,
    );
    expect(screen.getAllByRole("button")).toHaveLength(originalActionCount);
    fireEvent.contextMenu(swipeBook);
    expect(screen.getByRole("button", { name: "Retranscribe" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(device.removeTranscript).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(await generate()).toBeEnabled();
    expect(device.removeTranscript).toHaveBeenCalledExactlyOnceWith(scope, 42);
    expect(mocks.getPodcastTranscriptionJobsBatch).not.toHaveBeenCalled();
    expect(mocks.saveTranscriptionResult).not.toHaveBeenCalled();
    expect(mocks.usePodcast().removeDownload).not.toHaveBeenCalled();
    expect(mocks.usePodcast().startDownload).not.toHaveBeenCalled();
  });

  it("announces transcription completion without a saving notice", async () => {
    mocks.isDesktopRuntime.mockReturnValue(true);
    mocks.usePodcast.mockReturnValue({
      ...mocks.usePodcast(),
      downloadState: {},
    });
    vi.spyOn(
      desktopTranscription,
      "runDesktopPodcastTranscription",
    ).mockImplementationOnce(async ({ onAccepted, onStage }) => {
      onAccepted("desktop_local");
      onStage?.("saving");
      return true;
    });
    render(
      <MemoryRouter>
        <PodcastDownloadsView />
      </MemoryRouter>,
    );

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Generate transcript for intensive listening",
      }),
    );
    await waitFor(() =>
      expect(mocks.addToast).toHaveBeenCalledExactlyOnceWith(
        "Transcript ready.",
        "success",
      ),
    );
  });

  it.each([true, false])(
    "polls a Cloud replacement despite cached completion and checks publication (available: %s)",
    async (available) => {
      vi.useFakeTimers();
      mocks.usePodcast.mockReturnValue({
        ...mocks.usePodcast(),
        downloadState: {},
      });
      mocks.getEpisodesBatch.mockResolvedValue([
        {
          episode: {
            id: 42,
            title: "Science Hour",
            audio_url: "https://example.com/science.mp3",
            transcript_status: "completed",
          },
          feed: null,
        },
      ]);
      mocks.getPodcastTranscriptionJobsBatch
        .mockResolvedValueOnce({
          jobs: {
            42: { id: "replacement", episode_id: 42, status: "processing" },
          },
          transcripts: { 42: { revision: "old", available: true } },
        })
        .mockResolvedValue({
          jobs: {},
          transcripts: {
            42: { revision: available ? "new" : "missing", available },
          },
        });

      try {
        render(
          <MemoryRouter>
            <PodcastDownloadsView />
          </MemoryRouter>,
        );
        await vi.waitFor(() =>
          expect(screen.getByText("Transcribing")).toBeInTheDocument(),
        );
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5000);
        });
        expect(mocks.getPodcastTranscriptionJobsBatch).toHaveBeenCalledTimes(2);
        expect(screen.queryByText("Transcribing")).not.toBeInTheDocument();
        expect(Boolean(screen.queryByText("Transcript Ready"))).toBe(available);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("stops a hydrated transcription spinner after the durable job fails", async () => {
    vi.useFakeTimers();
    localStorage.setItem(
      "noquitlingo.podcast.desktopLocalTranscriptionJobs.v1",
      JSON.stringify({
        "job-42": {
          podcastJobId: "job-42",
          episodeId: 42,
          updatedAt: "2026-07-21T00:00:00.000Z",
        },
      }),
    );
    mocks.usePodcast.mockReturnValue({
      ...mocks.usePodcast(),
      downloadState: {},
    });
    mocks.getEpisodesBatch
      .mockResolvedValueOnce([
        {
          episode: {
            id: 42,
            title: "Science Hour",
            audio_url: "https://example.com/science.mp3",
            transcript_status: "pending",
          },
          feed: { id: 7, title: "Learning Feed" },
        },
      ])
      .mockResolvedValue([
        {
          episode: {
            id: 42,
            title: "Science Hour",
            audio_url: "https://example.com/science.mp3",
            transcript_status: "failed",
          },
          feed: { id: 7, title: "Learning Feed" },
        },
      ]);
    mocks.getPodcastTranscriptionJobsBatch
      .mockResolvedValueOnce({
        jobs: {
          42: {
            id: "job-42",
            episode_id: 42,
            status: "queued",
            trigger: "desktop_local",
          },
        },
      })
      .mockResolvedValue({ jobs: {} });

    try {
      render(
        <MemoryRouter>
          <PodcastDownloadsView />
        </MemoryRouter>,
      );
      await vi.waitFor(() =>
        expect(screen.getByText("Transcribing")).toBeInTheDocument(),
      );

      localStorage.setItem(
        "noquitlingo.podcast.desktopLocalTranscriptionJobs.v1",
        "{}",
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });

      expect(mocks.getEpisodesBatch).toHaveBeenCalledTimes(2);
      expect(screen.queryByText("Transcribing")).not.toBeInTheDocument();
      expect(screen.getByText("Transcript Failed")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("PodcastDownloadsView desktop transcript badge visibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isDesktopRuntime.mockReturnValue(false);
    localStorage.clear();
    mocks.usePodcastPlaybackProgress.mockReturnValue({
      currentTime: 0,
      duration: 0,
    });
    mocks.getFavoriteEpisodeIds.mockResolvedValue({ episode_ids: [] });
    mocks.getPodcastTranscriptionJobsBatch.mockResolvedValue({ jobs: {} });
    mocks.saveTranscriptionResult.mockResolvedValue(undefined);
  });

  it.each([
    [
      "completed",
      "Transcript Ready",
      "Click to enter intensive listening. Press and hold to retranscribe.",
    ],
    [
      "processing",
      "Transcribing",
      "Transcription in progress. Press and hold to force restart if it seems stuck.",
    ],
  ])(
    "hides the %s badge on desktop and keeps the transcript action",
    async (status, badge, actionTitle) => {
      mocks.isDesktopRuntime.mockReturnValue(true);

      mocks.getEpisodesBatch.mockResolvedValue([
        {
          episode: {
            id: 42,
            title: "Science Hour",
            audio_url: "https://example.com/science.mp3",
            transcript_status: status,
          },
          feed: { id: 7, title: "Learning Feed" },
        },
      ]);
      mocks.usePodcast.mockReturnValue({
        currentEpisode: null,
        playbackErrorEpisodeId: null,
        isPlaying: false,
        playEpisode: vi.fn(),
        togglePlayPause: vi.fn(),
        offlineEpisodes: new Set([42]),
        storageInfo: {
          used: 1048576,
          quota: 10485760,
          usedMB: "1.0",
        },
        downloadState: {},
        finishedEpisodes: new Set(),
        startDownload: vi.fn(),
        removeDownload: vi.fn(),
        cancelDownload: vi.fn(),
      });

      render(
        <MemoryRouter>
          <PodcastDownloadsView />
        </MemoryRouter>,
      );

      await screen.findByText("Science Hour");
      expect(screen.queryByText(badge)).not.toBeInTheDocument();
      expect(
        screen.getAllByRole("button", { name: actionTitle }),
      ).not.toHaveLength(0);
    },
  );
});
