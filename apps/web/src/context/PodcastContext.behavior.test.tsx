import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  notifyContentProgressChanged: vi.fn(),
  resolvePodcastAudioSource: vi.fn(),
  savePositionLocal: vi.fn(),
  getLocalPosition: vi.fn(),
  getLatestPosition: vi.fn(),
  syncPosition: vi.fn(),
  trackerInstances: [] as Array<{
    episodeId: number;
    start: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
    ingest: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("@lumoralingo/shared", () => ({
  notifyContentProgressChanged: mocks.notifyContentProgressChanged,
}));

vi.mock("./GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: {
        podcastSpeed: 1,
        podcastProxyPlaybackEnabled: false,
        realtimeCaptionProvider: "",
        realtimeCaptionWsUrl: "",
        desktopContentDownloadDir: "",
      },
    },
    actions: { updateSetting: vi.fn() },
  }),
}));

vi.mock("./AuthContext", () => ({
  useAuth: () => ({
    user: { id: "u1" },
    isAuthenticated: true,
    loading: false,
  }),
}));

vi.mock("../components/ui", () => ({
  useToast: () => ({ addToast: vi.fn() }),
}));

vi.mock("../utils/desktopBridge", () => ({
  isDesktopRuntime: () => false,
}));

vi.mock("./podcast/usePodcastDownloadManager", () => ({
  usePodcastDownloadManager: () => ({
    downloadState: {},
    offlineEpisodes: new Set(),
    storageInfo: null,
    startDownload: vi.fn(),
    cancelDownload: vi.fn(),
    removeDownload: vi.fn(),
    clearAllDownloads: vi.fn(),
  }),
}));

vi.mock("../views/player/podcastAudioSource", () => ({
  canUseRealtimeCaptionsForPodcastAudio: () => false,
  resolvePodcastAudioSource: mocks.resolvePodcastAudioSource,
}));

vi.mock("../utils/localProgress", () => ({
  savePositionLocal: mocks.savePositionLocal,
  getLocalPosition: mocks.getLocalPosition,
  getLatestPosition: mocks.getLatestPosition,
}));

vi.mock("../api/podcast", () => ({
  syncPosition: mocks.syncPosition,
  appendEpisodeToPlayQueueForPlay: vi.fn(),
  getEpisodesBatch: vi.fn(),
}));

vi.mock("../utils/analyticsTracker", () => ({
  trackEvent: vi.fn(),
}));

vi.mock("../utils/pageIcon", () => ({
  applyTemporaryPageIcons: vi.fn(),
}));

vi.mock("./podcast/PodcastSessionTracker", () => ({
  PodcastSessionTracker: vi.fn().mockImplementation(({ episodeId }) => {
    const instance = {
      episodeId,
      start: vi.fn(async () => ({
        session_id: episodeId,
        session_token: `token-${episodeId}`,
      })),
      end: vi.fn(async () => undefined),
      ingest: vi.fn(async () => undefined),
      dispose: vi.fn(),
    };
    mocks.trackerInstances.push(instance);
    return instance;
  }),
}));

import { PodcastProvider, usePodcast } from "./PodcastContext";
import * as podcastApi from "../api/podcast";

type Listener = {
  callback: EventListenerOrEventListenerObject;
  once: boolean;
};

class MockAudio {
  currentTime = 0;
  duration = 60;
  ended = false;
  paused = true;
  playbackRate = 1;
  preload = "";
  src = "";

  private listeners = new Map<string, Listener[]>();

  addEventListener(
    type: string,
    callback: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions | boolean,
  ) {
    const once = typeof options === "object" && Boolean(options.once);
    const listeners = this.listeners.get(type) || [];
    listeners.push({ callback, once });
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, callback: EventListenerOrEventListenerObject) {
    const listeners = this.listeners.get(type) || [];
    this.listeners.set(
      type,
      listeners.filter((listener) => listener.callback !== callback),
    );
  }

  dispatch(type: string) {
    const event = { type, target: this } as unknown as Event;
    const listeners = [...(this.listeners.get(type) || [])];
    for (const listener of listeners) {
      if (typeof listener.callback === "function") {
        listener.callback.call(this, event);
      } else {
        listener.callback.handleEvent(event);
      }
      if (listener.once) {
        this.removeEventListener(type, listener.callback);
      }
    }
  }

  play = vi.fn(async () => {
    this.paused = false;
    this.dispatch("play");
    this.dispatch("playing");
  });

  pause = vi.fn(() => {
    this.paused = true;
    this.dispatch("pause");
  });
}

const firstEpisode = {
  id: 1,
  title: "Episode 1",
  audio_url: "https://cdn.example.com/1.mp3",
  duration_seconds: 60,
};
const secondEpisode = {
  id: 2,
  title: "Episode 2",
  audio_url: "https://cdn.example.com/2.mp3",
  duration_seconds: 60,
};
const feed = { id: 7, title: "Feed" };
const queue = [
  { episode: firstEpisode, feed },
  { episode: secondEpisode, feed },
];

let latestPodcast: ReturnType<typeof usePodcast> | null = null;
let audio: MockAudio;

function Harness() {
  const podcast = usePodcast();
  latestPodcast = podcast;
  return (
    <div>
      <span data-testid="current-episode">
        {podcast.currentEpisode?.id ?? "none"}
      </span>
      <span data-testid="finished-episodes">
        {Array.from(podcast.finishedEpisodes).join(",")}
      </span>
    </div>
  );
}

async function flushPromises(iterations = 4) {
  for (let i = 0; i < iterations; i += 1) {
    await Promise.resolve();
  }
}

async function finishMetadataLoad() {
  await act(async () => {
    audio.dispatch("loadedmetadata");
    await vi.advanceTimersByTimeAsync(100);
    await flushPromises();
  });
}

async function startPlaylist() {
  render(
    <PodcastProvider>
      <Harness />
    </PodcastProvider>,
  );

  await act(async () => {
    await latestPodcast?.playEpisode(firstEpisode, feed, 0, queue, {
      mode: "playlist",
      playlistId: "pl_queue",
      playlistName: "Play Queue",
    });
  });
  await finishMetadataLoad();
  expect(screen.getByTestId("current-episode")).toHaveTextContent("1");
}

describe("PodcastProvider playlist completion", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.trackerInstances.length = 0;
    mocks.notifyContentProgressChanged.mockClear();
    mocks.savePositionLocal.mockResolvedValue(undefined);
    mocks.getLocalPosition.mockResolvedValue({
      position: 60,
      playback_rate: 1,
      is_finished: true,
    });
    mocks.getLatestPosition.mockResolvedValue({ position: 0 });
    mocks.syncPosition.mockResolvedValue(undefined);
    mocks.resolvePodcastAudioSource.mockImplementation(
      (episodeId: number, audioUrl: string) =>
        Promise.resolve({ audioUrl, source: `episode-${episodeId}` }),
    );
    vi.mocked(podcastApi.appendEpisodeToPlayQueueForPlay).mockResolvedValue({
      id: "pl_default_queue_test",
      name: "Play Queue",
      is_default: true,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      items: [{ episode_id: firstEpisode.id, added_at: "2026-01-01T00:00:00Z" }],
    } as never);
    vi.mocked(podcastApi.getEpisodesBatch).mockResolvedValue([
      { episode: firstEpisode, feed },
    ] as never);
    audio = new MockAudio();
    vi.stubGlobal("Audio", vi.fn(() => audio));
    latestPodcast = null;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does not re-end a completed playlist episode as unfinished before advancing", async () => {
    await startPlaylist();
    const firstTracker = mocks.trackerInstances[0];
    let resolveFinishedEnd: (() => void) | null = null;
    firstTracker.end.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveFinishedEnd = resolve;
        }),
    );

    await act(async () => {
      audio.currentTime = 60;
      audio.ended = true;
      audio.dispatch("ended");
      await flushPromises();
    });

    expect(firstTracker.end).toHaveBeenCalledWith(true);
    expect(firstTracker.end).not.toHaveBeenCalledWith(false);

    await act(async () => {
      resolveFinishedEnd?.();
      await flushPromises();
    });
    await finishMetadataLoad();

    expect(screen.getByTestId("current-episode")).toHaveTextContent("2");
    expect(firstTracker.end).not.toHaveBeenCalledWith(false);
    expect(screen.getByTestId("finished-episodes")).toHaveTextContent("1");
  });

  it("continues the playlist after near-end fallback when ended is missed", async () => {
    await startPlaylist();

    await act(async () => {
      audio.currentTime = 59.7;
      audio.dispatch("timeupdate");
      await flushPromises();
    });
    await finishMetadataLoad();

    expect(screen.getByTestId("current-episode")).toHaveTextContent("2");
    expect(screen.getByTestId("finished-episodes")).toHaveTextContent("1");
    expect(mocks.notifyContentProgressChanged).toHaveBeenCalledWith({
      sourceType: "podcast",
      contentId: "1",
      status: "finished",
      origin: "web",
    });
  });

  it("pauses current playback before waiting for direct Play Queue persistence", async () => {
    await startPlaylist();
    audio.pause.mockClear();

    let resolvePlayQueue: ((value: unknown) => void) | null = null;
    vi.mocked(podcastApi.appendEpisodeToPlayQueueForPlay).mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePlayQueue = resolve;
      }) as never,
    );
    vi.mocked(podcastApi.getEpisodesBatch).mockResolvedValue([
      { episode: secondEpisode, feed },
    ] as never);

    let playPromise: Promise<void> | undefined;
    await act(async () => {
      playPromise = latestPodcast?.playEpisode(secondEpisode, feed);
      await flushPromises();
    });

    expect(audio.pause).toHaveBeenCalledOnce();

    await act(async () => {
      resolvePlayQueue?.({
        id: "pl_default_queue_test",
        name: "Play Queue",
        is_default: true,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
        items: [
          { episode_id: secondEpisode.id, added_at: "2026-01-01T00:00:00Z" },
        ],
      });
      await playPromise;
      await flushPromises();
    });
  });
});
