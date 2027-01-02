import { act, render, screen } from "@testing-library/react";
import { createCurrentActivityTestProbe } from "@noquitlingo/shared/current-activity";
import { authService } from "@noquitlingo/api";
import { createClientReadQueryClient } from "@noquitlingo/shared";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import { useEffect } from "react";
import type { useOptionalDesktopRuntime } from "./DesktopRuntimeContext";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const activityProbe = createCurrentActivityTestProbe();
vi.mock("@noquitlingo/shared/client-policy", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@noquitlingo/shared/client-policy")
  >()),
  useClientCapabilities: () => ({
    features: {
      captions: {
        state: "available",
        mode: "streaming",
        max_seconds: 60,
      },
    },
  }),
}));
const liveCcPermission = vi.hoisted(() => {
  const permission = {
    allowed: false,
    canUse: () => permission.allowed,
    confirm: async () => permission.allowed,
    request: async () => permission.allowed,
  };
  return permission;
});
vi.mock("../hooks/useAiPermissions", () => ({
  useAiFeaturePermission: () => liveCcPermission,
}));

const mocks = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  queries: null as unknown as ReturnType<typeof createClientReadQueryClient>,
  notifyContentProgressChanged: vi.fn(),
  resolvePodcastAudioSource: vi.fn(),
  savePositionLocal: vi.fn(),
  getLocalPosition: vi.fn(),
  getLatestPosition: vi.fn(),
  syncPosition: vi.fn(),
  isDesktopRuntime: vi.fn(() => false),
  onDesktopPodcastMediaFailure: vi.fn(
    (
      _listener: (failure: {
        mediaUrl: string;
        errorCode: "insecure_audio_source";
      }) => void,
    ) =>
      () =>
        undefined,
  ),
  useOptionalDesktopRuntime: vi.fn<
    () => Pick<
      NonNullable<ReturnType<typeof useOptionalDesktopRuntime>>,
      "desktopRuntimeMode"
    > | null
  >(() => null),
  usePodcastDownloadManager: vi.fn(),
  canUseRealtimeCaptionsForPodcastAudio: vi.fn(() => false),
  getContentPlayerBundle: vi.fn(),
  realtimeCaptionControllerConstructed: vi.fn(),
  realtimeCaptionControllerStart: vi.fn(async () => undefined),
  realtimeCaptionControllerStop: vi.fn(async () => undefined),
  realtimeCaptionControllerDispose: vi.fn(async () => undefined),
  realtimeCaptionControllerPause: vi.fn(),
  realtimeCaptionControllerResume: vi.fn(),
  startSession: vi.fn(),
  trackerInstances: [] as Array<{
    episodeId: number;
    start: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
    ingest: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  }>,
  settings: {
    podcastSpeed: 1,
    podcastProxyPlaybackEnabled: false,
    desktopContentDownloadDir: "",
  },
}));

vi.mock("../lib/webClientCache", () => ({
  getWebClientCache: () => mocks.cache,
  getWebClientReadQueryClient: () => mocks.queries.client,
}));
vi.mock("../api/auth", async (original) => ({
  ...(await original<typeof import("../api/auth")>()),
  authFetch: async (path: string, options: RequestInit) =>
    path === "/api/podcast/transcription-jobs/batch"
      ? Response.json({
          jobs: {},
          transcripts: Object.fromEntries(
            JSON.parse(String(options.body)).episode_ids.map((id: number) => [
              id,
              { revision: "legacy", available: true },
            ]),
          ),
        })
      : Response.json({
          ...(await mocks.getContentPlayerBundle(
            "podcast",
            new URL(path, "https://backend.test").pathname.split("/").at(-1),
            undefined,
            options,
          )),
          metadata: { transcript_revision: "legacy" },
        }),
}));

vi.mock("@noquitlingo/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@noquitlingo/shared")>()),
  notifyContentProgressChanged: mocks.notifyContentProgressChanged,
}));

vi.mock("./GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: mocks.settings,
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
  onDesktopPodcastMediaFailure: mocks.onDesktopPodcastMediaFailure,
  isDesktopRuntime: mocks.isDesktopRuntime,
}));

vi.mock("./DesktopRuntimeContext", () => ({
  useOptionalDesktopRuntime: mocks.useOptionalDesktopRuntime,
}));

vi.mock("./podcast/usePodcastDownloadManager", () => ({
  usePodcastDownloadManager: mocks.usePodcastDownloadManager,
}));

vi.mock("../api/contentPlayer", () => ({
  getContentPlayerBundle: mocks.getContentPlayerBundle,
}));

vi.mock("../views/player/podcastAudioSource", () => ({
  canUseRealtimeCaptionsForPodcastAudio:
    mocks.canUseRealtimeCaptionsForPodcastAudio,
  resolvePodcastAudioSource: mocks.resolvePodcastAudioSource,
}));

vi.mock("./podcast/PodcastRealtimeCaptionController", () => ({
  PodcastRealtimeCaptionController: class {
    constructor(options: unknown) {
      mocks.realtimeCaptionControllerConstructed(options);
    }

    start = mocks.realtimeCaptionControllerStart;
    stop = mocks.realtimeCaptionControllerStop;
    dispose = mocks.realtimeCaptionControllerDispose;
    pause = mocks.realtimeCaptionControllerPause;
    resume = mocks.realtimeCaptionControllerResume;
  },
}));

vi.mock("../utils/localProgress", () => ({
  savePositionLocal: mocks.savePositionLocal,
  getLocalPosition: mocks.getLocalPosition,
  getLatestPosition: mocks.getLatestPosition,
}));

vi.mock("../api/podcast", () => ({
  syncPosition: mocks.syncPosition,
  getEpisodesBatch: vi.fn(),
  getCurrentPodcastListNext: vi.fn(),
}));

vi.mock("../utils/analyticsTracker", () => ({
  trackEvent: vi.fn(),
}));

vi.mock("../utils/pageIcon", () => ({
  applyTemporaryPageIcons: vi.fn(),
}));

vi.mock("./podcast/PodcastSessionTracker", () => ({
  PodcastSessionTracker: vi.fn().mockImplementation(function ({ episodeId }) {
    const instance = {
      episodeId,
      start: vi.fn(
        async () =>
          mocks.startSession() ?? {
            session_id: episodeId,
            session_token: `token-${episodeId}`,
          },
      ),
      end: vi.fn(async () => undefined),
      ingest: vi.fn(async () => undefined),
      dispose: vi.fn(),
    };
    mocks.trackerInstances.push(instance);
    return instance;
  }),
}));

import {
  PodcastProvider,
  usePodcast,
  usePodcastPlaybackProgress,
} from "./PodcastContext";
import * as podcastApi from "../api/podcast";
import { AudiobookPlaybackProvider } from "./AudiobookPlaybackContext";
import { webAudioOwnership } from "../services/WebAudioOwnership";
import { getPodcastPlaybackAudioGraph } from "./podcast/podcastPlaybackAudioGraph";

type Listener = {
  callback: EventListenerOrEventListenerObject;
  once: boolean;
};

class MockAudio {
  currentTime = 0;
  duration = 60;
  ended = false;
  paused = true;
  error: { code: number; message: string } | null = null;
  networkState = 2;
  readyState = 4;
  playbackRate = 1;
  preload = "";
  crossOrigin: string | null = null;
  crossOriginWhenSrcSet: string | null = null;
  private _src = "";

  get src() {
    return this._src;
  }

  get currentSrc() {
    return this._src;
  }

  set src(value: string) {
    this._src = value;
    this.currentTime = 0;
    if (value) {
      this.crossOriginWhenSrcSet = this.crossOrigin;
    }
  }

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

  removeEventListener(
    type: string,
    callback: EventListenerOrEventListenerObject,
  ) {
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

  load = vi.fn();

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
const originalRevokeObjectUrlDescriptor = Object.getOwnPropertyDescriptor(
  URL,
  "revokeObjectURL",
);

let latestPodcast: ReturnType<typeof usePodcast> | null = null;
let audio: MockAudio;
let podcastStateRenderCount = 0;
let podcastProgressRenderCount = 0;

function Harness() {
  const podcast = usePodcast();
  const { currentTime, duration } = usePodcastPlaybackProgress();

  useEffect(() => {
    latestPodcast = podcast;
  }, [podcast]);

  return (
    <div>
      <span data-testid="current-episode">
        {podcast.currentEpisode?.id ?? "none"}
      </span>
      <span data-testid="finished-episodes">
        {Array.from(podcast.finishedEpisodes).join(",")}
      </span>
      <span data-testid="current-time">{currentTime.toFixed(2)}</span>
      <span data-testid="duration">{duration.toFixed(2)}</span>
    </div>
  );
}

function PodcastStateRenderCounter() {
  usePodcast();
  useEffect(() => {
    podcastStateRenderCount += 1;
  });
  return null;
}

function PodcastProgressRenderCounter() {
  usePodcastPlaybackProgress();
  useEffect(() => {
    podcastProgressRenderCount += 1;
  });
  return null;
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
    mocks.queries?.dispose();
    mocks.cache?.dispose();
    mocks.cache = new ClientReadCache(createMemoryCacheStorage());
    mocks.cache.setScope("backend-a/account-a");
    mocks.queries = createClientReadQueryClient(mocks.cache);
    vi.useFakeTimers();
    vi.clearAllMocks();
    activityProbe.clear();
    liveCcPermission.allowed = false;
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
    mocks.isDesktopRuntime.mockReturnValue(false);
    mocks.useOptionalDesktopRuntime.mockReturnValue(null);
    mocks.canUseRealtimeCaptionsForPodcastAudio.mockReturnValue(false);
    mocks.getContentPlayerBundle.mockRejectedValue(
      new Error("Prepared transcript unavailable"),
    );
    mocks.settings.podcastSpeed = 1;
    mocks.settings.podcastProxyPlaybackEnabled = false;
    mocks.settings.desktopContentDownloadDir = "";
    mocks.usePodcastDownloadManager.mockReturnValue({
      downloadState: {},
      offlineEpisodes: new Set(),
      storageInfo: null,
      startDownload: vi.fn(),
      cancelDownload: vi.fn(),
      removeDownload: vi.fn(),
      clearAllDownloads: vi.fn(),
    });
    mocks.resolvePodcastAudioSource.mockImplementation(
      (episodeId: number, audioUrl: string) =>
        Promise.resolve({ audioUrl, source: `episode-${episodeId}` }),
    );
    vi.mocked(podcastApi.getEpisodesBatch).mockResolvedValue([
      { episode: firstEpisode, feed },
    ] as never);
    vi.mocked(podcastApi.getCurrentPodcastListNext).mockResolvedValue(
      null as never,
    );
    vi.stubGlobal(
      "Audio",
      vi.fn(function () {
        audio = new MockAudio();
        return audio;
      }),
    );
    latestPodcast = null;
    podcastStateRenderCount = 0;
    podcastProgressRenderCount = 0;
  });

  afterEach(() => {
    authService.setSessionScope(null);
    activityProbe.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    if (originalRevokeObjectUrlDescriptor) {
      Object.defineProperty(
        URL,
        "revokeObjectURL",
        originalRevokeObjectUrlDescriptor,
      );
    } else {
      Reflect.deleteProperty(URL, "revokeObjectURL");
    }
  });

  it("keeps system controls with the active owner across nested providers and Intensive", async () => {
    const handlers = new Map<
      MediaSessionAction,
      MediaSessionActionHandler | null
    >();
    const previous = Object.getOwnPropertyDescriptor(navigator, "mediaSession");
    Object.defineProperty(navigator, "mediaSession", {
      configurable: true,
      value: {
        metadata: null,
        playbackState: "none",
        setPositionState: vi.fn(),
        setActionHandler: (
          action: MediaSessionAction,
          handler: MediaSessionActionHandler | null,
        ) => handlers.set(action, handler),
      },
    });
    vi.stubGlobal(
      "MediaMetadata",
      class {
        constructor(value: object) {
          Object.assign(this, value);
        }
      },
    );
    const pause = vi
      .spyOn(HTMLMediaElement.prototype, "pause")
      .mockImplementation(() => undefined);
    const load = vi
      .spyOn(HTMLMediaElement.prototype, "load")
      .mockImplementation(() => undefined);
    const view = render(
      <PodcastProvider>
        <AudiobookPlaybackProvider>
          <Harness />
        </AudiobookPlaybackProvider>
      </PodcastProvider>,
    );
    try {
      await act(async () => {
        webAudioOwnership.claim({
          kind: "audiobook-normal",
          ownerId: "audiobook-normal",
          stop: vi.fn(),
        });
      });
      const audiobookPlay = handlers.get("play");
      expect(audiobookPlay).toBeTypeOf("function");
      expect(handlers.get("pause")).toBeTypeOf("function");
      await act(async () => {
        await latestPodcast?.playEpisode(firstEpisode, feed, 0);
      });
      await finishMetadataLoad();
      expect(handlers.get("play")).toBeTypeOf("function");
      expect(handlers.get("play")).not.toBe(audiobookPlay);
      expect(navigator.mediaSession.metadata?.title).toBe(firstEpisode.title);
      let intensive: ReturnType<typeof webAudioOwnership.claim>;
      await act(async () => {
        intensive = webAudioOwnership.claim({
          kind: "intensive",
          ownerId: "intensive",
          stop: vi.fn(),
        });
      });
      expect(handlers.get("play")).toBeNull();
      expect(navigator.mediaSession.metadata).toBeNull();
      await act(async () => intensive!.release({ restoreDisplaced: true }));
      expect(handlers.get("play")).toBeTypeOf("function");
      expect(navigator.mediaSession.playbackState).toBe("paused");
    } finally {
      view.unmount();
      webAudioOwnership.retireActive();
      pause.mockRestore();
      load.mockRestore();
      if (previous) Object.defineProperty(navigator, "mediaSession", previous);
      else Reflect.deleteProperty(navigator, "mediaSession");
    }
  });

  it("plays owned offline audio without a provider URL in the display metadata", async () => {
    mocks.resolvePodcastAudioSource.mockResolvedValueOnce({
      audioUrl: "blob:owned-offline-audio",
      ownedObjectUrl: "blob:owned-offline-audio",
      source: "cache",
    });
    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );
    await act(async () => {
      await latestPodcast?.playEpisode(
        { ...firstEpisode, audio_url: "" },
        feed,
        0,
      );
    });
    expect(mocks.resolvePodcastAudioSource).toHaveBeenCalledWith(
      1,
      "",
      expect.any(Object),
    );
    expect(audio.src).toBe("blob:owned-offline-audio");
    await finishMetadataLoad();
    expect(audio.play).toHaveBeenCalled();
  });

  it.each([false, true])(
    "does not gate playback on session or progress, and freezes the initial seek (desktop: %s)",
    async (desktop) => {
      mocks.isDesktopRuntime.mockReturnValue(desktop);
      const session = Promise.withResolvers<object>();
      const remote = Promise.withResolvers<object>();
      mocks.startSession.mockReturnValueOnce(session.promise);
      mocks.getLatestPosition.mockResolvedValueOnce({
        position: 14,
        isFinished: false,
        refresh: remote.promise,
      });
      render(
        <PodcastProvider>
          <Harness />
        </PodcastProvider>,
      );
      await act(async () => latestPodcast?.playEpisode(firstEpisode, feed));
      await finishMetadataLoad();
      expect(audio.play).toHaveBeenCalledOnce();
      expect(audio.currentTime).toBe(14);
      audio.currentTime = 3;
      await act(async () => {
        remote.resolve({ position: 58, isFinished: true });
        session.resolve({ session_id: 1 });
        await flushPromises();
      });
      expect(audio.play).toHaveBeenCalledOnce();
      expect(audio.currentTime).toBe(3);
    },
  );

  it("starts an indexed desktop file at the local resume result without a publisher URL", async () => {
    mocks.isDesktopRuntime.mockReturnValue(true);
    mocks.resolvePodcastAudioSource.mockResolvedValueOnce({
      audioUrl: "blob:desktop-download",
      source: "desktop-file",
    });
    mocks.getLatestPosition.mockResolvedValueOnce({
      position: 37.5,
      isFinished: false,
    });
    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );

    await act(async () => {
      await latestPodcast?.playEpisode(
        { ...firstEpisode, audio_url: "" },
        null,
      );
    });
    await finishMetadataLoad();

    expect(mocks.getLatestPosition).toHaveBeenCalledWith(firstEpisode.id, {
      desktopLocal: false,
      playback: expect.objectContaining({ id: firstEpisode.id }),
    });
    expect(audio.src).toBe("blob:desktop-download");
    expect(audio.currentTime).toBe(37.5);
    expect(audio.play).toHaveBeenCalledOnce();
  });

  it("discards a late audio resolution after the runtime changes A to B to A", async () => {
    authService.setSessionScope("podcast-a");
    let resolveAudio!: (value: unknown) => void;
    mocks.resolvePodcastAudioSource.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAudio = resolve;
        }),
    );
    const revoke = vi.fn();
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: revoke,
    });
    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );
    let pending: Promise<void> | undefined;
    await act(async () => {
      pending = latestPodcast?.playEpisode(firstEpisode, feed, 0);
      await flushPromises();
    });
    expect(mocks.resolvePodcastAudioSource).toHaveBeenCalledOnce();
    authService.setSessionScope("podcast-b");
    authService.setSessionScope("podcast-a");
    await act(async () => {
      resolveAudio({
        audioUrl: "blob:obsolete-audio",
        ownedObjectUrl: "blob:obsolete-audio",
        source: "cache",
      });
      await pending;
    });
    expect(audio.src).toBe("");
    expect(audio.play).not.toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledWith("blob:obsolete-audio");
    expect(
      mocks.trackerInstances.every(
        (tracker) => tracker.start.mock.calls.length === 0,
      ),
    ).toBe(true);
  });

  it("retires captured audio before switching to direct non-CORS playback", async () => {
    mocks.resolvePodcastAudioSource
      .mockResolvedValueOnce({
        audioUrl: "blob:downloaded-episode",
        source: "cache",
      })
      .mockResolvedValueOnce({
        audioUrl: secondEpisode.audio_url,
        source: "remote",
      });
    await startPlaylist();
    const capturedAudio = audio;
    const source = { connect: vi.fn(), disconnect: vi.fn() };
    const close = vi.fn(async () => undefined);
    class Context {
      destination = {};
      createMediaElementSource = () => source;
      close = close;
    }
    getPodcastPlaybackAudioGraph(
      capturedAudio as unknown as HTMLAudioElement,
      Context as unknown as typeof AudioContext,
    );
    await act(async () => {
      await latestPodcast?.playEpisode(secondEpisode, feed, 0);
    });
    await finishMetadataLoad();
    expect(audio).not.toBe(capturedAudio);
    expect(capturedAudio.src).toBe("");
    expect(source.disconnect).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(audio.crossOriginWhenSrcSet).toBeNull();
    expect(audio.src).toBe(secondEpisode.audio_url);
    expect(audio.paused).toBe(false);
    // Events already queued by the retired element cannot complete the new item.
    await act(async () => {
      capturedAudio.dispatch("ended");
      await flushPromises();
    });
    expect(screen.getByTestId("current-episode")).toHaveTextContent("2");
    expect(latestPodcast?.finishedEpisodes.has(2)).toBe(false);
  });

  it("loads a newly completed transcript when downloaded episode metadata is stale", async () => {
    mocks.canUseRealtimeCaptionsForPodcastAudio.mockReturnValue(true);
    mocks.resolvePodcastAudioSource.mockResolvedValueOnce({
      audioUrl: "noquitlingo-media://local-audio/episode-1.mp3",
      source: "desktop-file",
    });
    mocks.getContentPlayerBundle.mockResolvedValueOnce({
      id: "podcast:1",
      source_type: "podcast",
      title: "Episode 1",
      blocks: [
        {
          type: "audio_segment",
          text: "Freshly transcribed caption",
          start_time: 0,
          end_time: 5,
        },
      ],
    });

    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );

    await act(async () => {
      // A download made before retranscription does not carry the newly updated
      // transcript_status, even though the backend player bundle is ready.
      await latestPodcast?.playEpisode(firstEpisode, feed, 0);
    });
    await finishMetadataLoad();

    await act(async () => {
      await latestPodcast?.startLiveCaptions();
      await flushPromises();
    });

    expect(mocks.getContentPlayerBundle).toHaveBeenCalledWith(
      "podcast",
      "1",
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(mocks.realtimeCaptionControllerConstructed).not.toHaveBeenCalled();
    expect(latestPodcast?.liveCaptions).toMatchObject({
      source: "prepared",
      status: "synced",
      partialText: "Freshly transcribed caption",
    });
  });

  it("enables CORS before assigning a desktop stream used by Web Audio", async () => {
    mocks.resolvePodcastAudioSource.mockResolvedValueOnce({
      audioUrl: "noquitlingo-media://local-audio/episode-1.mp3",
      source: "desktop-file",
    });

    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );

    await act(async () => {
      await latestPodcast?.playEpisode(firstEpisode, feed, 0);
    });

    expect(audio.crossOriginWhenSrcSet).toBe("anonymous");
  });

  it.each([false, true])(
    "falls back from incomplete prepared captions only with a Live CC grant (allowed: %s)",
    async (allowed) => {
      liveCcPermission.allowed = allowed;
      const transcribedEpisode = {
        ...firstEpisode,
        transcript_status: "completed",
      };
      mocks.canUseRealtimeCaptionsForPodcastAudio.mockReturnValue(true);
      mocks.resolvePodcastAudioSource.mockResolvedValueOnce({
        audioUrl: "noquitlingo-media://local-audio/episode-1.mp3",
        source: "desktop-file",
      });
      mocks.getContentPlayerBundle.mockResolvedValueOnce({
        id: "podcast:1",
        source_type: "podcast",
        title: "Episode 1",
        blocks: [
          {
            type: "audio_segment",
            text: "Truncated prepared caption",
            start_time: 0,
            end_time: 5,
          },
        ],
      });

      render(
        <PodcastProvider>
          <Harness />
        </PodcastProvider>,
      );

      await act(async () => {
        await latestPodcast?.playEpisode(transcribedEpisode, feed, 0);
      });
      await finishMetadataLoad();
      audio.currentTime = 30;

      await act(async () => {
        await latestPodcast?.startLiveCaptions();
        await flushPromises();
      });

      expect(mocks.getContentPlayerBundle).toHaveBeenCalledTimes(1);
      expect(mocks.realtimeCaptionControllerConstructed).toHaveBeenCalledTimes(
        allowed ? 1 : 0,
      );
      expect(mocks.realtimeCaptionControllerStart).toHaveBeenCalledTimes(
        allowed ? 1 : 0,
      );
      expect(latestPodcast?.liveCaptions.source).toBe(
        allowed ? "realtime" : null,
      );
    },
  );

  it("keeps Live CC as one action while rewinding and toggling playback", async () => {
    const transcribedEpisode = {
      ...firstEpisode,
      transcript_status: "completed",
    };
    mocks.canUseRealtimeCaptionsForPodcastAudio.mockReturnValue(true);
    mocks.resolvePodcastAudioSource.mockResolvedValueOnce({
      audioUrl: "noquitlingo-media://local-audio/episode-1.mp3",
      source: "desktop-file",
    });
    mocks.getContentPlayerBundle.mockResolvedValueOnce({
      id: "podcast:1",
      source_type: "podcast",
      title: "Episode 1",
      blocks: [
        {
          type: "audio_segment",
          text: "First prepared caption",
          start_time: 0,
          end_time: 5,
        },
        {
          type: "audio_segment",
          text: "Second prepared caption",
          start_time: 8,
          end_time: 12,
        },
      ],
    });

    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );

    await act(async () => {
      await latestPodcast?.playEpisode(transcribedEpisode, feed, 0);
    });
    await finishMetadataLoad();

    expect(activityProbe.getContext().recent).toContainEqual(
      expect.objectContaining({
        type: "podcast.playback_started.v1",
        domain: "podcast",
        payload: expect.objectContaining({ trigger: "native" }),
      }),
    );

    await act(async () => {
      await latestPodcast?.startLiveCaptions();
      await flushPromises();
    });

    expect(mocks.getContentPlayerBundle).toHaveBeenCalledTimes(1);
    expect(mocks.getContentPlayerBundle.mock.calls[0]?.slice(0, 2)).toEqual([
      "podcast",
      "1",
    ]);
    expect(mocks.realtimeCaptionControllerConstructed).not.toHaveBeenCalled();
    expect(latestPodcast?.liveCaptions).toMatchObject({
      source: "prepared",
      status: "synced",
      partialText: "First prepared caption",
      recentSegments: [],
    });

    // Desktop file playback can advance without delivering a reliable
    // `timeupdate` event to the renderer. Prepared captions must still follow
    // the media clock instead of freezing on the first displayed segment.
    await act(async () => {
      audio.currentTime = 9;
      await vi.advanceTimersByTimeAsync(250);
      await flushPromises();
    });

    expect(latestPodcast?.liveCaptions).toMatchObject({
      source: "prepared",
      status: "synced",
      partialText: "Second prepared caption",
      recentSegments: ["First prepared caption"],
    });
    const liveCaptionRecentItems = () =>
      activityProbe
        .getContext()
        .recent.filter((item) =>
          item.type.startsWith("podcast.live_captions_"),
        );
    expect(liveCaptionRecentItems().map((item) => item.type)).toEqual([
      "podcast.live_captions_activated.v1",
    ]);

    act(() => {
      latestPodcast?.seek(1);
    });
    expect(activityProbe.getContext().recent).toContainEqual(
      expect.objectContaining({
        type: "media.playback_rewound.v1",
        domain: "media",
        payload: expect.objectContaining({ fromSec: 9, toSec: 1 }),
      }),
    );
    expect(latestPodcast?.liveCaptions).toMatchObject({
      partialText: "First prepared caption",
      recentSegments: [],
    });

    act(() => {
      latestPodcast?.pause();
    });
    expect(latestPodcast?.liveCaptions.status).toBe("paused");
    expect(activityProbe.getContext().ongoing.companions).toContainEqual(
      expect.objectContaining({
        state: expect.objectContaining({
          type: "podcast_playback",
          liveCaptions: expect.objectContaining({
            enabled: true,
            status: "paused",
          }),
        }),
      }),
    );

    await act(async () => {
      latestPodcast?.togglePlayPause();
    });
    expect(latestPodcast?.liveCaptions.status).toBe("synced");
    expect(liveCaptionRecentItems().map((item) => item.type)).toEqual([
      "podcast.live_captions_activated.v1",
    ]);

    await act(async () => {
      await latestPodcast?.stopLiveCaptions();
    });

    expect(latestPodcast?.liveCaptions).toMatchObject({
      source: null,
      status: "idle",
      partialText: "",
      recentSegments: [],
    });
  });

  it("falls back to realtime ASR when a completed transcript cannot be loaded and Live CC is allowed", async () => {
    liveCcPermission.allowed = true;
    const transcribedEpisode = {
      ...firstEpisode,
      transcript_status: "completed",
    };
    mocks.canUseRealtimeCaptionsForPodcastAudio.mockReturnValue(true);
    mocks.resolvePodcastAudioSource.mockResolvedValueOnce({
      audioUrl: "noquitlingo-media://local-audio/episode-1.mp3",
      source: "desktop-file",
    });

    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );

    await act(async () => {
      await latestPodcast?.playEpisode(transcribedEpisode, feed, 0);
    });
    await finishMetadataLoad();

    await act(async () => {
      await latestPodcast?.startLiveCaptions();
      await flushPromises();
    });

    expect(mocks.getContentPlayerBundle).toHaveBeenCalledTimes(1);
    expect(mocks.realtimeCaptionControllerConstructed).toHaveBeenCalledTimes(1);
    expect(mocks.realtimeCaptionControllerStart).toHaveBeenCalledTimes(1);
    expect(latestPodcast?.liveCaptions.source).toBe("realtime");
  });

  it("aborts a prepared transcript load when Live CC is turned off", async () => {
    const transcribedEpisode = {
      ...firstEpisode,
      transcript_status: "completed",
    };
    let requestSignal: AbortSignal | undefined;
    mocks.canUseRealtimeCaptionsForPodcastAudio.mockReturnValue(true);
    mocks.resolvePodcastAudioSource.mockResolvedValueOnce({
      audioUrl: "noquitlingo-media://local-audio/episode-1.mp3",
      source: "desktop-file",
    });
    mocks.getContentPlayerBundle.mockImplementationOnce(
      (
        _sourceType: string,
        _contentId: string,
        _params: URLSearchParams | undefined,
        options: RequestInit | undefined,
      ) =>
        new Promise((_resolve, reject) => {
          requestSignal = options?.signal || undefined;
          requestSignal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );

    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );

    await act(async () => {
      await latestPodcast?.playEpisode(transcribedEpisode, feed, 0);
    });
    await finishMetadataLoad();

    let startPromise = Promise.resolve();
    await act(async () => {
      startPromise = latestPodcast?.startLiveCaptions() || Promise.resolve();
      await flushPromises();
    });
    expect(latestPodcast?.liveCaptions.status).toBe("connecting");

    await act(async () => {
      await latestPodcast?.stopLiveCaptions();
      await startPromise;
    });

    expect(requestSignal?.aborted).toBe(true);
    expect(mocks.realtimeCaptionControllerConstructed).not.toHaveBeenCalled();
    expect(latestPodcast?.liveCaptions).toMatchObject({
      source: null,
      status: "idle",
    });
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
    expect(screen.getByTestId("current-episode")).toHaveTextContent("2");

    await act(async () => {
      resolveFinishedEnd?.();
      await flushPromises();
    });
    await finishMetadataLoad();

    expect(screen.getByTestId("current-episode")).toHaveTextContent("2");
    expect(firstTracker.end).not.toHaveBeenCalledWith(false);
    expect(screen.getByTestId("finished-episodes")).toHaveTextContent("1");
    expect(mocks.syncPosition).toHaveBeenCalledWith(
      firstEpisode.id,
      expect.objectContaining({ duration: 60, isFinished: true }),
      { completion: true },
    );
  });

  it("advances downloaded episodes from a durable local finish without waiting for server sync", async () => {
    mocks.isDesktopRuntime.mockReturnValue(true);
    mocks.useOptionalDesktopRuntime.mockReturnValue({
      desktopRuntimeMode: "cloud",
    });
    mocks.resolvePodcastAudioSource.mockImplementation((id) =>
      Promise.resolve({
        audioUrl: `blob:download-${id}`,
        source: "desktop-file",
      }),
    );
    await startPlaylist();
    const firstTracker = mocks.trackerInstances[0];
    const local = Promise.withResolvers<object>();
    const server = Promise.withResolvers();
    const activity = Promise.withResolvers();
    mocks.savePositionLocal.mockReturnValueOnce(local.promise);
    mocks.syncPosition.mockReturnValueOnce(server.promise);
    firstTracker.end.mockReturnValueOnce(activity.promise);
    mocks.getLatestPosition.mockResolvedValueOnce({
      position: 12,
      isFinished: false,
    });

    await act(async () => {
      audio.currentTime = 55;
      audio.dispatch("timeupdate");
      await flushPromises();
    });
    expect(screen.getByTestId("current-episode")).toHaveTextContent("1");
    expect(mocks.syncPosition).not.toHaveBeenCalled();

    const completed = {
      episodeId: 1,
      position: 60,
      timestamp: 1234,
      isFinished: true,
    };
    await act(async () => local.resolve(completed));
    await finishMetadataLoad();
    expect(screen.getByTestId("current-episode")).toHaveTextContent("2");
    expect(audio.currentTime).toBe(12);
    expect(mocks.getLatestPosition).toHaveBeenCalledWith(2, {
      desktopLocal: false,
      playback: expect.objectContaining({ id: secondEpisode.id }),
    });
    expect(mocks.syncPosition).toHaveBeenCalledExactlyOnceWith(
      1,
      { ...completed, duration: 60 },
      { completion: true },
    );
    expect(firstTracker.end).toHaveBeenCalledExactlyOnceWith(true);
    expect(mocks.savePositionLocal).toHaveBeenCalledTimes(1);
    await act(async () => {
      activity.resolve(undefined);
      server.resolve({
        success: true,
        is_finished: true,
        conflict_resolved: false,
      });
    });
    expect(screen.getByTestId("current-episode")).toHaveTextContent("2");
  });

  it("does not auto-advance after Stop when the old local finish settles", async () => {
    mocks.isDesktopRuntime.mockReturnValue(true);
    await startPlaylist();
    const local = Promise.withResolvers<object>();
    mocks.savePositionLocal.mockReturnValueOnce(local.promise);
    await act(async () => {
      audio.currentTime = 60;
      audio.ended = true;
      audio.dispatch("ended");
      await flushPromises();
      await latestPodcast?.stop();
    });
    await act(async () =>
      local.resolve({
        episodeId: 1,
        position: 60,
        timestamp: 1234,
        isFinished: true,
      }),
    );
    expect(mocks.resolvePodcastAudioSource).toHaveBeenCalledTimes(1);
    expect(mocks.trackerInstances[0].end).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("discards a remote next item after the listener has switched episodes", async () => {
    const pending =
      Promise.withResolvers<
        Awaited<ReturnType<typeof podcastApi.getCurrentPodcastListNext>>
      >();
    vi.mocked(podcastApi.getCurrentPodcastListNext).mockReturnValueOnce(
      pending.promise,
    );
    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );
    await act(async () =>
      latestPodcast?.playEpisode(firstEpisode, feed, 0, null, {
        mode: "channel",
        feedId: feed.id,
      }),
    );
    await finishMetadataLoad();
    await act(async () => {
      audio.ended = true;
      audio.currentTime = 60;
      audio.dispatch("ended");
      await flushPromises();
    });
    expect(podcastApi.getCurrentPodcastListNext).toHaveBeenCalledWith(
      firstEpisode.id,
    );
    await act(async () =>
      latestPodcast?.playEpisode({ ...firstEpisode, id: 3 }, feed, 0),
    );
    await finishMetadataLoad();
    await act(async () => pending.resolve({ episode: secondEpisode, feed }));
    expect(screen.getByTestId("current-episode")).toHaveTextContent("3");
    expect(mocks.resolvePodcastAudioSource).toHaveBeenCalledTimes(2);
  });

  it("resumes the next queued episode from saved progress after auto-advancing", async () => {
    await startPlaylist();
    mocks.getLatestPosition.mockResolvedValueOnce({
      position: 37.5,
      isFinished: false,
    });

    await act(async () => {
      audio.currentTime = 60;
      audio.ended = true;
      audio.dispatch("ended");
      await flushPromises();
    });
    await finishMetadataLoad();

    expect(mocks.getLatestPosition).toHaveBeenCalledWith(secondEpisode.id, {
      desktopLocal: false,
      playback: secondEpisode,
    });
    expect(audio.currentTime).toBe(37.5);
  });

  it("uses desktop-local progress and does not fall back to remote next in Local-Only mode", async () => {
    mocks.isDesktopRuntime.mockReturnValue(true);
    mocks.settings.podcastProxyPlaybackEnabled = true;
    mocks.useOptionalDesktopRuntime.mockReturnValue({
      desktopRuntimeMode: "local-only",
    });
    const sidecar = Promise.withResolvers<object>();
    mocks.savePositionLocal.mockReturnValueOnce(sidecar.promise);

    await startPlaylist();
    expect(mocks.usePodcastDownloadManager).toHaveBeenCalledWith(
      expect.objectContaining({
        useBackendAudioProxy: true,
        localOnly: true,
        allowBackendMetadataLookup: false,
      }),
    );
    expect(mocks.resolvePodcastAudioSource).toHaveBeenCalledWith(
      firstEpisode.id,
      firstEpisode.audio_url,
      expect.objectContaining({
        proxyPlaybackEnabled: true,
        localOnly: true,
      }),
    );
    // The scoped activity owner now records Local-Only listening too;
    // resume delivery and remote-next lookup remain explicitly disabled.
    expect(mocks.trackerInstances).toHaveLength(1);
    expect(mocks.trackerInstances[0].start).toHaveBeenCalledOnce();
    mocks.resolvePodcastAudioSource.mockResolvedValueOnce({
      audioUrl: "blob:local-only-download",
      source: "desktop-file",
    });

    await act(async () => {
      audio.currentTime = 60;
      audio.ended = true;
      audio.dispatch("ended");
      await flushPromises();
    });
    expect(screen.getByTestId("current-episode")).toHaveTextContent("1");
    await act(async () =>
      sidecar.resolve({ episodeId: 1, position: 60, isFinished: true }),
    );
    await finishMetadataLoad();

    expect(mocks.getLatestPosition).toHaveBeenCalledWith(secondEpisode.id, {
      desktopLocal: true,
    });
    expect(mocks.syncPosition).not.toHaveBeenCalled();

    await act(async () => {
      audio.currentTime = 60;
      audio.ended = true;
      audio.dispatch("ended");
      await flushPromises();
    });

    expect(podcastApi.getCurrentPodcastListNext).not.toHaveBeenCalled();
    expect(mocks.savePositionLocal).toHaveBeenCalledWith(
      secondEpisode.id,
      60,
      1,
      true,
      { desktopLocal: true, durationSeconds: 60 },
    );
  });

  it("continues the playlist at the five-second completion boundary when ended is missed", async () => {
    await startPlaylist();

    await act(async () => {
      audio.currentTime = 55;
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

  it("does not complete before the five-second boundary", async () => {
    await startPlaylist();

    await act(async () => {
      audio.currentTime = 54.99;
      audio.dispatch("timeupdate");
      await flushPromises();
    });

    expect(screen.getByTestId("current-episode")).toHaveTextContent("1");
    expect(screen.getByTestId("finished-episodes")).toBeEmptyDOMElement();
    expect(mocks.trackerInstances[0]?.end).not.toHaveBeenCalledWith(true);
  });

  it("does not complete paused playback at the five-second boundary", async () => {
    await startPlaylist();

    await act(async () => {
      audio.pause();
      audio.currentTime = 55;
      audio.dispatch("timeupdate");
      await flushPromises();
    });

    expect(screen.getByTestId("current-episode")).toHaveTextContent("1");
    expect(screen.getByTestId("finished-episodes")).toBeEmptyDOMElement();
    expect(mocks.trackerInstances[0]?.end).not.toHaveBeenCalledWith(true);
  });

  it("pauses current playback before resolving direct playback audio", async () => {
    await startPlaylist();
    const previousAudio = audio;
    previousAudio.pause.mockClear();

    let resolveAudioSource: ((value: unknown) => void) | null = null;
    mocks.resolvePodcastAudioSource.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveAudioSource = resolve;
      }),
    );

    let playPromise: Promise<void> | undefined;
    await act(async () => {
      playPromise = latestPodcast?.playEpisode(secondEpisode, feed);
      await flushPromises();
    });

    expect(previousAudio.pause).toHaveBeenCalledOnce();

    await act(async () => {
      resolveAudioSource?.({
        audioUrl: secondEpisode.audio_url,
        source: `episode-${secondEpisode.id}`,
      });
      await playPromise;
      await flushPromises();
    });
  });

  it("does not auto-play a pending normal episode after playback is handed off", async () => {
    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );

    await act(async () => {
      await latestPodcast?.playEpisode(firstEpisode, feed, 0);
      latestPodcast?.pause();
      await flushPromises();
    });

    await finishMetadataLoad();

    expect(audio.play).not.toHaveBeenCalled();
    expect(latestPodcast?.isPlaying).toBe(false);
  });

  it("pauses active normal playback when another player takes ownership", async () => {
    await startPlaylist();

    await act(async () => {
      latestPodcast?.pause();
      await flushPromises();
    });

    expect(audio.paused).toBe(true);
    expect(latestPodcast?.isPlaying).toBe(false);
  });

  it("replays a completed source episode from the beginning instead of auto-advancing", async () => {
    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );
    mocks.getLatestPosition.mockResolvedValueOnce({
      position: 60,
      isFinished: true,
    });

    await act(async () => {
      await latestPodcast?.playEpisode(firstEpisode, feed, null, queue, {
        mode: "channel",
        feedId: feed.id,
        feedTitle: feed.title,
      });
    });
    await finishMetadataLoad();

    expect(audio.currentTime).toBe(0);

    await act(async () => {
      audio.dispatch("timeupdate");
      await flushPromises();
    });

    expect(screen.getByTestId("current-episode")).toHaveTextContent("1");
  });

  it("resumes a completed episode from its persisted mid-replay position", async () => {
    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );
    mocks.getLatestPosition.mockResolvedValueOnce({
      position: 24,
      isFinished: true,
    });

    await act(async () => {
      await latestPodcast?.playEpisode(firstEpisode, feed, null);
    });
    await finishMetadataLoad();

    expect(audio.currentTime).toBe(24);
    expect(screen.getByTestId("current-time")).toHaveTextContent("24.00");
  });

  it.each([
    { savedDuration: 20, savedPosition: 24, expectedStart: 24 },
    { savedDuration: 120, savedPosition: 60, expectedStart: 0 },
  ])(
    "starts a completed Desktop download at $expectedStart when saved at $savedPosition/$savedDuration",
    async ({ savedDuration, savedPosition, expectedStart }) => {
      mocks.isDesktopRuntime.mockReturnValue(true);
      mocks.resolvePodcastAudioSource.mockResolvedValueOnce({
        audioUrl: "blob:desktop-download",
        source: "desktop-file",
      });
      mocks.getLatestPosition.mockResolvedValueOnce({
        position: savedPosition,
        isFinished: true,
      });
      render(
        <PodcastProvider>
          <Harness />
        </PodcastProvider>,
      );

      await act(async () => {
        await latestPodcast?.playEpisode(
          { ...firstEpisode, duration_seconds: savedDuration },
          feed,
          null,
        );
      });
      await finishMetadataLoad();

      expect(audio.currentTime).toBe(expectedStart);
      expect(audio.play).toHaveBeenCalledOnce();
    },
  );

  it("restarts a completed episode saved at the end when list duration is missing", async () => {
    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );
    mocks.getLatestPosition.mockResolvedValueOnce({
      position: 60,
      isFinished: true,
    });

    await act(async () => {
      await latestPodcast?.playEpisode(
        { ...firstEpisode, duration_seconds: undefined },
        feed,
        null,
      );
    });
    await finishMetadataLoad();

    expect(audio.currentTime).toBe(0);
  });

  it("honors an explicit restart instead of resolving saved progress", async () => {
    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );

    await act(async () => {
      await latestPodcast?.playEpisode(
        { ...firstEpisode, is_finished: true },
        feed,
        0,
      );
    });
    await finishMetadataLoad();

    expect(mocks.getLatestPosition).not.toHaveBeenCalled();
    expect(audio.currentTime).toBe(0);
  });

  it("throttles currentTime state updates from repeated playback timeupdates", async () => {
    await startPlaylist();

    await act(async () => {
      audio.currentTime = 10;
      audio.dispatch("timeupdate");
      await flushPromises();
    });

    expect(screen.getByTestId("current-time")).toHaveTextContent("10.00");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
      audio.currentTime = 10.1;
      audio.dispatch("timeupdate");
      await flushPromises();
    });

    expect(screen.getByTestId("current-time")).toHaveTextContent("10.00");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(149);
      audio.currentTime = 10.24;
      audio.dispatch("timeupdate");
      await flushPromises();
    });

    expect(screen.getByTestId("current-time")).toHaveTextContent("10.00");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      audio.currentTime = 10.25;
      audio.dispatch("timeupdate");
      await flushPromises();
    });

    expect(screen.getByTestId("current-time")).toHaveTextContent("10.25");
  });

  it("flushes currentTime immediately when pausing after a throttled timeupdate", async () => {
    await startPlaylist();

    await act(async () => {
      audio.currentTime = 10;
      audio.dispatch("timeupdate");
      await flushPromises();
    });
    expect(screen.getByTestId("current-time")).toHaveTextContent("10.00");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
      audio.currentTime = 10.1;
      audio.dispatch("timeupdate");
      await flushPromises();
    });
    expect(screen.getByTestId("current-time")).toHaveTextContent("10.00");

    await act(async () => {
      audio.pause();
      await flushPromises();
    });

    expect(screen.getByTestId("current-time")).toHaveTextContent("10.10");
  });

  it("flushes currentTime immediately when playback starts", async () => {
    await startPlaylist();

    await act(async () => {
      audio.paused = true;
      audio.currentTime = 22.2;
      await audio.play();
      await flushPromises();
    });

    expect(screen.getByTestId("current-time")).toHaveTextContent("22.20");
  });

  it("flushes final currentTime immediately on near-end completion", async () => {
    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );

    await act(async () => {
      await latestPodcast?.playEpisode(firstEpisode, feed, 0);
    });
    await finishMetadataLoad();

    await act(async () => {
      audio.currentTime = 55;
      audio.dispatch("timeupdate");
      await flushPromises();
    });

    expect(screen.getByTestId("current-time")).toHaveTextContent("60.00");
  });

  it("updates currentTime immediately when loaded metadata applies a resume position", async () => {
    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );

    await act(async () => {
      await latestPodcast?.playEpisode(firstEpisode, feed, 12.5);
    });
    await finishMetadataLoad();

    expect(audio.currentTime).toBe(12.5);
    expect(screen.getByTestId("current-time")).toHaveTextContent("12.50");
    expect(screen.getByTestId("duration")).toHaveTextContent("60.00");
  });

  it("updates currentTime immediately for seek and skip actions", async () => {
    await startPlaylist();

    act(() => {
      latestPodcast?.seek(20);
    });

    expect(screen.getByTestId("current-time")).toHaveTextContent("20.00");

    act(() => {
      latestPodcast?.skip(15);
    });

    expect(audio.currentTime).toBe(35);
    expect(screen.getByTestId("current-time")).toHaveTextContent("35.00");
  });

  it("does not re-render regular podcast consumers for playback progress ticks", async () => {
    render(
      <PodcastProvider>
        <Harness />
        <PodcastStateRenderCounter />
        <PodcastProgressRenderCounter />
      </PodcastProvider>,
    );

    await act(async () => {
      await latestPodcast?.playEpisode(firstEpisode, feed, 0);
    });
    await finishMetadataLoad();
    const stateRendersBeforeTick = podcastStateRenderCount;
    const progressRendersBeforeTick = podcastProgressRenderCount;

    await act(async () => {
      audio.currentTime = 10;
      audio.dispatch("timeupdate");
      await flushPromises();
    });

    expect(podcastStateRenderCount).toBe(stateRendersBeforeTick);
    expect(podcastProgressRenderCount).toBeGreaterThan(
      progressRendersBeforeTick,
    );
  });

  it("revokes owned audio object URLs when replacing and stopping playback", async () => {
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: revokeObjectUrl,
    });
    mocks.resolvePodcastAudioSource
      .mockResolvedValueOnce({
        audioUrl: "blob:episode-one",
        ownedObjectUrl: "blob:episode-one",
        source: "cache",
      })
      .mockResolvedValueOnce({
        audioUrl: "blob:episode-two",
        ownedObjectUrl: "blob:episode-two",
        source: "cache",
      });
    render(
      <PodcastProvider>
        <Harness />
      </PodcastProvider>,
    );

    await act(async () => {
      await latestPodcast?.playEpisode(firstEpisode, feed, 0);
    });
    await finishMetadataLoad();
    await act(async () => {
      await latestPodcast?.playEpisode(secondEpisode, feed, 0);
    });

    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:episode-one");

    await act(async () => {
      await latestPodcast?.stop();
    });

    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:episode-two");
    expect(revokeObjectUrl).toHaveBeenCalledTimes(2);
  });

  it("preserves a desktop policy failure through native errors and rejects stale media events", async () => {
    const mediaUrl = "noquitlingo-podcast://audio/current";
    mocks.resolvePodcastAudioSource.mockResolvedValueOnce({
      audioUrl: mediaUrl,
      source: "desktop-remote",
      release: vi.fn(),
    });
    await startPlaylist();
    const onFailure = mocks.onDesktopPodcastMediaFailure.mock.calls.at(-1)![0];
    act(() =>
      onFailure({
        mediaUrl: "noquitlingo-podcast://audio/retired",
        errorCode: "insecure_audio_source",
      }),
    );
    expect(latestPodcast?.playbackPhase).toBe("playing");
    await act(async () => {
      onFailure({ mediaUrl, errorCode: "insecure_audio_source" });
      audio.error = { code: 2, message: "network failure" };
      audio.dispatch("error");
      audio.dispatch("pause");
      latestPodcast?.togglePlayPause();
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(latestPodcast?.playbackFailureCode).toBe("insecure_audio_source");
    expect(latestPodcast?.playbackPhase).toBe("failed");
    expect(mocks.resolvePodcastAudioSource).toHaveBeenCalledTimes(1);
  });

  it("automatically reloads once after a network media error", async () => {
    await startPlaylist();
    const failedAudio = audio;
    expect(mocks.resolvePodcastAudioSource).toHaveBeenCalledTimes(1);
    expect(mocks.trackerInstances).toHaveLength(1);

    await act(async () => {
      audio.currentTime = 37;
      audio.dispatch("timeupdate");
      audio.paused = true;
      audio.error = { code: 2, message: "network connection closed" };
      audio.dispatch("error");
      await flushPromises(10);
    });

    expect(mocks.resolvePodcastAudioSource).toHaveBeenCalledTimes(2);
    expect(mocks.resolvePodcastAudioSource).toHaveBeenLastCalledWith(
      firstEpisode.id,
      firstEpisode.audio_url,
      {
        proxyPlaybackEnabled: false,
        savedProjection: { isCurrent: expect.any(Function) },
      },
    );
    expect(audio).not.toBe(failedAudio);
    expect(audio.src).toBe(firstEpisode.audio_url);
    expect(audio.load).toHaveBeenCalledOnce();
    expect(latestPodcast?.playbackPhase).toBe("recovering");

    await finishMetadataLoad();
    expect(audio.currentTime).toBe(37);
    expect(latestPodcast?.playbackPhase).toBe("playing");
    expect(mocks.trackerInstances).toHaveLength(1);
  });

  it("does not let a duplicate old-source error cancel the replacement load", async () => {
    await startPlaylist();
    const failedAudio = audio;
    let resolveRecoverySource: (source: {
      audioUrl: string;
      source: string;
    }) => void = () => undefined;
    mocks.resolvePodcastAudioSource.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRecoverySource = resolve;
        }),
    );

    await act(async () => {
      failedAudio.currentTime = 17;
      failedAudio.paused = true;
      failedAudio.error = { code: 2, message: "first old-source error" };
      failedAudio.dispatch("error");
      await flushPromises(10);
    });
    expect(audio).not.toBe(failedAudio);
    expect(audio.load).not.toHaveBeenCalled();
    expect(mocks.resolvePodcastAudioSource).toHaveBeenCalledTimes(2);

    await act(async () => {
      failedAudio.dispatch("waiting");
      failedAudio.error = { code: 2, message: "duplicate old-source error" };
      failedAudio.dispatch("error");
      await flushPromises();
      resolveRecoverySource({
        audioUrl: firstEpisode.audio_url,
        source: "replacement",
      });
      await flushPromises(10);
    });

    expect(latestPodcast?.playbackPhase).toBe("recovering");
    expect(latestPodcast?.playbackErrorEpisodeId).toBeNull();
    expect(mocks.resolvePodcastAudioSource).toHaveBeenCalledTimes(2);
    expect(audio.load).toHaveBeenCalledOnce();

    await finishMetadataLoad();
    expect(audio.currentTime).toBe(17);
    expect(latestPodcast?.playbackPhase).toBe("playing");
  });

  it("stops after the automatic recovery budget is exhausted", async () => {
    await startPlaylist();

    await act(async () => {
      audio.currentTime = 22;
      audio.paused = true;
      audio.error = { code: 2, message: "first network error" };
      audio.dispatch("error");
      await flushPromises(10);
    });
    expect(mocks.resolvePodcastAudioSource).toHaveBeenCalledTimes(2);
    await finishMetadataLoad();

    await act(async () => {
      audio.currentTime = 24;
      audio.paused = true;
      audio.error = { code: 2, message: "second network error" };
      audio.dispatch("error");
      await flushPromises(10);
    });

    expect(mocks.resolvePodcastAudioSource).toHaveBeenCalledTimes(2);
    expect(latestPodcast?.playbackPhase).toBe("failed");
    expect(latestPodcast?.playbackErrorEpisodeId).toBe(firstEpisode.id);
  });

  it("recovers a silent stall before the next learning heartbeat", async () => {
    await startPlaylist();
    const tracker = mocks.trackerInstances[0];
    tracker?.ingest.mockClear();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
      await flushPromises(10);
    });

    expect(mocks.resolvePodcastAudioSource).toHaveBeenCalledTimes(2);
    expect(latestPodcast?.playbackPhase).toBe("recovering");
    expect(latestPodcast?.isPlaying).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
      await flushPromises();
    });

    expect(tracker?.ingest).not.toHaveBeenCalledWith("heartbeat");
  });

  it("keeps 5-second resume sync separate from the 15-second heartbeat", async () => {
    await startPlaylist();
    const tracker = mocks.trackerInstances[0];
    tracker?.ingest.mockClear();
    mocks.syncPosition.mockClear();

    for (let step = 1; step <= 2; step += 1) {
      await act(async () => {
        audio.currentTime = step * 2.5;
        audio.dispatch("timeupdate");
        await vi.advanceTimersByTimeAsync(2_500);
        await flushPromises();
      });
    }

    expect(mocks.syncPosition).toHaveBeenCalledWith(
      expect.any(Number),
      expect.objectContaining({ isFinished: false }),
      { periodic: true },
    );
    expect(tracker?.ingest).not.toHaveBeenCalledWith("heartbeat");

    for (let step = 3; step <= 6; step += 1) {
      await act(async () => {
        audio.currentTime = step * 2.5;
        audio.dispatch("timeupdate");
        await vi.advanceTimersByTimeAsync(2_500);
        await flushPromises();
      });
    }

    expect(tracker?.ingest).toHaveBeenCalledWith("heartbeat");
  });

  it("does not heartbeat while an error retry is waiting without progress", async () => {
    await startPlaylist();

    await act(async () => {
      audio.paused = true;
      audio.error = { code: 2, message: "network connection closed" };
      audio.dispatch("error");
      await flushPromises(10);
    });

    audio.play.mockImplementationOnce(async () => {
      audio.paused = false;
      audio.dispatch("play");
      audio.dispatch("waiting");
    });

    await finishMetadataLoad();

    const retryTracker = mocks.trackerInstances.at(-1);
    expect(retryTracker).toBeDefined();
    retryTracker?.ingest.mockClear();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
      await flushPromises();
    });

    expect(audio.currentTime).toBe(0);
    expect(latestPodcast?.isPlaying).toBe(false);
    expect(latestPodcast?.isLoading).toBe(true);
    expect(retryTracker?.ingest).not.toHaveBeenCalledWith("heartbeat");
  });
});
