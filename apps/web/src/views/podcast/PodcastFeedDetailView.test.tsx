// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import PodcastFeedDetailView from "./PodcastFeedDetailView";

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const feedDetailResponse = {
  feed: {
    id: 2,
    title: "6 Minute English",
    rss_url: "https://podcasts.example.com/feed.rss",
    image_url: "https://cdn.example.com/feed.jpg",
    artwork: {
      thumbnail_url: "/api/podcast/feed/2/artwork?variant=thumb",
      image_url: "https://cdn.example.com/feed.jpg",
    },
  },
  episodes: [
    {
      id: 101,
      title: "Episode 101",
      audio_url: "https://cdn.example.com/101.mp3",
      image_url: "https://cdn.example.com/feed.jpg",
      artwork: {
        thumbnail_url: "/api/podcast/episode/101/artwork?variant=thumb",
        image_url: "https://cdn.example.com/feed.jpg",
      },
      published_at: "2026-06-06T00:00:00Z",
      duration_seconds: 360,
      file_size: 1000,
      position_seconds: 0,
      progress_percent: 0,
      is_finished: false,
      transcript_status: "missing",
    },
  ],
  is_subscribed: true,
  total_episodes: 1,
};

const finishedFeedDetailResponse = {
  ...feedDetailResponse,
  episodes: feedDetailResponse.episodes.map((episode) => ({
    ...episode,
    position_seconds: episode.duration_seconds,
    progress_percent: 100,
    is_finished: true,
  })),
};

const mocks = vi.hoisted(() => ({
  getFeedDetail: vi.fn(),
  getFavoriteEpisodeIds: vi.fn(),
  usePodcast: vi.fn(),
  usePodcastPlaybackProgress: vi.fn(),
  addToast: vi.fn(),
}));

vi.mock("../../api/podcast", () => ({
  getFeedDetail: mocks.getFeedDetail,
  getFavoriteEpisodeIds: mocks.getFavoriteEpisodeIds,
  checkEpisodeSizes: vi.fn(async () => ({ updated: {} })),
  refreshFeed: vi.fn(async () => ({ new_episodes: 0 })),
  subscribeToPodcast: vi.fn(async () => ({})),
  addFavoriteEpisode: vi.fn(async () => ({})),
  removeFavoriteEpisode: vi.fn(async () => ({})),
  startTranscription: vi.fn(async () => ({})),
  getPodcastTranscriptionJobsBatch: vi.fn(async () => ({ jobs: {} })),
}));

vi.mock("../../context/PodcastContext", () => ({
  usePodcast: mocks.usePodcast,
  usePodcastPlaybackProgress: mocks.usePodcastPlaybackProgress,
}));

vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: {
        transcriptionRemoteMode: "local",
      },
    },
  }),
}));

vi.mock("../../components/ui", () => ({
  useToast: () => ({ addToast: mocks.addToast }),
  Dialog: ({ children, isOpen }: { children: ReactNode; isOpen?: boolean }) =>
    isOpen ? <div>{children}</div> : null,
  DialogButton: ({ children, ...props }: { children: ReactNode }) => (
    <button {...props}>{children}</button>
  ),
}));

vi.mock("../../components/podcast/PlaylistPickerDialog", () => ({
  default: () => null,
}));

vi.mock("../../utils/desktopBridge", () => ({
  getDesktopLocalPodcastEpisodesBatch: vi.fn(async () => []),
  getDesktopLocalPodcastFeedDetail: vi.fn(async () => null),
  isDesktopRuntime: () => false,
  upsertDesktopLocalPodcastEpisode: vi.fn(async () => null),
}));

vi.mock("./runPodcastLocalTranscriptionFlow", () => ({
  runPodcastLocalTranscriptionFlow: vi.fn(async () => undefined),
}));

vi.mock("./PodcastEpisodeListItem", () => ({
  default: ({ episode }: { episode: { title: string } }) => (
    <div data-testid="episode-row">{episode.title}</div>
  ),
}));

describe("PodcastFeedDetailView", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.scrollTo = vi.fn();
    mocks.getFavoriteEpisodeIds.mockResolvedValue({ episode_ids: [] });
    mocks.getFeedDetail.mockResolvedValue(feedDetailResponse);
    mocks.usePodcastPlaybackProgress.mockReturnValue({
      currentTime: 0,
      duration: 0,
    });
    mocks.usePodcast.mockReturnValue({
      currentEpisode: null,
      playbackErrorEpisodeId: null,
      isPlaying: false,
      isLoading: false,
      playEpisode: vi.fn(),
      togglePlayPause: vi.fn(),
      downloadState: {},
      offlineEpisodes: new Set(),
      storageInfo: null,
      startDownload: vi.fn(),
      cancelDownload: vi.fn(),
      removeDownload: vi.fn(),
      finishedEpisodes: new Set(),
    });
  });

  it("loads the first feed page once on initial mount", async () => {
    render(
      <MemoryRouter initialEntries={["/podcast/feed/2"]}>
        <Routes>
          <Route
            path="/podcast/feed/:feedId"
            element={<PodcastFeedDetailView />}
          />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Episode 101")).toBeTruthy();
    expect(
      screen.getByTestId("podcast-background-ambience").style.backgroundImage,
    ).toContain("radial-gradient");
    const infoCard = screen.getByTestId("podcast-feed-info-card");
    expect(infoCard.className).toContain("bg-surface-canvas/40");
    expect(infoCard.className).not.toContain("bg-surface-card");
    expect(infoCard.className).not.toContain("backdrop-blur");

    const searchInput = screen.getByRole("searchbox");
    expect(searchInput.className).toContain("bg-surface-canvas/40");
    expect(searchInput.className).not.toContain("bg-surface-card");

    for (const name of ["Unfinished", "Finished"]) {
      const filter = screen.getAllByRole("button", { name })[0]!;
      expect(filter.className).toContain("bg-surface-canvas/40");
      expect(filter.className).not.toContain("bg-surface-card");
    }
    await waitFor(() =>
      expect(mocks.getFavoriteEpisodeIds).toHaveBeenCalledTimes(1),
    );

    expect(mocks.getFeedDetail).toHaveBeenCalledTimes(1);
    expect(mocks.getFeedDetail).toHaveBeenCalledWith(2, 50, 0, "", "all");
  });

  it("keeps the current detail view visible while a progress filter reload is in flight", async () => {
    const pendingFilteredLoad =
      createDeferred<typeof finishedFeedDetailResponse>();
    mocks.getFeedDetail
      .mockResolvedValueOnce(finishedFeedDetailResponse)
      .mockReturnValueOnce(pendingFilteredLoad.promise);

    render(
      <MemoryRouter initialEntries={["/podcast/feed/2"]}>
        <Routes>
          <Route
            path="/podcast/feed/:feedId"
            element={<PodcastFeedDetailView />}
          />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Episode 101")).toBeTruthy();

    fireEvent.click(screen.getAllByRole("button", { name: "Finished" })[0]!);

    await waitFor(() => expect(mocks.getFeedDetail).toHaveBeenCalledTimes(2));

    expect(screen.getByText("Episode 101")).toBeTruthy();
    expect(screen.queryByText(/Loading podcast/i)).toBeNull();

    pendingFilteredLoad.resolve(finishedFeedDetailResponse);
  });
});
