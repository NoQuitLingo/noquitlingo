import React from "react";
import { ActivityIndicator, AppState, StyleSheet } from "react-native";
import { Accelerometer } from "expo-sensors";
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import {
  act,
  cleanupAsync,
  fireEvent,
  fireEventAsync,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import {
  aiConsentApi,
  highlightStateApi,
  podcastApi,
  type PodcastEpisode,
} from "@noquitlingo/api";
import { useSettingsStore } from "@noquitlingo/store";

import PodcastPlayerScreen from "../../../app/podcast/player";
import { audioService } from "../../services/AudioService";
import { mobileStorage } from "../../lib/mmkvStorage";
import {
  initializeMobileI18n,
  resetMobileI18nForTests,
} from "../../i18n/mobileI18n";
import { defaultMobileTheme } from "../../theme/mobileTheme";
import { downloadService } from "../../services/DownloadService";
import {
  bindActiveWordbookSnapshot,
  detachActiveWordbookSnapshot,
} from "../../lib/activeWordbookSnapshot";
import {
  confirmNativeDialog,
  showNativeAlert,
} from "../../components/ui/nativeDialog";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { mapBackendRouteToMobile } from "../../utils/mobileRouteMapper";
import { refreshMobileQueryConnectivity } from "../../lib/queryLifecycle";
import {
  renderWithProviders as render,
  setupUser,
} from "../../test/renderWithProviders";
import { MobileLiveCaptionController } from "./mobileLiveCaptionController";
import { saveRecentPodcastClip } from "./podcastClipUploadQueue";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import {
  highlightsLocalResource,
  podcastEpisodeLocalResource,
  synchronizePodcastFeed,
} from "@noquitlingo/shared/local-data";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../test/localDataFixture";
let mockCache: ClientReadCache;
let fixture: MobileLocalFixture;
jest.mock("@shopify/react-native-skia", () => ({
  ImageFormat: { PNG: 0 },
  makeImageFromView: jest.fn().mockResolvedValue(null),
}));
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));

// RN exports are lazy. Load the real touchable/Animated dependency graph during
// module setup, not inside the first interaction test's behavioral deadline.
void jest.requireActual<typeof import("react-native")>("react-native")
  .TouchableOpacity;

type CaptionOptions = ConstructorParameters<
  typeof MobileLiveCaptionController
>[0];
const mockCaptionStart = jest.fn(async (options: CaptionOptions) => {
  options.onStatus("connecting");
  options.onStatus("listening");
});
const mockOpenIntensiveListening = jest.fn();
const mockFavoriteIds: number[] = [];
const mockAddFavorite = jest.fn();
const mockRemoveFavorite = jest.fn();

const mockRouter = {
  back: jest.fn(),
  canGoBack: jest.fn(() => true),
  replace: jest.fn(),
};
let mockParams: Record<string, string>;
const mockParamsContext = React.createContext<Record<string, string>>({});
let mockScopeKey: string;
let mockRuntime = 0;
const mockPodcastState = {
  currentEpisode: null as PodcastEpisode | null,
  playbackRate: 1,
  isPlaying: true,
  isBuffering: false,
};
const mockPlaybackListeners = new Set<
  (state: typeof mockPodcastState, previous: typeof mockPodcastState) => void
>();
function publishPlaybackState(update: Partial<typeof mockPodcastState>) {
  const previous = { ...mockPodcastState };
  Object.assign(mockPodcastState, update);
  mockPlaybackListeners.forEach((listener) =>
    listener(mockPodcastState, previous),
  );
}
const mockDownloadState = { downloads: {}, activeDownloads: {} };

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => require("react").useContext(mockParamsContext),
  useRouter: () => mockRouter,
  useNavigation: () => ({ isFocused: () => true }),
  useIsFocused: () => true,
  useFocusEffect: (effect: () => void | (() => void)) => {
    const { useEffect } = require("react");
    useEffect(effect, [effect]);
  },
}));
const mockCapabilities = jest.fn();
const streaming = {
  state: "available",
  mode: "streaming",
  max_seconds: 60,
};
jest.mock("@noquitlingo/shared/client-policy", () => ({
  ...jest.requireActual("@noquitlingo/shared/client-policy"),
  useClientCapabilities: () => mockCapabilities(),
  getClientCapabilitiesSnapshot: () => mockCapabilities(),
}));
jest.mock("@noquitlingo/api", () => ({
  ...jest.requireActual("@noquitlingo/api"),
  authService: {
    captureRuntimeGuard: () => {
      const runtime = mockRuntime;
      return () => runtime === mockRuntime;
    },
    subscribeRuntimeRetirement: () => () => undefined,
    getSessionScope: () => mockScopeKey,
    subscribeAccessToken: () => () => undefined,
  },
  aiConsentApi: { read: jest.fn() },
  podcastApi: {
    getEpisode: jest.fn(),
    transcribeRecent: jest.fn(),
  },
  buildPodcastEpisodeArtworkPath: (id: number, variant: string) =>
    `/api/podcast/episode/${id}/artwork?variant=${variant}`,
}));
jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);
jest.mock("expo-sensors", () => ({
  Accelerometer: {
    isAvailableAsync: jest.fn().mockResolvedValue(false),
    setUpdateInterval: jest.fn(),
    addListener: jest.fn(),
  },
}));
jest.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (uri?: string | null) =>
    uri?.startsWith("/") ? `https://api.test${uri}` : uri || undefined,
}));
jest.mock("@noquitlingo/shared", () => ({
  ...jest.requireActual("@noquitlingo/shared"),
  useFavoriteEpisodeIds: () => ({ ids: mockFavoriteIds }),
  usePodcastMutations: () => ({
    addFavorite: mockAddFavorite,
    removeFavorite: mockRemoveFavorite,
  }),
  formatPodcastSkipSeconds: (seconds: number) => String(seconds),
  getPodcastSkipStepsForPlaybackRate: () => ({
    backwardSeconds: 10,
    forwardSeconds: 30,
  }),
}));
jest.mock("@noquitlingo/store", () => ({
  usePodcastStore: Object.assign(
    (selector: (state: typeof mockPodcastState) => unknown) =>
      require("react").useSyncExternalStore(
        (notify: () => void) => {
          mockPlaybackListeners.add(notify);
          return () => mockPlaybackListeners.delete(notify);
        },
        () => selector(mockPodcastState),
      ),
    {
      getState: () => mockPodcastState,
      subscribe: (
        listener: (
          state: typeof mockPodcastState,
          previous: typeof mockPodcastState,
        ) => void,
      ) => {
        mockPlaybackListeners.add(listener);
        return () => {
          mockPlaybackListeners.delete(listener);
        };
      },
    },
  ),
  selectCurrentEpisode: (state: typeof mockPodcastState) =>
    state.currentEpisode,
  useDownloadStore: Object.assign(
    (selector: (state: typeof mockDownloadState) => unknown) =>
      selector(mockDownloadState),
    { getState: () => mockDownloadState },
  ),
  useSettingsStore: jest
    .requireActual("zustand")
    .create((set: (state: object) => void) => ({
      podcastLiveCaptionLookaheadSeconds: 4,
      podcastClipShakeEnabled: true,
      podcastClipShakeStrength: 3,
      enabledDictionarySourceIds: [],
      setActiveWordbookWords: jest.fn(),
      setActiveWordbookPhrases: jest.fn(),
      setPodcastLiveCaptionLookaheadSeconds: jest.fn((seconds: number) =>
        set({ podcastLiveCaptionLookaheadSeconds: seconds }),
      ),
    })),
}));
jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  const { View } = require("react-native");
  return {
    Square: (props: { testID?: string }) => <View {...props} />,
    ...Object.fromEntries(
      [
        "Headphones",
        "Info",
        "ChevronDown",
        "SkipBack",
        "SkipForward",
        "Gauge",
        "Heart",
        "ListMusic",
        "Download",
        "CircleCheck",
        "ListPlus",
        "Minus",
        "Plus",
        "Play",
        "Pause",
        "BookOpen",
        "AudioLines",
        "Check",
        "Mic",
        "Scissors",
        "Send",
        "X",
      ].map((name) => [name, Icon]),
    ),
  };
});
jest.mock("../../services/AudioService", () => ({
  audioService: {
    playEpisode: jest.fn(),
    pause: jest.fn(),
    resume: jest.fn(),
    seek: jest.fn(),
    isLiveCaptionSamplingAvailable: jest.fn(() => false),
    setRate: jest.fn(),
    startLiveCaptionSampleStream: jest.fn(),
    snapshotRecentAudio: jest.fn(),
  },
}));
jest.mock("../../services/DownloadService", () => ({
  downloadService: {
    deleteDownload: jest.fn(),
    downloadEpisode: jest.fn(),
  },
}));
jest.mock("../../utils/podcastPlaylists", () => ({}));
jest.mock("../../utils/mobileActionFailure", () => ({
  getMobileActionFailureFeedback: () => ({
    title: "Live captions stopped",
    message: "Live captions stopped unexpectedly. Try again.",
  }),
}));
jest.mock("../../components/ui/nativeDialog", () => ({
  ...jest.requireActual("../../components/ui/nativeDialog"),
  showNativeAlert: jest.fn(),
  confirmNativeDialog: jest.fn(),
}));
jest.mock("../../components/ui/nativeNotice", () => ({
  ...jest.requireActual("../../components/ui/nativeNotice"),
  showNativeNotice: jest.fn(),
}));
jest.mock("../contextualLookup/useLookupDictation", () => ({
  useLookupDictation: () => ({
    available: true,
    canStart: true,
    phase: "idle",
  }),
}));
jest.mock("./podcastClipUploadQueue", () => ({
  ...jest.requireActual("./podcastClipUploadQueue"),
  saveRecentPodcastClip: jest.fn(),
}));
jest.mock("./useRecentClipReplay", () => ({
  useRecentClipReplay: (clip: unknown) => ({
    ready: Boolean(clip),
    playing: false,
    failed: false,
    pause: jest.fn(),
    toggle: jest.fn(),
  }),
}));
jest.mock("../../lib/queryLifecycle", () => ({
  refreshMobileQueryConnectivity: jest.fn(),
}));
jest.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => mockScopeKey,
}));
jest.mock("../../currentActivity/useFocusedActivitySource", () => ({
  useFocusedActivitySource: jest.fn(),
}));
jest.mock("../../currentActivity/mobilePodcastActivityMetadata", () => ({
  usePublishMobilePodcastActivityMetadata: jest.fn(),
}));
jest.mock("./usePodcastIntensiveListeningAction", () => ({
  usePodcastIntensiveListeningAction: () => ({
    canTranscribe: true,
    openIntensiveListening: mockOpenIntensiveListening,
  }),
}));
jest.mock("./mobileLiveCaptionController", () => ({
  getMobileLiveCaptionAvailability: ({
    hasAudioSource,
    isAudioSamplingAvailable,
  }: {
    hasAudioSource: boolean;
    isAudioSamplingAvailable: boolean;
  }) => ({ canStartLiveCaptions: hasAudioSource && isAudioSamplingAvailable }),
  MobileLiveCaptionController: jest
    .fn()
    .mockImplementation((options: CaptionOptions) => ({
      start: jest.fn(() => mockCaptionStart(options)),
      stop: jest.fn().mockResolvedValue(undefined),
      dispose: jest.fn().mockResolvedValue(undefined),
      setPlaybackRate: jest.fn(),
      pause: jest.fn(() => options.onStatus("paused")),
      resume: jest.fn(() => options.onStatus("listening")),
    })),
}));
jest.mock("../../components/CachedCoverImage", () => ({
  CachedCoverImage: require("expo-image").Image,
}));
jest.mock("./PodcastPlayerPlaybackSurface", () => ({
  ...jest.requireActual("./PodcastPlayerPlaybackSurface"),
  PodcastPlayerProgress: () => null,
}));
jest.mock("./PodcastCurrentListModal", () => ({
  PodcastCurrentListModal: () => null,
}));
jest.mock("./PodcastPlaylistModal", () => ({
  PodcastPlaylistModal: () => null,
}));
const episode = {
  id: 42,
  title: "Resume episode",
  audio_url: "https://example.com/episode.mp3",
  duration_seconds: 600,
  position_seconds: 120,
} as PodcastEpisode;

const metadataEpisode = {
  ...episode,
  id: 584,
  guid: "episode-584",
  title: "How names can tell painful stories",
  duration_seconds: 360,
  position_seconds: 90,
  is_finished: false,
};

async function reopenRetainedMetadata(direct = false) {
  const request = jest.fn(async (path: string) => {
    const offset = Number(
      new URL(path, "https://api.test").searchParams.get("offset"),
    );
    return new Response(
      JSON.stringify({
        feed: { id: 7, title: "Saved feed", rss_url: "https://feed.test/rss" },
        total_episodes: 51,
        is_subscribed: true,
        episodes:
          offset === 0
            ? Array.from({ length: 50 }, (_, index) => ({
                ...episode,
                id: index + 1,
                guid: `head-${index + 1}`,
                is_finished: false,
              }))
            : [
                direct
                  ? metadataEpisode
                  : {
                      ...metadataEpisode,
                      audio_url: "https://api.test/audio/584",
                    },
              ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  });
  const context = await fixture.runtime.context();
  await synchronizePodcastFeed(context, request, 7);
  await synchronizePodcastFeed(context, request, 7);
  expect(
    request.mock.calls.map(([path]) =>
      new URL(path, "https://api.test").searchParams.get("offset"),
    ),
  ).toEqual(["0", "50"]);

  mockCache.dispose();
  mockCache = new ClientReadCache(createMemoryCacheStorage());
  mockCache.setScope(createCacheScope("https://api.test", "account-a"));
  await fixture.reopen(mockCache);
  const saved = await podcastEpisodeLocalResource(584).read(
    await fixture.runtime.context(),
  );
  expect(saved).toMatchObject({
    complete: false,
    data: {
      id: 584,
      title: metadataEpisode.title,
      duration_seconds: 360,
      preview: { position_seconds: 90, is_finished: false },
    },
  });
  mockParams = { episodeId: "584", sourceType: "library" };
  mockPodcastState.isPlaying = false;
  onlineManager.setOnline(false);
}

function createClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
}

function renderPlayer(client = createClient()) {
  const view = render(
    <QueryClientProvider client={client}>
      <PodcastPlayerScreen />
    </QueryClientProvider>,
    {
      // Route updates notify memoized screens through context, not parent props.
      wrapper: ({ children }) => (
        <mockParamsContext.Provider value={{ ...mockParams }}>
          {children}
        </mockParamsContext.Provider>
      ),
    },
  );
  return { ...view, client };
}

function mockRecentClipTranscript(text: string) {
  const pcmBase64 = Buffer.alloc(15 * 16_000 * 2).toString("base64");
  jest.mocked(audioService.snapshotRecentAudio).mockResolvedValueOnce({
    pcmBase64,
    mediaStartSeconds: 10,
    mediaEndSeconds: 25,
    isCurrent: () => true,
    captureStage: "pre_speed",
    playbackRate: 1,
  });
  jest.mocked(podcastApi.transcribeRecent).mockResolvedValueOnce({
    content_language: "en",
    text,
    media_start_seconds: 10,
    media_end_seconds: 25,
    prepared_audio: {
      pcm_base64: pcmBase64,
      duration_seconds: 15,
      sample_rate_hz: 16_000,
      channels: 1,
      encoding: "pcm_s16le",
    },
  });
}

const clipChoice = (enabled: boolean, liveCC = true) => ({
  choices: [
    {
      feature: "clip" as const,
      enabled,
      attention: enabled ? undefined : ("withdrawn" as const),
      disclosure_version: "clip-v1",
      recipients: ["Fixture ASR"],
    },
    {
      feature: "live_cc" as const,
      enabled: liveCC,
      disclosure_version: "live-cc-v1",
      recipients: ["Fixture ASR"],
    },
  ],
});

describe("PodcastPlayerScreen", () => {
  beforeAll(async () => {
    await initializeMobileI18n({ preferredLanguages: ["en-US"] });
  });
  afterAll(() => resetMobileI18nForTests());

  beforeEach(async () => {
    mockCache = new ClientReadCache(createMemoryCacheStorage());
    mockCache.setScope(createCacheScope("https://api.test", "account-a"));
    fixture = await createMobileLocalFixture(mockCache);
    jest.clearAllMocks();
    jest.mocked(refreshMobileQueryConnectivity).mockReset();
    onlineManager.setOnline(true);
    mockRouter.canGoBack.mockReturnValue(true);
    mockScopeKey = "scope-a";
    mockPodcastState.currentEpisode = null;
    mockPodcastState.isPlaying = true;
    mockPodcastState.isBuffering = false;
    mockDownloadState.downloads = {};
    useSettingsStore.setState({
      podcastLiveCaptionLookaheadSeconds: 4,
      podcastClipShakeEnabled: true,
    });
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(false);
    mockCaptionStart.mockImplementation(async (options) => {
      options.onStatus("connecting");
      options.onStatus("listening");
    });
    const route = mapBackendRouteToMobile("/podcast/feed/7?resume_episode=42");
    mockParams = Object.fromEntries(new URLSearchParams(route.split("?")[1]));
    jest.mocked(podcastApi.getEpisode).mockResolvedValue(episode);
    jest
      .mocked(aiConsentApi.read)
      .mockReset()
      .mockResolvedValue(clipChoice(true));
    mockCapabilities.mockReturnValue({
      features: {
        captions: streaming,
        lookup_dictation: streaming,
        podcast_recent_transcription: {
          state: "available",
          window_seconds: 15,
          prepared_audio: true,
          tempo_restoration: true,
        },
      },
    });
  });

  afterEach(async () => {
    await cleanupAsync();
    fixture.dispose();
    mockCache.dispose();
    jest.useRealTimers();
    onlineManager.setOnline(true);
  });

  it("keeps the Clip action visible without arming shake while permission loads or is off", async () => {
    let finish!: (snapshot: ReturnType<typeof clipChoice>) => void;
    jest.mocked(aiConsentApi.read).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mockPodcastState.currentEpisode = episode;
    const previousAppState = AppState.currentState;
    AppState.currentState = "active";
    jest.mocked(Accelerometer.isAvailableAsync).mockResolvedValueOnce(true);
    try {
      const { client } = renderPlayer();
      expect(await screen.findByText(episode.title)).toBeTruthy();
      expect(screen.getByTestId("podcast-recent-clip-action")).toBeTruthy();
      expect(Accelerometer.isAvailableAsync).not.toHaveBeenCalled();
      await act(async () => finish(clipChoice(false)));
      await waitFor(() =>
        expect(
          client.getQueriesData({ queryKey: ["ai-permissions"] })[0]?.[1],
        ).toEqual(clipChoice(false)),
      );
      expect(screen.getByTestId("podcast-recent-clip-action")).toBeTruthy();
      expect(Accelerometer.isAvailableAsync).not.toHaveBeenCalled();
      expect(confirmNativeDialog).not.toHaveBeenCalled();
      expect(audioService.snapshotRecentAudio).not.toHaveBeenCalled();
      expect(podcastApi.transcribeRecent).not.toHaveBeenCalled();
    } finally {
      jest
        .mocked(Accelerometer.isAvailableAsync)
        .mockReset()
        .mockResolvedValue(false);
      AppState.currentState = previousAppState;
    }
  });

  it("does not upload the window when the pre-upload permission read discovers a revocation", async () => {
    jest
      .mocked(aiConsentApi.read)
      .mockResolvedValueOnce(clipChoice(true))
      .mockResolvedValue(clipChoice(false));
    jest.mocked(audioService.snapshotRecentAudio).mockResolvedValueOnce({
      pcmBase64: "synthetic-pcm",
      mediaStartSeconds: 10,
      mediaEndSeconds: 25,
      isCurrent: () => true,
      captureStage: "pre_speed",
      playbackRate: 1,
    });
    mockPodcastState.currentEpisode = episode;
    const { client } = renderPlayer();
    const action = await screen.findByRole("button", {
      name: "Capture and transcribe the last 15 seconds",
    });
    jest.mocked(confirmNativeDialog).mockResolvedValueOnce(false);
    await act(async () => fireEvent.press(action));
    expect(audioService.snapshotRecentAudio).toHaveBeenCalledWith(15);
    expect(aiConsentApi.read).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(confirmNativeDialog).toHaveBeenCalledWith(
        expect.objectContaining({ confirmLabel: "Open Settings" }),
      ),
    );
    expect(
      client.getQueriesData({ queryKey: ["ai-permissions"] })[0]?.[1],
    ).toEqual(clipChoice(false));
    expect(screen.getByTestId("podcast-recent-clip-action")).toBeTruthy();
    expect(audioService.pause).not.toHaveBeenCalled();
    expect(podcastApi.transcribeRecent).not.toHaveBeenCalled();
  });

  it("offers recent capture without transcribing ordinary playback automatically", async () => {
    mockPodcastState.currentEpisode = episode;
    renderPlayer();
    expect(
      await screen.findByRole("button", {
        name: "Capture and transcribe the last 15 seconds",
      }),
    ).toBeTruthy();
    expect(screen.queryByTestId("podcast-recent-clip-sheet")).toBeNull();
    expect(audioService.snapshotRecentAudio).not.toHaveBeenCalled();
    expect(podcastApi.transcribeRecent).not.toHaveBeenCalled();
  });

  it("updates the open Clip when shared vocabulary highlights change", async () => {
    const snapshot = {
      schema_version: 3 as const,
      learning_language: "en" as const,
      revision: `v3:sha256:${"a".repeat(64)}`,
      generated_at: "2026-01-01T00:00:00.000Z",
      unfamiliar: { words: ["resilient"], phrases: [] },
      wordbook: { words: [], phrases: [] },
      mastered: { words: [], phrases: [] },
    };
    const resource = highlightsLocalResource();
    const fetch = jest
      .spyOn(highlightStateApi, "fetchRemote")
      .mockResolvedValueOnce({ notModified: false, etag: null, snapshot });
    const unbind = bindActiveWordbookSnapshot(fixture.runtime);
    try {
      await resource.synchronize(await fixture.runtime.context());
      mockPodcastState.currentEpisode = episode;
      mockRecentClipTranscript("Resilient learners adapt.");
      renderPlayer();
      await fireEventAsync.press(
        await screen.findByRole("button", {
          name: "Capture and transcribe the last 15 seconds",
        }),
      );
      const transcript = within(
        await screen.findByTestId("podcast-recent-clip-transcript"),
      );
      const word = () => transcript.getByText("Resilient");
      await waitFor(() =>
        expect(word()).toHaveStyle({ textDecorationLine: "underline" }),
      );

      fetch.mockResolvedValueOnce({
        notModified: false,
        etag: null,
        snapshot: {
          ...snapshot,
          revision: `v3:sha256:${"b".repeat(64)}`,
          unfamiliar: { words: [], phrases: [] },
          mastered: { words: ["resilient"], phrases: [] },
        },
      });
      await act(async () => {
        await resource.synchronize(await fixture.runtime.context());
      });
      await waitFor(() =>
        expect(word()).not.toHaveStyle({ textDecorationLine: "underline" }),
      );
    } finally {
      unbind();
      await act(async () => detachActiveWordbookSnapshot());
      fetch.mockRestore();
    }
  });

  it("offers Clip dictation and keeps Save Clip compact after the first press", async () => {
    const { choices } = clipChoice(true);
    jest.mocked(aiConsentApi.read).mockResolvedValue({
      choices: [...choices, { ...choices[0]!, feature: "phrase" }],
    });
    mockPodcastState.currentEpisode = episode;
    const openClip = async () => {
      mockRecentClipTranscript("One more example.");
      const player = renderPlayer();
      const capture = await screen.findByRole("button", {
        name: "Capture and transcribe the last 15 seconds",
      });
      // Native Send taps from Clip's nested lookup must reach the composer.
      expect(screen.getByTestId("normal-player-action-rail")).toHaveProp(
        "keyboardShouldPersistTaps",
        "handled",
      );
      await fireEventAsync.press(capture);
      await screen.findByPlaceholderText("Ask about this Clip…");
      return player;
    };

    const player = await openClip();
    expect(
      screen.getByRole("button", { name: "Start voice input" }),
    ).toBeEnabled();
    const firstSave = screen.getByRole("button", { name: "Save Clip" });
    expect(within(firstSave).getByText("Save Clip")).toBeTruthy();
    jest
      .mocked(saveRecentPodcastClip)
      .mockRejectedValueOnce(new Error("Save failed"));
    await fireEventAsync.press(firstSave);
    expect(
      await screen.findByText("Couldn't save this Clip. Try again."),
    ).toBeTruthy();
    await cleanupAsync();
    player.client.clear();

    await openClip();
    const compactSave = screen.getByRole("button", { name: "Save Clip" });
    expect(within(compactSave).queryByText("Save Clip")).toBeNull();
    jest
      .mocked(saveRecentPodcastClip)
      .mockResolvedValueOnce({ status: "saved" });
    await fireEventAsync.press(compactSave);
    expect(await screen.findByRole("button", { name: "Saved" })).toBeDisabled();
  });

  it("teaches the measured wait only on a presented shake-opened Clip, once across player mounts", async () => {
    jest.useFakeTimers();
    const previous = AppState.currentState;
    const key = "podcast-clip-shake-delay-notice-shown";
    const copy =
      "Motion data arrived in 4s\nYou can tap Clip to capture immediately next time";
    mobileStorage.removeItem(key);
    mockPodcastState.currentEpisode = episode;
    const available = jest
      .mocked(Accelerometer.isAvailableAsync)
      .mockResolvedValue(true);
    const add = jest
      .mocked(Accelerometer.addListener)
      .mockReturnValue({ remove: jest.fn() });
    try {
      // Hold ASR open: snapshot acceptance and sheet presentation own the hint.
      jest
        .mocked(podcastApi.transcribeRecent)
        .mockImplementation(() => new Promise(() => {}));
      for (const trigger of ["tap", "failed", "shake", "seen"] as const) {
        AppState.currentState = "active";
        add.mockClear();
        jest.mocked(AppState.addEventListener).mockClear();
        jest.mocked(audioService.snapshotRecentAudio).mockResolvedValueOnce({
          pcmBase64: "fixture",
          mediaStartSeconds: 10,
          mediaEndSeconds: 25,
          // A snapshot missing capture-stage metadata opens the unavailable sheet.
          captureStage: trigger === "failed" ? undefined : "pre_speed",
          playbackRate: 1,
          isCurrent: () => true,
        });
        const view = renderPlayer();
        await waitFor(() => expect(add).toHaveBeenCalled());
        for (const next of ["background", "active"] as const) {
          await act(async () => {
            AppState.currentState = next;
            for (const [type, notify] of [
              ...jest.mocked(AppState.addEventListener).mock.calls,
            ]) {
              if (type === "change") notify(next);
            }
          });
        }
        await act(async () => jest.advanceTimersByTimeAsync(4200));
        const listen = add.mock.calls.at(-1)![0];
        act(() => listen({ x: 0, y: 0, z: 1, timestamp: 41 }));
        expect(screen.queryByTestId("podcast-recent-clip")).toBeNull();
        await act(async () => jest.advanceTimersByTimeAsync(1100));
        if (trigger === "tap")
          await fireEventAsync.press(
            screen.getByTestId("podcast-recent-clip-action"),
          );
        else {
          await act(async () => {
            [0, 3, 3, -3, -3].forEach((x, i) =>
              listen({ x, y: 0, z: 1, timestamp: 42 + i * 0.02 }),
            );
          });
        }
        const sheet = await screen.findByTestId("podcast-recent-clip");
        expect(screen.queryByTestId("native-notice")).toBeNull();
        await act(async () => fireEvent(sheet, "show"));
        if (trigger === "shake") {
          const notice = within(await screen.findByTestId("native-notice"));
          expect(
            notice.getByText(copy, { normalizer: (text) => text }),
          ).toBeTruthy();
          expect(mobileStorage.getItem(key)).toBeNull();
          fireEvent(screen.getByTestId("native-notice-root"), "layout", {
            nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 48 } },
          });
          expect(mobileStorage.getItem(key)).toBe("true");
        } else {
          expect(screen.queryByTestId("native-notice")).toBeNull();
          expect(mobileStorage.getItem(key)).toBe(
            trigger === "seen" ? "true" : null,
          );
        }
        await cleanupAsync();
        view.client.clear();
      }
    } finally {
      mobileStorage.removeItem(key);
      AppState.currentState = previous;
      available.mockReset().mockResolvedValue(false);
      add.mockReset();
      jest.mocked(podcastApi.transcribeRecent).mockReset();
    }
  });

  it("stops listening for shakes when disabled and keeps the Clip button working", async () => {
    mockPodcastState.currentEpisode = episode;
    const previousAppState = AppState.currentState;
    AppState.currentState = "active";
    const remove = jest.fn();
    jest.mocked(Accelerometer.isAvailableAsync).mockResolvedValueOnce(true);
    jest.mocked(Accelerometer.addListener).mockReturnValueOnce({ remove });
    jest.mocked(audioService.snapshotRecentAudio).mockResolvedValueOnce(null);

    try {
      renderPlayer();
      await waitFor(() => expect(Accelerometer.addListener).toHaveBeenCalled());

      act(() => useSettingsStore.setState({ podcastClipShakeEnabled: false }));
      expect(remove).toHaveBeenCalledTimes(1);

      await act(async () => {
        fireEvent.press(
          screen.getByRole("button", {
            name: "Capture and transcribe the last 15 seconds",
          }),
        );
      });
      expect(audioService.snapshotRecentAudio).toHaveBeenCalledWith(15);
    } finally {
      AppState.currentState = previousAppState;
    }
  });

  it("explains unavailable motion once and still allows a manual Clip", async () => {
    jest.useFakeTimers();
    mockPodcastState.currentEpisode = episode;
    const previous = AppState.currentState;
    AppState.currentState = "active";
    try {
      renderPlayer();
      const notice = { id: "player:recentTranscription.shakeUnavailable" };
      await waitFor(() =>
        expect(showNativeNotice).toHaveBeenCalledWith(
          expect.objectContaining({
            message: notice,
            singleLine: true,
          }),
        ),
      );
      act(() => useSettingsStore.setState({ podcastClipShakeEnabled: false }));
      jest.mocked(Accelerometer.isAvailableAsync).mockClear();
      act(() => useSettingsStore.setState({ podcastClipShakeEnabled: true }));
      // Let the new activation exhaust its startup retry before counting notices.
      await act(async () => jest.advanceTimersByTimeAsync(3000));
      expect(Accelerometer.isAvailableAsync).toHaveBeenCalled();
      expect(
        jest
          .mocked(showNativeNotice)
          .mock.calls.filter(
            ([n]) =>
              typeof n.message !== "string" && n.message.id === notice.id,
          ),
      ).toHaveLength(1);
      await fireEventAsync.press(
        screen.getByTestId("podcast-recent-clip-action"),
      );
      expect(audioService.snapshotRecentAudio).toHaveBeenCalledWith(15);
    } finally {
      AppState.currentState = previous;
    }
  });

  it("retires the shake listener but keeps manual Clip access after withdrawal", async () => {
    mockPodcastState.currentEpisode = episode;
    const previousAppState = AppState.currentState;
    AppState.currentState = "active";
    const remove = jest.fn();
    jest.mocked(Accelerometer.isAvailableAsync).mockResolvedValueOnce(true);
    jest.mocked(Accelerometer.addListener).mockReturnValueOnce({ remove });
    jest.mocked(audioService.snapshotRecentAudio).mockResolvedValueOnce(null);
    try {
      const { client } = renderPlayer();
      await waitFor(() =>
        expect(Accelerometer.addListener).toHaveBeenCalledTimes(1),
      );
      const listen = jest.mocked(Accelerometer.addListener).mock.calls[0][0];
      const shake = () => {
        [0, 3, 3, -3, -3, 0].forEach((x, index) =>
          listen({ x, y: 0, z: 1, timestamp: index * 0.02 }),
        );
      };
      expect(screen.getByTestId("podcast-recent-clip-action")).toBeTruthy();
      await act(async () => shake());
      expect(audioService.snapshotRecentAudio).toHaveBeenCalledTimes(1);
      act(() =>
        client.setQueriesData(
          { queryKey: ["ai-permissions"] },
          clipChoice(false),
        ),
      );
      await waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
      expect(screen.getByTestId("podcast-recent-clip-action")).toBeTruthy();
      await act(async () => shake());
      expect(confirmNativeDialog).not.toHaveBeenCalled();
      expect(audioService.snapshotRecentAudio).toHaveBeenCalledTimes(1);
      expect(audioService.pause).not.toHaveBeenCalled();
      expect(podcastApi.transcribeRecent).not.toHaveBeenCalled();
    } finally {
      AppState.currentState = previousAppState;
    }
  });

  it("shows a playback hint without opening the sheet or pausing an incomplete clip", async () => {
    mockPodcastState.currentEpisode = episode;
    let finishSnapshot!: (window: null) => void;
    jest.mocked(audioService.snapshotRecentAudio).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSnapshot = resolve;
        }),
    );
    renderPlayer();
    const clip = await screen.findByRole("button", {
      name: "Capture and transcribe the last 15 seconds",
    });
    expect(within(clip).getByText("Clip")).toBeTruthy();
    fireEvent.press(clip);
    expect(audioService.snapshotRecentAudio).toHaveBeenCalledWith(15);
    expect(screen.queryByTestId("podcast-recent-clip-sheet")).toBeNull();
    await act(async () => finishSnapshot(null));
    expect(showNativeAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        message: { id: "player:recentTranscription.notReady" },
      }),
    );
    expect(screen.queryByTestId("podcast-recent-clip-sheet")).toBeNull();
    expect(audioService.pause).not.toHaveBeenCalled();
    expect(podcastApi.transcribeRecent).not.toHaveBeenCalled();
  });

  it("keeps fast favorites spinner-free but shows progress for a slow save", async () => {
    renderPlayer();
    const favorite = await screen.findByRole("button", {
      name: "Favorite podcast episode",
    });
    jest.useFakeTimers();
    let finish!: () => void;
    mockAddFavorite.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.press(favorite);
    expect(favorite.props.accessibilityState).toMatchObject({
      busy: true,
      selected: true,
    });
    const icon = within(
      screen.getByTestId("podcast-favorite-action-icon-slot"),
    );
    expect(icon.UNSAFE_queryByType(ActivityIndicator)).toBeNull();
    await act(async () => {
      finish();
    });
    act(() => jest.advanceTimersByTime(200));
    expect(icon.UNSAFE_queryByType(ActivityIndicator)).toBeNull();
    expect(favorite.props.accessibilityState).toMatchObject({
      busy: false,
      selected: true,
    });

    mockRemoveFavorite.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.press(favorite);
    act(() => jest.advanceTimersByTime(200));
    expect(icon.UNSAFE_getByType(ActivityIndicator)).toBeTruthy();
    await act(async () => {
      finish();
    });
    expect(icon.UNSAFE_queryByType(ActivityIndicator)).toBeNull();
    expect(favorite.props.accessibilityState).toMatchObject({
      busy: false,
      selected: false,
    });
  });

  it("offers neither continuous captions nor Clip for a dictation-only server", async () => {
    mockCapabilities.mockReturnValue({
      features: { lookup_dictation: streaming },
    });
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(true);
    mockPodcastState.currentEpisode = episode;
    const { client } = renderPlayer();
    await waitFor(() =>
      expect(
        client.getQueriesData({ queryKey: ["ai-permissions"] })[0]?.[1],
      ).toEqual(clipChoice(true)),
    );
    expect(screen.queryByRole("button", { name: "Live CC" })).toBeNull();
    expect(screen.queryByTestId("podcast-recent-clip-action")).toBeNull();
    expect(Accelerometer.isAvailableAsync).not.toHaveBeenCalled();
  });

  it("requires its own Live CC permission and stops only captioning when it is withdrawn", async () => {
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(true);
    jest.mocked(aiConsentApi.read).mockResolvedValue(clipChoice(true, false));
    mockPodcastState.currentEpisode = episode;
    const user = setupUser();
    const { client } = renderPlayer();
    const control = await screen.findByRole("button", { name: "Live CC" });
    jest.mocked(confirmNativeDialog).mockResolvedValueOnce(false);
    await user.press(control);
    expect(confirmNativeDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("Fixture ASR"),
        confirmLabel: "Allow and continue",
        cancelLabel: "Not now",
      }),
    );
    expect(mockCaptionStart).not.toHaveBeenCalled();

    jest.mocked(aiConsentApi.read).mockResolvedValue(clipChoice(true));
    const [permissionQuery] = client.getQueriesData({
      queryKey: ["ai-permissions"],
    });
    await act(async () =>
      client.setQueryData(permissionQuery[0], clipChoice(true)),
    );
    await user.press(screen.getByRole("button", { name: "Live CC" }));
    expect(
      await screen.findByRole("button", { name: "Turn off Live CC" }),
    ).toBeTruthy();
    expect(mockCaptionStart).toHaveBeenCalledTimes(1);

    await act(async () =>
      client.setQueryData(permissionQuery[0], clipChoice(true, false)),
    );
    expect(
      await screen.findByRole("button", { name: "Live CC" }),
    ).not.toBeSelected();
    expect(mockCaptionStart.mock.calls[0][0].canUse?.()).toBe(false);
    expect(audioService.pause).not.toHaveBeenCalled();
    expect(screen.getByTestId("podcast-recent-clip-action")).toBeTruthy();
  });

  it("enables and expands Live CC with a stop icon and no background fill", async () => {
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(true);
    const user = setupUser();
    renderPlayer();
    const enable = await screen.findByRole("button", { name: "Live CC" });
    expect(enable).not.toBeSelected();
    expect(enable).not.toBeExpanded();
    const outline = {
      backgroundColor: "transparent",
      borderColor: defaultMobileTheme.colors.border.default,
      borderWidth: 1,
      height: 38,
    };
    expect(screen.getByTestId("podcast-live-caption-control")).toHaveStyle(
      outline,
    );
    expect(screen.queryByTestId("podcast-live-caption-stop-icon")).toBeNull();

    await user.press(enable);
    expect(mockCaptionStart).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Listening for speech…")).toBeTruthy();
    expect(screen.getByTestId("podcast-live-caption-stop-icon")).toBeTruthy();
    expect(screen.getByTestId("podcast-live-caption-control")).toHaveStyle(
      outline,
    );
    expect(screen.queryByText("Live CC timing")).toBeNull();
    const center = screen.getByRole("button", { name: "Turn off Live CC" });
    expect(center).toBeSelected();
    expect(center).toBeExpanded();
    expect(center).toHaveAccessibilityValue({ text: "Current lead: +4 sec" });
    expect(screen.queryByTestId("player-adjustment-overlay")).toBeNull();

    await user.press(
      screen.getByRole("button", { name: "Move captions earlier" }),
    );
    expect(useSettingsStore.getState().podcastLiveCaptionLookaheadSeconds).toBe(
      4.5,
    );
    expect(screen.getByText("+4.5 sec")).toBeTruthy();
    await user.press(
      screen.getByRole("button", { name: "Move captions later" }),
    );
    expect(useSettingsStore.getState().podcastLiveCaptionLookaheadSeconds).toBe(
      4,
    );

    await user.press(screen.getByRole("button", { name: "Turn off Live CC" }));
    expect(screen.getByRole("button", { name: "Live CC" })).not.toBeSelected();
    expect(screen.getByRole("button", { name: "Live CC" })).not.toBeExpanded();
    expect(screen.queryByText("Listening for speech…")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Move captions earlier" }),
    ).toBeNull();
  });

  it("shares expansion with speed without disabling or restarting Live CC", async () => {
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(true);
    const user = setupUser();
    renderPlayer();
    await screen.findByRole("button", { name: "Live CC" });
    await user.press(screen.getByRole("button", { name: /Playback speed/ }));
    expect(screen.getByTestId("playback-speed-inline-control")).toBeTruthy();
    await user.press(screen.getByRole("button", { name: "Live CC" }));
    expect(screen.queryByTestId("playback-speed-inline-control")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Turn off Live CC" }),
    ).toBeExpanded();

    await user.press(screen.getByRole("button", { name: /Playback speed/ }));
    expect(
      screen.queryByRole("button", { name: "Move captions earlier" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Adjust Live CC timing",
        selected: true,
        expanded: false,
      }),
    ).toBeTruthy();
    await user.press(screen.getByTestId("playback-speed-inline-increase"));
    expect(audioService.setRate).toHaveBeenCalledWith(1.1);
    await user.press(
      screen.getByRole("button", { name: "Adjust Live CC timing" }),
    );
    expect(screen.queryByTestId("playback-speed-inline-control")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Turn off Live CC" }),
    ).toBeTruthy();
    expect(mockCaptionStart).toHaveBeenCalledTimes(1);
  });

  it("can expand and turn off while connecting, ignoring a late startup result", async () => {
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(true);
    let finishStart!: () => void;
    mockCaptionStart.mockImplementationOnce(async (options) => {
      options.onStatus("connecting");
      await new Promise<void>((resolve) => {
        finishStart = resolve;
      });
      options.onStatus("listening");
    });
    const user = setupUser();
    renderPlayer();
    await user.press(await screen.findByRole("button", { name: "Live CC" }));
    expect(
      screen.getByRole("button", {
        name: "Turn off Live CC",
        selected: true,
        expanded: true,
        busy: true,
      }),
    ).toBeTruthy();
    expect(screen.getByTestId("podcast-live-caption-stop-icon")).toBeTruthy();
    const controller = jest.mocked(MobileLiveCaptionController).mock.results[0]
      .value;
    let finishStop!: () => void;
    controller.stop.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishStop = resolve;
        }),
    );
    await user.press(screen.getByRole("button", { name: "Turn off Live CC" }));
    expect(controller.stop).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", {
        name: "Live CC",
        selected: false,
        expanded: false,
        busy: false,
      }),
    ).toBeTruthy();
    await act(async () => {
      finishStart();
      finishStop();
    });
    expect(screen.queryByText("Listening for speech…")).toBeNull();
    expect(mockCaptionStart).toHaveBeenCalledTimes(1);
  });

  it("keeps timing bounds and re-anchors with the adjusted value without collapsing", async () => {
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(true);
    useSettingsStore.setState({ podcastLiveCaptionLookaheadSeconds: 8 });
    const user = setupUser();
    renderPlayer();
    await user.press(await screen.findByRole("button", { name: "Live CC" }));
    expect(
      screen.getByRole("button", { name: "Move captions earlier" }),
    ).toBeDisabled();
    await user.press(
      screen.getByRole("button", { name: "Move captions earlier" }),
    );
    expect(
      useSettingsStore.getState().setPodcastLiveCaptionLookaheadSeconds,
    ).not.toHaveBeenCalled();
    await user.press(
      screen.getByRole("button", { name: "Move captions later" }),
    );
    expect(screen.getByText("+7.5 sec")).toBeTruthy();
    await waitFor(() => expect(mockCaptionStart).toHaveBeenCalledTimes(2));
    await mockCaptionStart.mock.calls[1][0].startAudioSampleStream(() => {});
    expect(audioService.startLiveCaptionSampleStream).toHaveBeenCalledWith(
      expect.any(Function),
      episode.audio_url,
      7.5,
    );
    expect(
      screen.getByRole("button", { name: "Turn off Live CC" }),
    ).toBeExpanded();

    act(() =>
      useSettingsStore.setState({ podcastLiveCaptionLookaheadSeconds: -3 }),
    );
    expect(
      screen.getByRole("button", { name: "Move captions later" }),
    ).toBeDisabled();
    await user.press(
      screen.getByRole("button", { name: "Move captions earlier" }),
    );
    expect(screen.getByText("-2.5 sec")).toBeTruthy();
  });

  it.each(["speed", "captions"])(
    "auto-folds %s after five seconds without changing playback or captions",
    async (mode) => {
      jest
        .mocked(audioService.isLiveCaptionSamplingAvailable)
        .mockReturnValue(true);
      const user = setupUser();
      renderPlayer();
      await screen.findByRole("button", { name: "Live CC" });
      jest.useFakeTimers();
      await user.press(
        screen.getByRole("button", {
          name: mode === "speed" ? /Playback speed/ : "Live CC",
        }),
      );
      const expanded = () =>
        mode === "speed"
          ? screen.queryByTestId("playback-speed-inline-control")
          : screen.queryByRole("button", { name: "Turn off Live CC" });
      await act(async () => {
        jest.advanceTimersByTime(3000);
      });
      if (mode === "captions") {
        // Incoming captions must not keep the settings control open indefinitely.
        act(() =>
          mockCaptionStart.mock.calls[0][0].onPartial("Caption update"),
        );
      }
      await act(async () => {
        jest.advanceTimersByTime(1999);
      });
      expect(expanded()).toBeTruthy();
      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(expanded()).toBeNull();
      expect(audioService.setRate).not.toHaveBeenCalled();
      expect(
        useSettingsStore.getState().podcastLiveCaptionLookaheadSeconds,
      ).toBe(4);

      if (mode === "captions") {
        const folded = screen.getByRole("button", {
          name: "Adjust Live CC timing",
          selected: true,
          expanded: false,
        });
        expect(screen.getByText("Caption update")).toBeTruthy();
        expect(
          screen.queryByTestId("podcast-live-caption-stop-icon"),
        ).toBeNull();
        const controller = jest.mocked(MobileLiveCaptionController).mock
          .results[0].value;
        expect(controller.stop).not.toHaveBeenCalled();
        await user.press(folded);
        expect(
          screen.getByTestId("podcast-live-caption-stop-icon"),
        ).toBeTruthy();
        expect(
          screen.getByRole("button", { name: "Turn off Live CC" }),
        ).toBeExpanded();
        expect(mockCaptionStart).toHaveBeenCalledTimes(1);
        expect(controller.stop).not.toHaveBeenCalled();
        await user.press(
          screen.getByRole("button", { name: "Turn off Live CC" }),
        );
        expect(controller.stop).toHaveBeenCalledTimes(1);
      }
    },
  );

  it.each(["speed", "captions"])(
    "restarts the %s inactivity timeout after either timing adjustment",
    async (mode) => {
      jest
        .mocked(audioService.isLiveCaptionSamplingAvailable)
        .mockReturnValue(true);
      const user = setupUser();
      renderPlayer();
      await screen.findByRole("button", { name: "Live CC" });
      jest.useFakeTimers();
      await user.press(
        screen.getByRole("button", {
          name: mode === "speed" ? /Playback speed/ : "Live CC",
        }),
      );
      const expanded = () =>
        mode === "speed"
          ? screen.queryByTestId("playback-speed-inline-control")
          : screen.queryByRole("button", { name: "Turn off Live CC" });
      for (const direction of ["decrease", "increase"]) {
        await act(async () => {
          jest.advanceTimersByTime(4000);
        });
        expect(expanded()).toBeTruthy();
        await user.press(
          mode === "speed"
            ? screen.getByTestId(`playback-speed-inline-${direction}`)
            : screen.getByRole("button", {
                name:
                  direction === "decrease"
                    ? "Move captions later"
                    : "Move captions earlier",
              }),
        );
      }
      await act(async () => {
        jest.advanceTimersByTime(4999);
      });
      expect(expanded()).toBeTruthy();
      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(expanded()).toBeNull();
      if (mode === "speed") {
        expect(audioService.setRate).toHaveBeenNthCalledWith(1, 0.9);
        expect(audioService.setRate).toHaveBeenNthCalledWith(2, 1.1);
      } else {
        expect(
          useSettingsStore.getState().setPodcastLiveCaptionLookaheadSeconds,
        ).toHaveBeenNthCalledWith(1, 3.5);
        expect(
          useSettingsStore.getState().setPodcastLiveCaptionLookaheadSeconds,
        ).toHaveBeenNthCalledWith(2, 4);
        expect(
          screen.getByRole("button", { name: "Adjust Live CC timing" }),
        ).toBeSelected();
      }
    },
  );

  it("gives a newly expanded control its own full timeout when switching from speed to Live CC", async () => {
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(true);
    const user = setupUser();
    renderPlayer();
    await screen.findByRole("button", { name: "Live CC" });
    jest.useFakeTimers();
    await user.press(screen.getByRole("button", { name: /Playback speed/ }));
    await act(async () => {
      jest.advanceTimersByTime(4000);
    });
    await user.press(screen.getByRole("button", { name: "Live CC" }));
    await act(async () => {
      jest.advanceTimersByTime(4999);
    });
    expect(
      screen.getByRole("button", { name: "Turn off Live CC" }),
    ).toBeExpanded();
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(
      screen.getByRole("button", { name: "Adjust Live CC timing" }),
    ).toBeSelected();
  });

  it("cancels a pending timing restart when the center turns Live CC off", async () => {
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(true);
    const user = setupUser();
    renderPlayer();
    await screen.findByRole("button", { name: "Live CC" });
    jest.useFakeTimers();
    await user.press(screen.getByRole("button", { name: "Live CC" }));
    await user.press(
      screen.getByRole("button", { name: "Move captions earlier" }),
    );
    await user.press(screen.getByRole("button", { name: "Turn off Live CC" }));
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(mockCaptionStart).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Live CC" })).toBeTruthy();
  });

  it("does not revive a pending timing restart after withdrawing and granting Live CC again", async () => {
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(true);
    const user = setupUser();
    const { client } = renderPlayer();
    await user.press(await screen.findByRole("button", { name: "Live CC" }));
    const controller = jest.mocked(MobileLiveCaptionController).mock.results[0]
      .value;
    let disposed!: () => void;
    controller.dispose.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          disposed = resolve;
        }),
    );
    jest.useFakeTimers();
    await user.press(
      screen.getByRole("button", { name: "Move captions earlier" }),
    );
    await act(async () => jest.advanceTimersByTime(220));
    expect(controller.dispose).toHaveBeenCalledTimes(1);
    const [permissionQuery] = client.getQueriesData({
      queryKey: ["ai-permissions"],
    });
    await act(async () => {
      client.setQueryData(permissionQuery[0], clipChoice(true, false));
      client.setQueryData(permissionQuery[0], clipChoice(true));
      disposed();
    });

    expect(mockCaptionStart).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Live CC" })).not.toBeSelected();
    expect(audioService.pause).not.toHaveBeenCalled();
  });

  it("returns to the collapsed enable action after a stream failure", async () => {
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(true);
    const user = setupUser();
    renderPlayer();
    await user.press(await screen.findByRole("button", { name: "Live CC" }));
    act(() =>
      jest
        .mocked(MobileLiveCaptionController)
        .mock.calls[0][0].onError("failed"),
    );
    expect(screen.getByRole("button", { name: "Live CC" })).not.toBeSelected();
    expect(screen.getByRole("button", { name: "Live CC" })).not.toBeExpanded();
    expect(
      screen.queryByRole("button", { name: "Move captions earlier" }),
    ).toBeNull();
    await user.press(screen.getByRole("button", { name: "Live CC" }));
    expect(mockCaptionStart).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole("button", {
        name: "Turn off Live CC",
        selected: true,
        expanded: true,
      }),
    ).toBeTruthy();
  });

  it("resets expansion on episode changes and ignores callbacks from the old session", async () => {
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(true);
    const user = setupUser();
    const view = renderPlayer();
    await user.press(await screen.findByRole("button", { name: "Live CC" }));
    const previous = jest.mocked(MobileLiveCaptionController).mock.calls[0][0];
    const controller = jest.mocked(MobileLiveCaptionController).mock.results[0]
      .value;
    mockParams.episodeId = "43";
    jest
      .mocked(podcastApi.getEpisode)
      .mockResolvedValueOnce({ ...episode, id: 43, title: "Next episode" });
    view.rerender(
      <QueryClientProvider client={view.client}>
        <PodcastPlayerScreen />
      </QueryClientProvider>,
    );
    await screen.findByText("Next episode");
    expect(controller.dispose).toHaveBeenCalledTimes(1);
    act(() => previous.onStatus("listening"));
    expect(
      screen.getByRole("button", {
        name: "Live CC",
        selected: false,
        expanded: false,
      }),
    ).toBeTruthy();
    await user.press(screen.getByRole("button", { name: "Live CC" }));
    expect(
      screen.getByRole("button", {
        name: "Turn off Live CC",
        expanded: true,
      }),
    ).toBeTruthy();
  });

  it("can retry directly when sampling becomes unavailable during startup", async () => {
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(true);
    mockCaptionStart.mockImplementationOnce(async (options) => {
      options.onUnavailable("Live captions are unavailable on this device.");
    });
    const user = setupUser();
    renderPlayer();
    await user.press(await screen.findByRole("button", { name: "Live CC" }));
    expect(
      screen.getByRole("button", {
        name: "Live CC",
        selected: false,
        expanded: false,
      }),
    ).toBeTruthy();
    await user.press(screen.getByRole("button", { name: "Live CC" }));
    expect(mockCaptionStart).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole("button", {
        name: "Turn off Live CC",
        selected: true,
        expanded: true,
      }),
    ).toBeTruthy();
  });

  it("suspends captions on native pause/end and resumes them from the actual playback state", async () => {
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(true);
    mockPodcastState.currentEpisode = episode;
    const user = setupUser();
    const view = renderPlayer();
    await user.press(await screen.findByRole("button", { name: "Live CC" }));
    const options = jest.mocked(MobileLiveCaptionController).mock.calls[0][0];
    const controller = jest.mocked(MobileLiveCaptionController).mock.results[0]
      .value;
    expect(options.isPlaybackActive?.()).toBe(true);

    act(() => publishPlaybackState({ isPlaying: false }));
    expect(options.isPlaybackActive?.()).toBe(false);
    expect(controller.pause).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Live captions · Paused")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Turn off Live CC" }),
    ).toBeSelected();
    expect(controller.stop).not.toHaveBeenCalled();
    act(() => publishPlaybackState({ isPlaying: false }));
    expect(controller.pause).toHaveBeenCalledTimes(1);

    act(() => publishPlaybackState({ isPlaying: true }));
    expect(controller.resume).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Live captions · Listening")).toBeTruthy();
    view.unmount();
    expect(mockPlaybackListeners.size).toBe(0);
  });

  it("passes a paused initial state when captions are enabled before playback", async () => {
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(true);
    mockPodcastState.currentEpisode = episode;
    mockPodcastState.isPlaying = false;
    const user = setupUser();
    renderPlayer();
    await user.press(await screen.findByRole("button", { name: "Live CC" }));
    expect(
      jest
        .mocked(MobileLiveCaptionController)
        .mock.calls[0][0].isPlaybackActive?.(),
    ).toBe(false);
  });

  it.each([false, true])(
    "defers an early Live CC activation until Home Resume starts playing (cancelled: %s)",
    async (cancelled) => {
      mockPodcastState.currentEpisode = episode;
      mockPodcastState.isPlaying = false;
      jest
        .mocked(audioService.isLiveCaptionSamplingAvailable)
        .mockReturnValue(true);
      mockCaptionStart.mockImplementation(async (options) => {
        expect(options.canStartLiveCaptions?.()).toBe(true);
        expect(options.isPlaybackActive?.()).toBe(false);
        options.onStatus("paused");
      });
      const user = setupUser();
      renderPlayer();
      await user.press(await screen.findByRole("button", { name: "Live CC" }));
      expect(screen.getByText("Live captions · Paused")).toBeTruthy();
      const controller = jest.mocked(MobileLiveCaptionController).mock
        .results[0].value;

      if (cancelled) {
        await user.press(
          screen.getByRole("button", { name: "Turn off Live CC" }),
        );
      }
      act(() => publishPlaybackState({ isPlaying: true }));
      expect(mockCaptionStart).toHaveBeenCalledTimes(1);
      if (cancelled) {
        expect(controller.resume).not.toHaveBeenCalled();
        expect(
          screen.getByRole("button", { name: "Live CC" }),
        ).not.toBeSelected();
      } else {
        expect(controller.resume).toHaveBeenCalledTimes(1);
        expect(screen.getByText("Live captions · Listening")).toBeTruthy();
      }
    },
  );

  it("enables Live CC as soon as resumed native playback becomes ready", async () => {
    mockPodcastState.currentEpisode = episode;
    mockPodcastState.isPlaying = false;
    const user = setupUser();
    renderPlayer();
    await screen.findByRole("button", { name: "Live CC" });

    // Media3 becomes ready after the route painted its initial availability.
    // Playback updates must not depend on a later metadata refresh to reach CC.
    jest
      .mocked(audioService.isLiveCaptionSamplingAvailable)
      .mockReturnValue(true);
    act(() => publishPlaybackState({ isPlaying: true }));

    const control = screen.getByRole("button", { name: "Live CC" });
    expect(control).toBeEnabled();
    expect(control.props.accessibilityHint).toBeUndefined();
    await user.press(control);
    expect(mockCaptionStart).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Listening for speech…")).toBeTruthy();
  });

  it("does not enable captions when native sampling is unavailable", async () => {
    const user = setupUser();
    renderPlayer();
    const control = await screen.findByRole("button", { name: "Live CC" });
    expect(control).toBeDisabled();
    expect(control.props.accessibilityHint).toBe(
      "Live captions are unavailable on this device.",
    );
    await user.press(control);
    expect(mockCaptionStart).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "shows one notice for missing audio and keeps recovery on Play (other player: %s)",
    async (otherPlayer) => {
      await reopenRetainedMetadata();
      if (otherPlayer) mockPodcastState.currentEpisode = episode;
      const user = setupUser();
      const view = renderPlayer();
      const { client } = view;
      await screen.findByText(metadataEpisode.title);
      expect(
        client.getQueryState(["podcast", "scope-a", "episode", 584])
          ?.fetchStatus,
      ).toBe("paused");
      expect(screen.queryByText("Paused")).toBeNull();
      expect(screen.getByText("Audio unavailable")).toBeTruthy();

      await user.press(screen.getByRole("button", { name: "Retry podcast" }));
      await user.press(
        screen.getByRole("button", { name: "Forward 30 seconds" }),
      );
      const download = screen.getByRole("button", {
        name: "Download podcast episode",
      });
      expect(download).toBeDisabled();
      await user.press(download);
      expect(screen.getByRole("button", { name: "Live CC" })).toBeDisabled();
      const transcript = screen.getByTestId("podcast-transcript-action");
      expect(transcript).toBeDisabled();
      await user.press(transcript);
      expect(audioService.resume).not.toHaveBeenCalled();
      expect(audioService.pause).not.toHaveBeenCalled();
      expect(audioService.seek).not.toHaveBeenCalled();
      expect(audioService.playEpisode).not.toHaveBeenCalled();
      expect(screen.getByText("Audio unavailable")).toBeTruthy();
      expect(
        screen.queryByText(
          "We couldn't load this episode. Your saved place hasn't changed. Check your connection and try again.",
        ),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Try Again" })).toBeNull();
      expect(showNativeNotice).toHaveBeenCalledWith({
        message: { id: "podcast:player.episodeUnavailableNotice" },
        tone: "warning",
        placement: "top",
        dedupeKey: "podcast-missing-audio:scope-a:584",
      });
      view.rerender(
        <QueryClientProvider client={client}>
          <PodcastPlayerScreen />
        </QueryClientProvider>,
      );
      expect(showNativeNotice).toHaveBeenCalledTimes(1);
      expect(screen.getByText(metadataEpisode.title)).toBeTruthy();
      expect(screen.queryByText("Paused")).toBeNull();
      expect(podcastApi.getEpisode).not.toHaveBeenCalled();
      expect(downloadService.downloadEpisode).not.toHaveBeenCalled();
      expect(mockCaptionStart).not.toHaveBeenCalled();
      expect(mockOpenIntensiveListening).not.toHaveBeenCalled();
      expect(
        (
          await podcastEpisodeLocalResource(584).read(
            await fixture.runtime.context(),
          )
        ).data?.preview?.position_seconds,
      ).toBe(90);
    },
  );

  it("opens Continue from a saved publisher while the gateway is stalled, ignoring untimed progress and a late refresh", async () => {
    await reopenRetainedMetadata(true);
    mockParams = { episodeId: "584", resume: "1" };
    onlineManager.setOnline(true);
    let release!: (value: PodcastEpisode) => void;
    jest.mocked(podcastApi.getEpisode).mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    renderPlayer();
    await waitFor(() =>
      expect(audioService.playEpisode).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 584,
          audio_url: metadataEpisode.audio_url,
          position_seconds: 0,
        }),
        undefined,
        "normal",
        undefined,
      ),
    );
    await act(async () =>
      release({ ...metadataEpisode, position_seconds: 210 }),
    );
    expect(audioService.playEpisode).toHaveBeenCalledTimes(1);
    expect(audioService.seek).not.toHaveBeenCalled();
  });

  it("rechecks reachability from retained metadata and starts once from the live episode, not the preview", async () => {
    await reopenRetainedMetadata();
    const liveEpisode = { ...metadataEpisode, position_seconds: 144 };
    jest.mocked(podcastApi.getEpisode).mockResolvedValue(liveEpisode);
    let finishConnectivity!: () => void;
    jest.mocked(refreshMobileQueryConnectivity).mockImplementation(() => {
      finishConnectivity = () => onlineManager.setOnline(true);
    });
    const user = setupUser();
    const { client } = renderPlayer();
    await screen.findByText(metadataEpisode.title);
    await user.press(screen.getByRole("button", { name: "Retry podcast" }));
    expect(refreshMobileQueryConnectivity).toHaveBeenCalledTimes(1);
    expect(podcastApi.getEpisode).not.toHaveBeenCalled();
    expect(screen.getByText(metadataEpisode.title)).toBeTruthy();
    expect(screen.getByText("Audio unavailable")).toBeTruthy();
    expect(audioService.playEpisode).not.toHaveBeenCalled();

    act(() => finishConnectivity());
    await waitFor(() =>
      expect(audioService.playEpisode).toHaveBeenCalledTimes(1),
    );
    expect(podcastApi.getEpisode).toHaveBeenCalledTimes(1);
    expect(podcastApi.getEpisode).toHaveBeenCalledWith(584);
    expect(audioService.playEpisode).toHaveBeenCalledWith(
      liveEpisode,
      undefined,
      "normal",
      { mode: "single", sourceName: "Listen", entryPoint: "library" },
    );
    expect(
      client.getQueryState(["podcast", "scope-a", "episode", 584])?.fetchStatus,
    ).toBe("idle");
    expect(screen.queryByText("Audio unavailable")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry podcast" })).toBeNull();
    expect(showNativeNotice).toHaveBeenCalledTimes(1);
    expect(audioService.resume).not.toHaveBeenCalled();
    expect(downloadService.downloadEpisode).not.toHaveBeenCalled();
    expect(mockOpenIntensiveListening).not.toHaveBeenCalled();
  });

  it("keeps Play recovery and one notice after a failed live retry", async () => {
    await reopenRetainedMetadata();
    let failRetry!: (error: Error) => void;
    jest.mocked(podcastApi.getEpisode).mockReturnValue(
      new Promise((_resolve, reject) => {
        failRetry = reject;
      }),
    );
    jest
      .mocked(refreshMobileQueryConnectivity)
      .mockImplementation(() => onlineManager.setOnline(true));
    const user = setupUser();
    const { client } = renderPlayer();
    await screen.findByText(metadataEpisode.title);
    await user.press(screen.getByRole("button", { name: "Retry podcast" }));
    await waitFor(() =>
      expect(podcastApi.getEpisode).toHaveBeenCalledWith(584),
    );
    await act(async () => {
      failRetry(new Error("https://private.example?token=secret"));
    });
    await waitFor(() =>
      expect(
        client.getQueryState(["podcast", "scope-a", "episode", 584])?.status,
      ).toBe("error"),
    );
    expect(screen.getByText(metadataEpisode.title)).toBeTruthy();
    expect(await screen.findByText("Audio unavailable")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry podcast" })).toBeEnabled();
    expect(showNativeNotice).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/private\.example|secret/)).toBeNull();
    expect(audioService.playEpisode).not.toHaveBeenCalled();
    expect(audioService.resume).not.toHaveBeenCalled();
    expect(
      (
        await podcastEpisodeLocalResource(584).read(
          await fixture.runtime.context(),
        )
      ).data?.preview?.position_seconds,
    ).toBe(90);
  });

  it.each(["active", "download"])(
    "does not report missing audio for a matching %s owner alongside retained metadata",
    async (owner) => {
      await reopenRetainedMetadata();
      if (owner === "active") mockPodcastState.currentEpisode = metadataEpisode;
      else
        mockDownloadState.downloads = {
          downloaded: {
            episode: metadataEpisode,
            scopeId: "scope-a",
            localPath: "file:///584.mp3",
          },
        };
      const user = setupUser();
      renderPlayer();
      await screen.findByText(metadataEpisode.title);
      expect(screen.queryByText("Audio unavailable")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Retry podcast" }),
      ).toBeNull();
      expect(showNativeNotice).not.toHaveBeenCalled();
      expect(podcastApi.getEpisode).not.toHaveBeenCalled();
      if (owner === "active") {
        await user.press(
          screen.getByRole("button", { name: "Resume podcast" }),
        );
        expect(audioService.resume).toHaveBeenCalledTimes(1);
        expect(audioService.playEpisode).not.toHaveBeenCalled();
      } else {
        expect(audioService.playEpisode).toHaveBeenCalledTimes(1);
        expect(audioService.playEpisode).toHaveBeenCalledWith(
          { ...metadataEpisode, audio_url: "" },
          undefined,
          "normal",
          { mode: "single", sourceName: "Listen", entryPoint: "library" },
        );
      }
    },
  );

  it.each(["account", "route"])(
    "does not resurrect retired metadata or playback after a late retry on %s change",
    async (retirement) => {
      await reopenRetainedMetadata();
      let resolveEpisode!: (value: PodcastEpisode) => void;
      jest.mocked(podcastApi.getEpisode).mockReturnValueOnce(
        new Promise((resolve) => {
          resolveEpisode = resolve;
        }),
      );
      jest
        .mocked(refreshMobileQueryConnectivity)
        .mockImplementation(() => onlineManager.setOnline(true));
      const user = setupUser();
      const view = renderPlayer();
      await screen.findByText(metadataEpisode.title);
      await user.press(screen.getByRole("button", { name: "Retry podcast" }));
      await waitFor(() =>
        expect(podcastApi.getEpisode).toHaveBeenCalledWith(584),
      );

      act(() => {
        onlineManager.setOnline(false);
        if (retirement === "account") {
          mockScopeKey = "scope-b";
          mockCache.setScope(createCacheScope("https://api.test", "account-b"));
        } else mockParams.episodeId = "999";
      });
      view.rerender(
        <QueryClientProvider client={view.client}>
          <PodcastPlayerScreen />
        </QueryClientProvider>,
      );
      await screen.findByText("Episode unavailable");
      expect(screen.queryByText(metadataEpisode.title)).toBeNull();
      await act(async () => resolveEpisode(metadataEpisode));
      await waitFor(() =>
        expect(
          view.client.getQueryState(["podcast", "scope-a", "episode", 584])
            ?.fetchStatus,
        ).toBe("idle"),
      );
      expect(screen.queryByText(metadataEpisode.title)).toBeNull();
      expect(screen.queryByText("Audio unavailable")).toBeNull();
      expect(screen.getByText("Episode unavailable")).toBeTruthy();
      expect(audioService.playEpisode).not.toHaveBeenCalled();
      expect(audioService.resume).not.toHaveBeenCalled();
    },
  );

  it("withdraws reopened metadata on confirmed local admission denial", async () => {
    await reopenRetainedMetadata();
    renderPlayer();
    await screen.findByText(metadataEpisode.title);
    await act(async () => {
      await fixture.runtime.restrict(mockCache.getScope()!);
    });
    await screen.findByText("Episode unavailable");
    expect(screen.queryByText(metadataEpisode.title)).toBeNull();
    expect(screen.queryByText("Audio unavailable")).toBeNull();
    expect(audioService.playEpisode).not.toHaveBeenCalled();
    expect(podcastApi.getEpisode).not.toHaveBeenCalled();
  });

  it("shows recovery instead of a blank screen after the episode request fails", async () => {
    jest
      .mocked(podcastApi.getEpisode)
      .mockRejectedValueOnce(new Error("https://private.example?token=secret"));
    renderPlayer();

    await waitFor(() => expect(podcastApi.getEpisode).toHaveBeenCalledWith(42));
    await screen.findByText("Episode unavailable");
    expect(screen.queryByText(/private\.example|secret/)).toBeNull();
    expect(audioService.playEpisode).not.toHaveBeenCalled();
    fireEvent.press(screen.getByRole("button", { name: "Try Again" }));
    await screen.findByText("Resume episode");
    expect(audioService.playEpisode).toHaveBeenCalledWith(
      episode,
      undefined,
      "normal",
      undefined,
    );
    expect(podcastApi.getEpisode).toHaveBeenCalledTimes(2);
  });

  it("keeps a loading screen while cached resume progress is being refreshed", async () => {
    let resolveEpisode!: (value: PodcastEpisode) => void;
    jest.mocked(podcastApi.getEpisode).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveEpisode = resolve;
      }),
    );
    const client = createClient();
    client.setQueryData(["podcast", "scope-a", "episode", 42], {
      ...episode,
      position_seconds: 10,
    });
    renderPlayer(client);

    expect(screen.getByRole("progressbar", { name: "Loading" })).toBeTruthy();
    expect(audioService.playEpisode).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Go Back" })).toBeTruthy();
    await waitFor(() => expect(podcastApi.getEpisode).toHaveBeenCalledTimes(1));
    await act(async () => resolveEpisode(episode));
    await screen.findByText("Resume episode");
    expect(audioService.playEpisode).toHaveBeenCalledWith(
      episode,
      undefined,
      "normal",
      undefined,
    );
  });

  it("does not autoplay from stale progress when the Home resume refresh fails", async () => {
    jest.mocked(podcastApi.getEpisode).mockRejectedValue(new Error("offline"));
    const client = createClient();
    client.setQueryData(["podcast", "scope-a", "episode", 42], {
      ...episode,
      position_seconds: 10,
    });
    renderPlayer(client);

    await screen.findByRole("button", { name: "Try Again" });
    expect(audioService.playEpisode).not.toHaveBeenCalled();
    expect(podcastApi.getEpisode).toHaveBeenCalledTimes(1);

    jest.mocked(podcastApi.getEpisode).mockResolvedValue(episode);
    fireEvent.press(screen.getByRole("button", { name: "Try Again" }));
    await waitFor(() =>
      expect(audioService.playEpisode).toHaveBeenCalledTimes(1),
    );
    expect(audioService.playEpisode).toHaveBeenCalledWith(
      episode,
      undefined,
      "normal",
      undefined,
    );
  });

  it("starts the download immediately and waits only for native playback", async () => {
    mockParams = { episodeId: "42", sourceType: "downloads" };
    mockPodcastState.currentEpisode = { ...episode, id: 99 };
    mockDownloadState.downloads = {
      downloaded: {
        episode: {
          ...episode,
          title: "Downloaded episode",
          position_seconds: 10,
        },
        scopeId: "scope-a",
        localPath: "file:///episode.mp3",
      },
    };
    let resolveEpisode!: (value: PodcastEpisode) => void;
    jest.mocked(podcastApi.getEpisode).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveEpisode = resolve;
      }),
    );
    renderPlayer();

    expect(screen.getByText("Downloaded episode")).toBeTruthy();
    expect(screen.getByTestId("podcast-artwork-image")).toBeTruthy();
    expect(screen.queryByRole("progressbar", { name: "Loading" })).toBeNull();
    const loadingButton = screen.getByRole("button", { name: "Loading" });
    expect(loadingButton).toBeDisabled();
    expect(loadingButton.props.accessibilityState.busy).toBe(true);
    expect(StyleSheet.flatten(loadingButton.props.style).opacity ?? 1).toBe(1);
    expect(
      within(loadingButton).UNSAFE_getByType(ActivityIndicator),
    ).toBeTruthy();
    fireEvent.press(loadingButton);
    fireEvent.press(screen.getByRole("button", { name: "Back 10 seconds" }));
    expect(audioService.playEpisode).toHaveBeenCalledTimes(1);
    expect(audioService.pause).not.toHaveBeenCalled();
    expect(audioService.resume).not.toHaveBeenCalled();
    expect(audioService.seek).not.toHaveBeenCalled();

    await act(async () => resolveEpisode(episode));
    await waitFor(() =>
      expect(audioService.playEpisode).toHaveBeenCalledTimes(1),
    );
    expect(audioService.playEpisode).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Downloaded episode",
        position_seconds: 10,
      }),
      undefined,
      "normal",
      expect.objectContaining({ entryPoint: "downloads" }),
    );
    await screen.findByText("Resume episode");
    act(() =>
      publishPlaybackState({
        currentEpisode: episode,
        isPlaying: false,
        isBuffering: true,
      }),
    );
    expect(
      screen.getByRole("button", { name: "Pause podcast" }).props
        .accessibilityState.busy,
    ).toBe(true);
    act(() => publishPlaybackState({ isPlaying: true, isBuffering: false }));
    const playingButton = screen.getByRole("button", { name: "Pause podcast" });
    expect(playingButton).not.toBeDisabled();
    expect(playingButton.props.accessibilityState.busy).toBe(false);
    expect(
      within(playingButton).UNSAFE_queryByType(ActivityIndicator),
    ).toBeNull();
  });

  it("requests the download cursor when iOS metadata refresh fails with an old query result", async () => {
    mockParams = { episodeId: "42", sourceType: "downloads" };
    mockDownloadState.downloads = {
      downloaded: {
        episode,
        scopeId: "scope-a",
        localPath: "file:///episode.mp3",
      },
    };
    const client = createClient();
    client.setQueryData(["podcast", "scope-a", "episode", 42], {
      ...episode,
      position_seconds: 367,
    });
    jest
      .mocked(podcastApi.getEpisode)
      .mockRejectedValueOnce(new Error("offline"));
    renderPlayer(client);
    expect(screen.getByText("Resume episode")).toBeTruthy();
    await waitFor(() =>
      expect(audioService.playEpisode).toHaveBeenCalledTimes(1),
    );
    expect(audioService.playEpisode).toHaveBeenCalledWith(
      { ...episode, audio_url: "" },
      undefined,
      "normal",
      expect.objectContaining({ entryPoint: "downloads" }),
    );
    expect(screen.queryByText("Episode unavailable")).toBeNull();
  });

  it("keeps the loaded resume player visible during later background revalidation", async () => {
    const { client } = renderPlayer();
    await screen.findByText("Resume episode");

    let resolveRefresh!: (value: PodcastEpisode) => void;
    jest.mocked(podcastApi.getEpisode).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      }),
    );
    act(() => {
      void client.refetchQueries({
        queryKey: ["podcast", "scope-a", "episode", 42],
        exact: true,
      });
    });
    await waitFor(() => expect(client.isFetching()).toBe(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByText("Resume episode")).toBeTruthy();
    expect(screen.queryByRole("progressbar", { name: "Loading" })).toBeNull();

    await act(async () => resolveRefresh(episode));
  });

  it("shows a safe exit instead of using cached progress while paused offline", () => {
    onlineManager.setOnline(false);
    const client = createClient();
    client.setQueryData(["podcast", "scope-a", "episode", 42], {
      ...episode,
      position_seconds: 10,
    });
    renderPlayer(client);

    expect(screen.getByText("Episode unavailable")).toBeTruthy();
    expect(podcastApi.getEpisode).not.toHaveBeenCalled();
    expect(audioService.playEpisode).not.toHaveBeenCalled();
    fireEvent.press(screen.getByRole("button", { name: "Go Back" }));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });

  it("rechecks stale offline state on Retry and resumes from Home without restarting the app", async () => {
    onlineManager.setOnline(false);
    renderPlayer();
    expect(screen.getByText("Episode unavailable")).toBeTruthy();
    expect(podcastApi.getEpisode).not.toHaveBeenCalled();

    jest.mocked(refreshMobileQueryConnectivity).mockImplementation(() => {
      onlineManager.setOnline(true);
    });
    fireEvent.press(screen.getByRole("button", { name: "Try Again" }));
    await screen.findByText("Resume episode");
    expect(refreshMobileQueryConnectivity).toHaveBeenCalledTimes(1);
    expect(audioService.playEpisode).toHaveBeenCalledWith(
      episode,
      undefined,
      "normal",
      undefined,
    );
  });

  it("uses a safe exit destination when a deep link has no back history", () => {
    onlineManager.setOnline(false);
    mockRouter.canGoBack.mockReturnValue(false);
    mockParams.returnTo = "/nav";
    renderPlayer();

    fireEvent.press(screen.getByRole("button", { name: "Go Back" }));
    expect(mockRouter.replace).toHaveBeenCalledWith("/nav");
  });

  it("starts the rail with Speed and Live CC and keeps List between Favorite and Download", async () => {
    mockPodcastState.currentEpisode = episode;
    renderPlayer();

    const rail = within(screen.getByTestId("normal-player-action-rail"));
    const speed = screen.getByRole("button", { name: "Playback speed 1×" });
    const list = screen.getByRole("button", {
      name: "Open current podcast list",
    });
    const clip = await rail.findByRole("button", {
      name: "Capture and transcribe the last 15 seconds",
    });
    expect(rail.getAllByRole("button").slice(0, 7)).toEqual([
      speed,
      rail.getByRole("button", { name: "Live CC" }),
      clip,
      rail.getByRole("button", { name: "Favorite podcast episode" }),
      list,
      rail.getByRole("button", { name: "Download podcast episode" }),
      rail.getByRole("button", { name: "Add podcast episode to playlist" }),
    ]);

    fireEvent.press(speed);
    expect(
      rail.getByRole("button", { name: "Increase playback speed" }),
    ).toBeVisible();
    fireEvent.press(list);
    expect(
      rail.getByRole("button", { name: "Playback speed 1×" }),
    ).not.toBeExpanded();
  });

  it("keeps the episode title separate from the pinned playback controls", async () => {
    mockPodcastState.currentEpisode = episode;
    renderPlayer();

    expect(await screen.findByText("Resume episode")).toBeTruthy();
    expect(screen.queryByText("Podcast Episode")).toBeNull();
    expect(
      within(screen.getByTestId("normal-player-footer")).getByRole("button", {
        name: "Pause podcast",
      }),
    ).toBeTruthy();
  });

  it("does not restart or seek a channel stream when fresh progress arrives late", async () => {
    mockParams = { episodeId: "42" };
    mockPodcastState.currentEpisode = { ...episode, position_seconds: 12 };
    let finish!: (value: PodcastEpisode) => void;
    jest.mocked(podcastApi.getEpisode).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const { client } = renderPlayer();
    expect(await screen.findByText("Resume episode")).toBeTruthy();
    await act(async () => finish({ ...episode, position_seconds: 78 }));
    await waitFor(() =>
      expect(
        client.getQueryState(["podcast", "scope-a", "episode", 42])?.status,
      ).toBe("success"),
    );
    expect(audioService.playEpisode).not.toHaveBeenCalled();
    expect(audioService.seek).not.toHaveBeenCalled();
    expect(audioService.pause).not.toHaveBeenCalled();
  });

  it("keeps a matching active episode visible when metadata fails", async () => {
    mockPodcastState.currentEpisode = episode;
    jest
      .mocked(podcastApi.getEpisode)
      .mockRejectedValueOnce(new Error("offline"));
    const { client } = renderPlayer();

    await waitFor(() =>
      expect(
        client.getQueryState(["podcast", "scope-a", "episode", 42])?.status,
      ).toBe("error"),
    );
    expect(screen.getByText("Resume episode")).toBeTruthy();
    expect(screen.queryByText("Episode unavailable")).toBeNull();
    expect(screen.queryByText("Audio unavailable")).toBeNull();
    expect(audioService.playEpisode).not.toHaveBeenCalled();
  });

  it.each(["Home", "Downloads"])(
    "starts the matching paused player once on %s entry without restarting on revalidation",
    async (entry) => {
      const fromDownloads = entry === "Downloads";
      if (fromDownloads) {
        mockParams = { episodeId: "42", sourceType: "downloads" };
      }
      mockPodcastState.currentEpisode = fromDownloads
        ? {
            ...episode,
            is_finished: true,
            position_seconds: episode.duration_seconds,
          }
        : episode;
      mockPodcastState.isPlaying = false;
      const { client } = renderPlayer();
      await screen.findByText("Resume episode");
      expect(audioService.resume).toHaveBeenCalledTimes(1);
      await act(async () => {
        await client.refetchQueries();
      });
      expect(audioService.resume).toHaveBeenCalledTimes(1);
      expect(audioService.playEpisode).not.toHaveBeenCalled();
    },
  );

  it("leaves an initialized player when playback was dismissed on another screen", async () => {
    mockParams = { episodeId: "42" };
    mockPodcastState.currentEpisode = episode;
    mockPodcastState.isPlaying = false;
    const view = renderPlayer();
    await screen.findByText("Resume episode");

    mockPodcastState.currentEpisode = null;
    view.rerender(
      <QueryClientProvider client={view.client}>
        <PodcastPlayerScreen />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    expect(audioService.playEpisode).not.toHaveBeenCalled();
    expect(audioService.resume).not.toHaveBeenCalled();
  });

  it("keeps the working cover through the fetched-to-active episode handoff", async () => {
    const withArtwork = {
      ...episode,
      image_url: "https://api.test/episode/42/thumb.jpg",
    };
    jest.mocked(podcastApi.getEpisode).mockResolvedValueOnce(withArtwork);
    const view = renderPlayer();
    await screen.findByText("Resume episode");
    fireEvent(screen.getByTestId("podcast-artwork-image"), "error");
    fireEvent(screen.getByTestId("podcast-artwork-image"), "load");
    const source = screen.getByTestId("podcast-artwork-image").props.source;
    expect(source.uri).toBe(withArtwork.image_url);

    mockPodcastState.currentEpisode = {
      ...withArtwork,
      feed: { image_url: "https://provider.test/feed.jpg" },
    } as PodcastEpisode;
    view.rerender(
      <QueryClientProvider client={view.client}>
        <PodcastPlayerScreen />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("podcast-artwork-image").props.source).toEqual(
      source,
    );
    expect(audioService.playEpisode).toHaveBeenCalledTimes(1);
  });

  it.each(["dismissed", "approved", "replaced", "retired", "unmounted"])(
    "only removes the same download after native confirmation (%s)",
    async (decision) => {
      const saved = {
        episode: {
          ...episode,
          image_url: "https://media.test/episode.jpg",
          feed: { image_url: "https://media.test/feed.jpg" },
        },
        scopeId: "scope-a",
        localPath: "file:///episode.mp3",
        downloadedAt: 1,
      };
      mockDownloadState.downloads = { downloaded: saved };
      jest.mocked(podcastApi.getEpisode).mockResolvedValueOnce(saved.episode);
      let resolveConfirmation!: (value: boolean) => void;
      jest.mocked(confirmNativeDialog).mockReturnValueOnce(
        new Promise((resolve) => {
          resolveConfirmation = resolve;
        }),
      );
      const view = renderPlayer();
      const remove = await screen.findByLabelText(
        "Remove downloaded podcast episode",
      );
      fireEvent.press(remove);
      fireEvent.press(remove);
      expect(confirmNativeDialog).toHaveBeenCalledTimes(1);
      expect(confirmNativeDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          role: "destructive",
          coverUri:
            "https://api.test/api/podcast/episode/42/artwork?variant=large",
          coverFallbackUris: [
            "https://media.test/episode.jpg",
            "https://media.test/feed.jpg",
          ],
          message: {
            id: "podcast:player.download.deleteMessage",
            values: { title: episode.title },
          },
        }),
      );
      expect(downloadService.deleteDownload).not.toHaveBeenCalled();
      if (decision === "replaced") {
        mockDownloadState.downloads = {
          downloaded: { ...saved, downloadedAt: 2 },
        };
      } else if (decision === "retired") {
        // Even a round trip to the same account is a different runtime.
        mockRuntime++;
      } else if (decision === "unmounted") {
        view.unmount();
        expect(
          jest.mocked(confirmNativeDialog).mock.calls[0][0].signal?.aborted,
        ).toBe(true);
      }
      await act(async () => {
        resolveConfirmation(decision !== "dismissed");
      });
      expect(downloadService.deleteDownload).toHaveBeenCalledTimes(
        decision === "approved" ? 1 : 0,
      );
      if (decision === "approved")
        expect(downloadService.deleteDownload).toHaveBeenCalledWith(42);
    },
  );

  it("keeps a scoped download playable while its metadata request is paused", async () => {
    mockDownloadState.downloads = {
      downloaded: {
        episode,
        scopeId: "scope-a",
        localPath: "file:///episode.mp3",
      },
    };
    onlineManager.setOnline(false);
    renderPlayer();

    expect(screen.getByText("Resume episode")).toBeTruthy();
    expect(audioService.playEpisode).toHaveBeenCalledWith(
      { ...episode, audio_url: "" },
      undefined,
      "normal",
      undefined,
    );
    expect(podcastApi.getEpisode).not.toHaveBeenCalled();
    expect(screen.queryByText("Audio unavailable")).toBeNull();
  });
});
