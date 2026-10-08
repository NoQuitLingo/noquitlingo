import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  usePodcast,
  usePodcastPlaybackProgress,
} from "../../context/PodcastContext";
import PlayerBar from "./PlayerBar";
import { getCurrentPodcastListItems } from "./playerBarCurrentList";

vi.mock("../../context/PodcastContext", () => ({
  usePodcast: vi.fn(),
  usePodcastPlaybackProgress: vi.fn(),
}));

function mockPodcast(overrides = {}) {
  vi.mocked(usePodcast).mockReturnValue({
    currentEpisode: {
      id: 1,
      title: "Episode one",
      audio_url: "blob:episode-one",
      image_url: null,
    },
    currentFeed: { id: 10, title: "Feed", image_url: null },
    currentPlaybackQueue: null,
    currentPlaybackQueueIndex: -1,
    currentPlaybackContext: { mode: "single" },
    playbackErrorEpisodeId: null,
    playbackPhase: "playing",
    isPlaying: true,
    isLoading: false,
    playbackRate: 1,
    downloadState: {},
    offlineEpisodes: new Set(),
    offlineEpisodesLoading: false,
    offlineEpisodesError: false,
    reloadOfflineEpisodes: vi.fn(),
    storageInfo: null,
    finishedEpisodes: new Set(),
    playEpisode: vi.fn(),
    pause: vi.fn(),
    togglePlayPause: vi.fn(),
    skip: vi.fn(),
    seek: vi.fn(),
    stop: vi.fn(),
    setPlaybackRate: vi.fn(),
    startDownload: vi.fn(),
    cancelDownload: vi.fn(),
    removeDownload: vi.fn(),
    clearAllDownloads: vi.fn(),
    liveCaptions: {
      status: "idle",
      source: null,
      partialText: "",
      recentSegments: [],
      isAvailable: true,
    },
    startLiveCaptions: vi.fn(),
    stopLiveCaptions: vi.fn(),
    clearLiveCaptions: vi.fn(),
    ...overrides,
  } as ReturnType<typeof usePodcast>);
}

describe("PlayerBar realtime captions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(usePodcastPlaybackProgress).mockReturnValue({
      currentTime: 12,
      duration: 120,
    });
  });

  it("renders the Live CC control for an active podcast", () => {
    mockPodcast();

    const html = renderToString(
      <MemoryRouter initialEntries={["/podcast/feed/10"]}>
        <PlayerBar />
      </MemoryRouter>,
    );

    expect(html).toContain("Live CC");
  });

  it("renders a current-list control for an active podcast", () => {
    mockPodcast();

    const html = renderToString(
      <MemoryRouter initialEntries={["/podcast/feed/10"]}>
        <PlayerBar />
      </MemoryRouter>,
    );

    expect(html).toContain("Current podcast list");
  });

  it("uses current-list items so episodes before the current one remain visible", () => {
    const item = (id: number, title: string) => ({
      episode: {
        id,
        title,
        audio_url: `blob:${id}`,
      },
      feed: {
        id: 10,
        title: "Feed",
      },
    });

    const items = getCurrentPodcastListItems({
      source_type: "playlist",
      source_id: "pl_1",
      source_name: "Road Trip",
      order_mode: "ordered",
      current_episode_id: 2,
      current_episode: item(2, "Current"),
      upcoming: [item(3, "Next")],
      items: [item(1, "Previous"), item(2, "Current"), item(3, "Next")],
      is_complete: true,
    });

    expect(items.map((entry) => entry.episode.id)).toEqual([1, 2, 3]);
  });

  it("renders partial live caption text", () => {
    mockPodcast({
      liveCaptions: {
        status: "listening",
        partialText: "this is live",
        recentSegments: [],
        isAvailable: true,
      },
    });

    const html = renderToString(
      <MemoryRouter initialEntries={["/podcast/feed/10"]}>
        <PlayerBar />
      </MemoryRouter>,
    );

    expect(html).toContain("this is live");
  });

  it("renders recent live caption context without a clear action", () => {
    mockPodcast({
      liveCaptions: {
        status: "listening",
        partialText: "current words",
        recentSegments: ["previous words"],
        isAvailable: true,
      },
    });

    const html = renderToString(
      <MemoryRouter initialEntries={["/podcast/feed/10"]}>
        <PlayerBar />
      </MemoryRouter>,
    );

    expect(html).toContain("previous words");
    expect(html).toContain("current words");
    expect(html).not.toContain("Clear");
  });
});
