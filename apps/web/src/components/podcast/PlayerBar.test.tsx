import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { usePodcast } from "../../context/PodcastContext";
import PlayerBar from "./PlayerBar";

vi.mock("../../context/PodcastContext", () => ({
  usePodcast: vi.fn(),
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
    playbackErrorEpisodeId: null,
    isPlaying: true,
    isLoading: false,
    currentTime: 12,
    duration: 120,
    listenedSeconds: 12,
    playbackRate: 1,
    downloadState: {},
    offlineEpisodes: new Set(),
    storageInfo: null,
    finishedEpisodes: new Set(),
    playEpisode: vi.fn(),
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
