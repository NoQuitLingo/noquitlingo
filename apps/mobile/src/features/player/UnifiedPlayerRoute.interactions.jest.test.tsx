import React from "react";
import {
  FlatList,
  StyleSheet,
  type FlatListProps,
  type ListRenderItemInfo,
} from "react-native";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { useDownloadStore, useSettingsStore } from "@noquitlingo/store";
import {
  aiConsentApi,
  podcastApi,
  podcastReviewApi,
  type AiConsentRead,
  type PodcastAlignmentResponse,
} from "@noquitlingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import { createI18nRuntime, type I18nRuntime } from "@noquitlingo/i18n";
import { I18nProvider } from "@noquitlingo/i18n/react";
import { LegendList } from "@legendapp/list/react-native";

import UnifiedPlayerRoute from "../../../app/player/[sourceType]/[contentId]";
import { mobileMMKV } from "../../lib/mmkvStorage";
import * as podcastAudio from "../podcast/media3Audio";
import type { InlineAudioObservation } from "./useInlineExpoAudioPlayer";
import type { LookupItem, SegmentItem } from "./unifiedPlayerTypes";

// Keep the real route, transcript tokens/rows and seek control. The transcript
// viewport is mocked here; native destination geometry is verified on device.
void jest.requireActual<typeof import("react-native")>("react-native")
  .TouchableOpacity;

const segments = [
  "Take care when listening.",
  "Another sentence starts here.",
  "The third sentence follows.",
  "Keep practising every day.",
  "Pause and listen carefully.",
  "One more sentence is available.",
  "Far away collocations remain accessible.",
].map((text, segmentIndex) => ({
  id: `segment-${segmentIndex}`,
  text,
  segmentIndex,
  startTime: segmentIndex * 10,
  endTime: (segmentIndex + 1) * 10,
}));
const mockOpenLookup = jest.fn();
const mockCloseInspector = jest.fn();
const mockScrollToTranscriptIndex = jest.fn(async () => undefined);
const mockTranscriptLayout = {
  scrollLength: 400,
  startBuffered: 0,
  endBuffered: 6,
};
let mockSeededLookups: LookupItem[] = [];
const mockSeek = jest.fn(async () => true);
const mockResume = jest.fn(async () => true);
const mockAudiobookProgress = {
  record: null as {
    positionSeconds: number;
    conflict: { server: { positionSeconds: number } };
  } | null,
  chooseConflict: jest.fn(async () => undefined),
};
const mockParams = { sourceType: "podcast", contentId: "810" };
const mockRouter = { back: jest.fn(), replace: jest.fn(), push: jest.fn() };
let mockSubtitleCache: ClientReadCache;
let mockAlignmentOffered = true;
let subtitleChoices: AiConsentRead;

function subtitleConsent(enabled: boolean, available: boolean): AiConsentRead {
  return {
    choices: [
      {
        feature: "live_cc",
        enabled,
        disclosure_version: "fixture-subtitles",
        recipients: ["NoQuitLingo"],
        ...(available && {
          alignment_recipients: ["Alibaba Cloud"],
          alignment_enabled: enabled,
        }),
      },
    ],
  };
}
const mockLoadCollocations = jest.fn(async () => undefined);
const mockCollocationStore = {
  subscribeSentences: () => () => undefined,
  getSentencesSnapshot: () => 0,
  getCollocations: (text: string) => {
    if (text !== segments[0].text && text !== segments[6].text) return [];
    return [
      {
        text: text === segments[0].text ? "Take care" : "Far away",
        key_word: text === segments[0].text ? "care" : "away",
        start_word_idx: 0,
        end_word_idx: 1,
      },
    ];
  },
};
const mockAudio = {
  audioObservationRef: { current: null as InlineAudioObservation | null },
  audioPositionSecondsRef: { current: 3 },
  isAudioPlayingRef: { current: false },
  isAudioReady: true,
  isAudioPlaying: false,
  isAudioBuffering: false,
  audioLoadFailed: false,
  currentAudioSeconds: 3,
  totalAudioSeconds: 120,
  hasAudioPlayer: () => true,
  readPlaybackPosition: () => mockAudio.audioPositionSecondsRef.current,
  syncTranscriptPosition: jest.fn(),
  observeAudio: () => ({
    ready: mockAudio.isAudioReady,
    playing: mockAudio.isAudioPlaying,
    position: mockAudio.audioPositionSecondsRef.current,
    duration: mockAudio.totalAudioSeconds,
    speed: 1,
  }),
  pauseAudio: jest.fn(async () => true),
  resumeAudio: mockResume,
  seekAudio: mockSeek,
  audioPlaybackRate: 1,
  setAudioPlaybackRate: jest.fn(() => true),
  retryAudioLoad: jest.fn(),
  toggleAudioPlay: jest.fn(),
  canCaptureRecentAudio: true,
  snapshotRecentAudio: jest.fn(async (seconds: 15 | 30) => ({
    pcmBase64: `captured-${seconds}`,
    mediaStartSeconds: 60 - seconds,
    mediaEndSeconds: 60,
    isCurrent: () => true,
  })),
};
const mockUseInlineAudio = jest.fn((_options: unknown) => mockAudio);
let mockPersistenceScope: string | null = null;
const fixturePlaybackUrl = "https://api.test/podcast/810/audio";
const fixtureDownloadPath = "file:///podcasts/810.mp3";
const fixtureDownloadEpisode = {
  id: 810,
  guid: "episode-810",
  title: "Downloaded podcast",
  audio_url: fixturePlaybackUrl,
  transcript_status: "completed",
  duration_seconds: 120,
};
const mockContent = {
  normalizedSourceType: "podcast",
  loading: false,
  error: null,
  title: "Mobile intensive interactions",
  trackMetadata: { audio_language: "fr", content_language: "en-US" },
  segments,
  adjustedSegments: segments,
  podcastTranscriptRevision: "r1",
  playbackUrl: fixturePlaybackUrl as string | null,
  downloadedPodcastAudioPath: null as string | null,
  playbackAccessPending: false,
  playbackSessionKey: "podcast:810",
  transcriptChoices: { data: { available: false }, actions: {} },
};

jest.mock("@legendapp/list/react-native", () => {
  const { forwardRef, memo, useImperativeHandle } = jest.requireActual(
    "react",
  ) as typeof React;
  const { FlatList } = jest.requireActual(
    "react-native",
  ) as typeof import("react-native");
  // Mirror the native list's mounted-cell invalidation, not its geometry.
  const MountedRow = memo(
    function MountedRow({
      row,
      renderItem,
    }: {
      row: ListRenderItemInfo<SegmentItem>;
      renderItem: FlatListProps<SegmentItem>["renderItem"];
      extraData: unknown;
    }) {
      return renderItem?.(row) ?? null;
    },
    (left, right) =>
      left.row.item === right.row.item && left.extraData === right.extraData,
  );
  return {
    LegendList: forwardRef(function MockLegendList(
      props: FlatListProps<SegmentItem>,
      ref,
    ) {
      const { data, extraData, renderItem, testID } = props;
      useImperativeHandle(
        ref,
        () => ({
          getState: () =>
            testID === "study-basket-list"
              ? {
                  data,
                  start: 1,
                  positionAtIndex: (index: number) => index * 120,
                }
              : { ...mockTranscriptLayout, data },
          scrollToIndex: mockScrollToTranscriptIndex,
          scrollToOffset: async () => undefined,
        }),
        [data, testID],
      );
      return (
        <FlatList
          {...props}
          initialScrollIndex={undefined}
          renderItem={(row) => (
            <MountedRow
              row={row}
              renderItem={renderItem}
              extraData={extraData}
            />
          )}
        />
      );
    }),
  };
});

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => mockRouter,
  useFocusEffect: () => undefined,
  useIsFocused: () => true,
}));
jest.mock("@noquitlingo/shared/client-policy", () => ({
  ...jest.requireActual("@noquitlingo/shared/client-policy"),
  useClientCapabilities: () => ({
    features: mockAlignmentOffered
      ? {
          podcast_alignment: {
            state: "available",
            window_seconds: 15,
            max_window_seconds: 30,
          },
        }
      : {},
  }),
}));
jest.mock("@noquitlingo/shared", () => ({
  ...jest.requireActual("@noquitlingo/shared"),
  useLocalHighlights: () => ({ data: undefined }),
  useCollocationLoader: () => ({
    collocationStore: mockCollocationStore,
    loadCollocations: mockLoadCollocations,
    prefetchCollocations: jest.fn(),
  }),
  usePodcastClipPlan: () => ({
    data: { plan: null },
    actions: { load: jest.fn() },
  }),
}));
jest.mock("@noquitlingo/shared/current-activity", () => ({
  ...jest.requireActual("@noquitlingo/shared/current-activity"),
  mediaActivity: {
    lookupOpened: jest.fn(),
    unclearMarked: jest.fn(),
    segmentReplayed: jest.fn(),
    playbackRewound: jest.fn(),
    sentenceBookmarked: jest.fn(),
  },
}));
jest.mock("../settings/ExpoSettingsControls", () => {
  const { Switch } = jest.requireActual("react-native");
  return {
    ...jest.requireActual("../settings/ExpoSettingsControls"),
    ExpoSettingsSwitch: ({
      disabled,
      label,
      ...props
    }: React.ComponentProps<
      typeof import("../settings/ExpoSettingsControls").ExpoSettingsSwitch
    >) => (
      <Switch
        accessibilityLabel={label}
        accessibilityState={{ checked: props.value, disabled }}
        disabled={disabled}
        {...props}
      />
    ),
  };
});
jest.mock("./useUnifiedPlayerContent", () => ({
  useUnifiedPlayerContent: () => mockContent,
}));
jest.mock("./useUnifiedPlayerLocalState", () => ({
  useUnifiedPlayerLocalState: () => {
    const { useState } = require("react") as typeof React;
    const [lookupItems, setLookupItems] = useState(mockSeededLookups);
    const [unclearMarks, setUnclearMarks] = useState([]);
    const [studyBasket, setStudyBasket] = useState([]);
    const [bookmarkedSentences, setBookmarkedSentences] = useState([]);
    return {
      lookupItems,
      setLookupItems,
      unclearMarks,
      setUnclearMarks,
      studyBasket,
      setStudyBasket,
      bookmarkedSentences,
      setBookmarkedSentences,
    };
  },
}));
jest.mock("./useInlineExpoAudioPlayer", () => ({
  useInlineExpoAudioPlayer: (options: unknown) => mockUseInlineAudio(options),
}));
jest.mock("./useAudiobookIntensiveProgress", () => ({
  audiobookResumePosition: () => 0,
  useAudiobookIntensiveProgress: () => mockAudiobookProgress,
}));
jest.mock("./usePodcastIntensiveSessionTracking", () => ({
  usePodcastIntensiveSessionTracking: () => ({
    recordPodcastInteraction: jest.fn(),
    sessionKey: "podcast-session:fixture",
  }),
}));
jest.mock("./podcastSubtitleOffsetSessionStore", () => ({
  usePodcastSubtitleOffsetSession: () => ({
    offsetSeconds: 0,
    setOffsetSeconds: jest.fn(),
  }),
}));
jest.mock("../podcast/podcastClipUploadQueue", () => ({
  flushPendingPodcastClipUploads: jest.fn(async () => undefined),
}));
jest.mock("../../services/AudioService", () => ({
  audioService: { unload: jest.fn(async () => undefined) },
}));
jest.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => mockPersistenceScope,
}));
jest.mock("../../currentActivity/useFocusedActivitySource", () => ({
  useFocusedActivitySource: () => undefined,
}));
jest.mock("../ai-consent/useAiPermissions", () => ({
  useAiFeaturePermission: (
    feature: import("@noquitlingo/shared").AiPermissionUse,
    active: boolean,
  ) =>
    jest
      .requireActual<typeof import("@noquitlingo/shared")>(
        "@noquitlingo/shared",
      )
      .useAiFeaturePermission(
        mockSubtitleCache,
        feature,
        active,
        jest.requireActual("../ai-consent/useAiPermissions").mobilePolicy,
      ),
}));
jest.mock("../../hooks/useWordExplainer", () => ({
  useWordExplainer: () => ({
    selectedWord: null,
    openLookup: mockOpenLookup,
    closeInspector: mockCloseInspector,
    setExtraContext: jest.fn(),
  }),
}));
jest.mock("../../utils/analyticsTracker", () => ({
  trackEvent: jest.fn(),
  trackScreenView: jest.fn(),
}));
jest.mock("../../components/DictionaryModal", () => ({
  DictionaryModal: () => null,
}));
jest.mock("../../components/CachedCoverImage", () => ({
  CachedCoverImage: () => null,
}));
jest.mock("../../components/ui/NativeBottomSheet", () => {
  const { Pressable } = jest.requireActual("react-native");
  return {
    NativeBottomSheet: ({
      visible,
      onDismiss,
      children,
    }: {
      visible: boolean;
      onDismiss: () => void;
      children: React.ReactNode;
    }) =>
      visible ? (
        <>
          <Pressable testID="native-sheet-backdrop" onPress={onDismiss} />
          {children}
        </>
      ) : null,
  };
});
jest.mock("react-native-safe-area-context", () =>
  require("../../test/reactNativeSafeAreaContextMock"),
);
jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);
jest.mock("react-native-reanimated", () => {
  const runtime = require("react") as typeof React;
  const { View } = require("react-native");
  return {
    ...require("react-native-reanimated/mock"),
    __esModule: true,
    default: { View },
    cancelAnimation: () => undefined,
    useAnimatedReaction: (
      prepare: () => unknown,
      react: (value: unknown, previous: unknown) => void,
    ) => {
      const previous = runtime.useRef<unknown>(null);
      runtime.useEffect(() => {
        const value = prepare();
        react(value, previous.current);
        previous.current = value;
      });
    },
    useAnimatedStyle: (factory: () => unknown) => ({
      __animatedStyleFactory: factory,
    }),
    useSharedValue: <T,>(value: T) => runtime.useRef({ value }).current,
    withTiming: <T,>(value: T) => value,
  };
});
jest.mock("lucide-react-native", () =>
  Object.fromEntries(
    [
      "ArrowLeft",
      "ArrowRight",
      "Bookmark",
      "ChevronDown",
      "ChevronLeft",
      "ChevronRight",
      "ChevronUp",
      "CircleAlert",
      "Eye",
      "EyeOff",
      "FileWarning",
      "Flag",
      "Gauge",
      "Headphones",
      "ListChecks",
      "LocateFixed",
      "Minus",
      "MoreHorizontal",
      "Pause",
      "Play",
      "Plus",
      "RefreshCw",
      "Repeat",
      "Repeat1",
      "Scissors",
      "SkipBack",
      "SkipForward",
      "SlidersHorizontal",
      "Trash2",
      "X",
      "ScanLine",
    ].map((name) => [name, () => null]),
  ),
);

const clients: QueryClient[] = [];
const renderPlayer = async (runtime?: I18nRuntime) => {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  clients.push(client);
  const element = () => {
    const player = (
      <QueryClientProvider client={client}>
        <UnifiedPlayerRoute />
      </QueryClientProvider>
    );
    return runtime ? (
      <I18nProvider runtime={runtime}>{player}</I18nProvider>
    ) : (
      player
    );
  };
  const view = render(element());
  await act(async () => undefined);
  return {
    ...view,
    tick: async (seconds: number) => {
      mockAudio.currentAudioSeconds = seconds;
      mockAudio.audioPositionSecondsRef.current = seconds;
      view.rerender(element());
      await act(async () => undefined);
    },
  };
};

function observePodcastPlayback(positionSeconds: number, ended = false) {
  const { onPodcastPlayback } = mockUseInlineAudio.mock.calls.at(-1)![0] as {
    onPodcastPlayback: (value: InlineAudioObservation, ended: boolean) => void;
  };
  const observation = {
    sessionKey: mockContent.playbackSessionKey,
    positionSeconds,
    durationSeconds: 120,
  };
  mockAudio.audioObservationRef.current = observation;
  act(() => onPodcastPlayback(observation, ended));
}

const listeningControls = (name = "Listening controls") =>
  screen.getByRole("button", { name });

const toggleListeningControls = (name?: string) =>
  fireEvent.press(listeningControls(name));

const showTranscript = () =>
  fireEvent.press(screen.getByRole("button", { name: "Show transcript" }));

const layoutTranscript = () => {
  mockTranscriptLayout.scrollLength = 400;
  fireEvent(screen.getByTestId("intensive-transcript"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 400 } },
  });
};

const browseTranscript = () => {
  const scrollEvent = {
    nativeEvent: {
      contentOffset: { x: 0, y: 200 },
      contentSize: { width: 390, height: 800 },
      layoutMeasurement: { width: 390, height: 400 },
      velocity: { x: 0, y: 0 },
    },
  };
  const list = screen.getByTestId("intensive-transcript");
  fireEvent(list, "scrollBeginDrag", scrollEvent);
  fireEvent(list, "scrollEndDrag", scrollEvent);
  return scrollEvent;
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  mobileMMKV.clearAll();
  mockSubtitleCache = new ClientReadCache(createMemoryCacheStorage());
  mockSubtitleCache.setScope("player-subtitle-fixture");
  mockAlignmentOffered = true;
  subtitleChoices = subtitleConsent(false, true);
  jest
    .spyOn(aiConsentApi, "read")
    .mockImplementation(async () => subtitleChoices);
  mockParams.sourceType = "podcast";
  mockParams.contentId = "810";
  mockPersistenceScope = null;
  mockAudiobookProgress.record = null;
  Object.assign(mockContent, {
    normalizedSourceType: "podcast",
    trackMetadata: { audio_language: "fr", content_language: "en-US" },
    segments,
    adjustedSegments: segments,
    podcastTranscriptRevision: "r1",
    playbackUrl: fixturePlaybackUrl,
    downloadedPodcastAudioPath: null,
    playbackAccessPending: false,
  });
  mockAudio.audioObservationRef.current = null;
  mockAudio.currentAudioSeconds = 3;
  mockAudio.audioPositionSecondsRef.current = 3;
  mockAudio.totalAudioSeconds = 120;
  mockAudio.isAudioReady = true;
  mockAudio.canCaptureRecentAudio = true;
  mockAudio.isAudioPlaying = false;
  mockAudio.isAudioPlayingRef.current = false;
  useSettingsStore.setState({
    podcastWordFocusEnabled:
      useSettingsStore.getInitialState().podcastWordFocusEnabled,
    unclearMarkAutoReplayCount: 1,
    unclearMarkRevealContextOnFinalReplay: true,
    collocationDisplayLevel: "full",
  });
  mockTranscriptLayout.scrollLength = 400;
  mockSeededLookups = [];
});
afterEach(() => {
  clients.splice(0).forEach((client) => client.clear());
  mockSubtitleCache.dispose();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it("keeps the episode title without a redundant Podcast label", async () => {
  await renderPlayer();
  expect(screen.getByText("Mobile intensive interactions")).toBeVisible();
  expect(screen.queryByText(/^Podcast$/i)).toBeNull();
});

it.each([
  ["podcast", true],
  ["audiobook", false],
] as const)(
  "uses the %s listening-controls default and keeps A–B hidden",
  async (sourceType, startsExpanded) => {
    mockParams.sourceType = sourceType;
    mockContent.normalizedSourceType = sourceType;
    await renderPlayer();
    if (startsExpanded) {
      expect(listeningControls()).toBeExpanded();
    } else {
      expect(listeningControls()).not.toBeExpanded();
      expect(screen.queryByTestId("intensive-transcript-actions")).toBeNull();
      expect(screen.queryByRole("button", { name: "Set A point" })).toBeNull();
      toggleListeningControls();
    }
    const actions = within(screen.getByTestId("intensive-transcript-actions"));
    expect(actions.getAllByRole("button")).toEqual([
      screen.getByRole("button", { name: "Loop current subtitle segment" }),
      screen.getByRole("button", { name: "Show transcript" }),
      screen.getByRole("button", { name: "Back to playing sentence" }),
    ]);
    expect(screen.queryByRole("button", { name: "Set A point" })).toBeNull();
  },
);

it("remembers the last podcast listening-controls choice across episodes", async () => {
  const first = await renderPlayer();
  toggleListeningControls();
  first.unmount();

  mockParams.contentId = "811";
  const second = await renderPlayer();
  expect(listeningControls()).not.toBeExpanded();
  expect(screen.queryByRole("button", { name: "Show transcript" })).toBeNull();
  toggleListeningControls();
  second.unmount();

  mockParams.contentId = "812";
  await renderPlayer();
  expect(listeningControls()).toBeExpanded();
  expect(screen.getByRole("button", { name: "Show transcript" })).toBeVisible();
});

it("dismisses Session Tools on an outside tap without clearing a replay choice", async () => {
  await renderPlayer();
  const toolsButton = () =>
    screen.getByRole("button", { name: "Session tools" });
  const replayChoice = () =>
    screen.getByRole("button", { name: "Replay 3 total plays" });

  fireEvent.press(toolsButton());
  fireEvent.press(replayChoice());
  expect(replayChoice().props.accessibilityState.selected).toBe(true);

  // The native dismissal surface is outside the modal accessibility tree.
  fireEvent.press(
    screen.getByTestId("native-sheet-backdrop", {
      includeHiddenElements: true,
    }),
  );
  expect(screen.queryByTestId("player-session-tools-panel")).toBeNull();
  expect(toolsButton().props.accessibilityState.expanded).toBe(false);

  fireEvent.press(toolsButton());
  expect(replayChoice().props.accessibilityState.selected).toBe(true);
});

it("keeps multiple manually revealed rows visible through time/navigation and resets only on visibility or episode changes", async () => {
  const player = await renderPlayer();
  fireEvent.press(
    screen.getAllByRole("button", { name: "Masked transcript sentence" })[0],
  );
  await act(async () => {
    jest.advanceTimersByTime(10_000);
  });
  await player.tick(15);
  expect(screen.getByText("listening")).toBeVisible();
  expect(screen.getByText("0s")).toBeVisible();
  fireEvent.press(
    screen.getAllByRole("button", { name: "Masked transcript sentence" })[0],
  );
  expect(screen.getByText("Another")).toBeVisible();
  expect(screen.getByText("listening")).toBeVisible();

  showTranscript();
  expect(screen.getByText("third")).toBeVisible();
  fireEvent.press(screen.getByRole("button", { name: "Mask transcript" }));
  expect(screen.queryByText("third")).toBeNull();
  expect(screen.queryByText("listening")).toBeNull();
  fireEvent.press(
    screen.getAllByRole("button", { name: "Masked transcript sentence" })[0],
  );
  mockParams.contentId = "811";
  await player.tick(3);
  expect(screen.queryByText("listening")).toBeNull();
});

it("shows disabled podcast actions until resume finds a sentence", async () => {
  mockPersistenceScope = "account-a";
  jest
    .spyOn(podcastAudio, "isPodcastClipExportAvailable")
    .mockReturnValue(true);
  jest.spyOn(podcastReviewApi, "getEvidence").mockResolvedValue([]);
  const transcript = [{ ...segments[0], startTime: 1 }, ...segments.slice(1)];
  Object.assign(mockContent, {
    segments: transcript,
    adjustedSegments: transcript,
    playbackUrl: fixtureDownloadPath,
    downloadedPodcastAudioPath: fixtureDownloadPath,
  });
  mockAudio.isAudioReady = false;
  mockAudio.currentAudioSeconds = 0;
  mockAudio.audioPositionSecondsRef.current = 0;

  const player = await renderPlayer();
  const rail = within(screen.getByTestId("intensive-player-action-rail"));
  const names = [
    "Mark unclear",
    "Save current sentence",
    "Clip current moment",
  ];
  for (const name of names) {
    const button = rail.getByRole("button", { name });
    expect(button).toBeVisible();
    expect(button).toBeDisabled();
  }
  expect(rail.getByRole("button", { name: "Playback speed 1×" })).toBeVisible();

  mockAudio.isAudioReady = true;
  await player.tick(15);
  for (const name of names) {
    expect(rail.getByRole("button", { name })).toBeEnabled();
  }
});

it("marks a podcast Clip on iOS only with a download and a native exporter", async () => {
  mockPersistenceScope = "account-a";
  const exporter = jest
    .spyOn(podcastAudio, "isPodcastClipExportAvailable")
    .mockReturnValue(true);
  jest.spyOn(podcastReviewApi, "getEvidence").mockResolvedValue([]);
  const mark = jest
    .spyOn(podcastReviewApi, "putEvidence")
    .mockImplementation(async (_, input) => ({
      ...input,
      id: 1,
      episode_id: 810,
    }));
  const player = await renderPlayer();
  const clip = { name: "Clip current moment" };
  expect(screen.queryByRole("button", clip)).toBeNull();

  mockContent.downloadedPodcastAudioPath = fixtureDownloadPath;
  exporter.mockReturnValue(false);
  await player.tick(4);
  expect(screen.queryByRole("button", clip)).toBeNull();

  exporter.mockReturnValue(true);
  await player.tick(12);
  await act(async () => fireEvent.press(screen.getByRole("button", clip)));
  expect(mark).toHaveBeenCalledWith(
    810,
    expect.objectContaining({
      kind: "manual_clip",
      sentence_index: 1,
      metadata: { input_mode: "intensive_listening", client: "ios" },
    }),
  );
  expect(
    screen.getByRole("button", { name: "Remove current Clip" }),
  ).toBeVisible();
});

it("ignores a late marker rollback after leaving and returning to a subtitle track", async () => {
  mockPersistenceScope = "account-a";
  mockContent.downloadedPodcastAudioPath = fixtureDownloadPath;
  jest
    .spyOn(podcastAudio, "isPodcastClipExportAvailable")
    .mockReturnValue(true);
  jest.spyOn(podcastReviewApi, "getEvidence").mockResolvedValue([]);
  let rejectFirst!: (reason: Error) => void;
  const put = jest
    .spyOn(podcastReviewApi, "putEvidence")
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectFirst = reject;
        }),
    )
    .mockImplementation(async (_, input) => ({
      ...input,
      id: 2,
      episode_id: 810,
    }));
  const player = await renderPlayer();
  const add = () =>
    fireEvent.press(
      screen.getByRole("button", { name: "Clip current moment" }),
    );
  await act(async () => add());
  mockContent.podcastTranscriptRevision = "r2";
  await player.tick(4);
  mockContent.podcastTranscriptRevision = "r1";
  await player.tick(5);
  await act(async () => add());
  expect(put).toHaveBeenCalledTimes(2);
  await act(async () => rejectFirst(new Error("stale write")));
  expect(
    screen.getByRole("button", { name: "Remove current Clip" }),
  ).toBeVisible();
});

it("retains completion and the full download duration on immediate exit, then saves a partial replay", async () => {
  const store = useDownloadStore.getState();
  const downloads = store.downloads;
  mockPersistenceScope = "account-a";
  store.addDownload(
    fixtureDownloadEpisode,
    fixtureDownloadPath,
    1024,
    mockPersistenceScope,
  );
  mockContent.downloadedPodcastAudioPath = fixtureDownloadPath;
  mockContent.playbackUrl = fixtureDownloadPath;
  const download = () =>
    useDownloadStore.getState().downloads["account-a:810"].episode;
  try {
    const player = await renderPlayer();
    mockAudio.isAudioPlaying = true;
    await player.tick(116);
    observePodcastPlayback(116);
    expect(download().is_finished).toBe(true);
    observePodcastPlayback(0, true);
    player.unmount();
    expect(download()).toMatchObject({
      is_finished: true,
      position_seconds: 120,
      progress_percent: 100,
    });

    const replay = await renderPlayer();
    await replay.tick(12);
    observePodcastPlayback(12);
    replay.unmount();
    expect(download()).toMatchObject({
      is_finished: true,
      position_seconds: 12,
      progress_percent: 10,
    });
  } finally {
    useDownloadStore.setState({ downloads });
  }
});

it.each([
  { exitAction: "pause first", savedPosition: 0 },
  { exitAction: "go back while playing", savedPosition: 65 },
])(
  "resumes a downloaded podcast at the last position when I $exitAction",
  async ({ exitAction, savedPosition }) => {
    const store = useDownloadStore.getState();
    const downloads = store.downloads;
    const episode = {
      ...fixtureDownloadEpisode,
      position_seconds: savedPosition,
      is_finished: savedPosition > 0,
    };
    mockPersistenceScope = "account-a";
    store.addDownload(episode, fixtureDownloadPath, 1024, mockPersistenceScope);
    store.addDownload(
      { ...episode, position_seconds: 90 },
      fixtureDownloadPath,
      1024,
      "account-b",
    );
    mockContent.downloadedPodcastAudioPath = fixtureDownloadPath;
    mockContent.playbackUrl = fixtureDownloadPath;

    try {
      const player = await renderPlayer();
      expect(mockUseInlineAudio).toHaveBeenLastCalledWith(
        expect.objectContaining({ initialPositionSeconds: savedPosition }),
      );
      showTranscript();
      fireEvent.press(screen.getAllByTestId("transcript-start-time")[4]);
      await act(async () => jest.advanceTimersByTime(20));
      expect(mockSeek).toHaveBeenCalledWith(40);
      fireEvent.press(screen.getByRole("button", { name: "Play audio" }));
      mockAudio.isAudioPlaying = true;
      mockAudio.isAudioPlayingRef.current = true;
      await player.tick(43.25);
      observePodcastPlayback(43.25);
      // The seek thumb alone is not an acknowledged playback observation.
      mockAudio.audioObservationRef.current = {
        ...mockAudio.audioObservationRef.current!,
        positionSeconds: 119,
      };
      if (exitAction === "pause first") {
        fireEvent.press(screen.getByRole("button", { name: "Pause audio" }));
        mockAudio.isAudioPlaying = false;
        mockAudio.isAudioPlayingRef.current = false;
        await player.tick(43.25);
      }
      fireEvent.press(screen.getByRole("button", { name: /^Back$/ }));
      expect(mockRouter.back).toHaveBeenCalledTimes(1);
      player.unmount();

      mockAudio.isAudioPlaying = false;
      mockAudio.isAudioPlayingRef.current = false;
      mockAudio.audioObservationRef.current = null;
      const reopened = await renderPlayer();
      expect(mockUseInlineAudio).toHaveBeenLastCalledWith(
        expect.objectContaining({ initialPositionSeconds: 43.25 }),
      );
      expect(
        useDownloadStore.getState().downloads["account-b:810"].episode
          .position_seconds,
      ).toBe(90);
      reopened.unmount();
    } finally {
      useDownloadStore.setState({ downloads });
    }
  },
);

it("shows a busy Play control, not an unavailable message, while the media URL resolves", async () => {
  mockContent.playbackUrl = null;
  mockContent.playbackAccessPending = true;
  const player = await renderPlayer();
  const play = () => screen.getByRole("button", { name: "Play audio" });
  expect(screen.getByTestId("intensive-transcript")).toBeVisible();
  expect(play().props.accessibilityState).toMatchObject({
    busy: true,
    disabled: true,
  });
  expect(screen.queryByText(/Audio isn't available in this player/)).toBeNull();
  expect(
    screen.getByRole("button", { name: "Skip forward 15 seconds" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Loop current subtitle segment" }),
  ).toBeDisabled();
  fireEvent.press(play());
  expect(mockAudio.toggleAudioPlay).not.toHaveBeenCalled();

  mockContent.playbackUrl = fixturePlaybackUrl;
  mockContent.playbackAccessPending = false;
  await player.tick(0);
  expect(play()).toBeEnabled();
  expect(play().props.accessibilityState.busy).toBe(false);
  fireEvent.press(play());
  expect(mockAudio.toggleAudioPlay).toHaveBeenCalledTimes(1);
});

it("keeps icon-only Loop selected when the listening controls fold", async () => {
  const runtime = await createI18nRuntime({ locale: "zh-CN" });
  await renderPlayer(runtime);
  const loop = () => screen.getByRole("button", { name: "循环当前字幕片段" });
  expect(within(loop()).queryByText("循环")).toBeNull();
  expect(loop()).not.toBeSelected();

  await act(async () => fireEvent.press(loop()));
  expect(loop()).toBeSelected();
  toggleListeningControls("听力控制");
  expect(screen.queryByRole("button", { name: "循环当前字幕片段" })).toBeNull();
  toggleListeningControls("听力控制");
  expect(loop()).toBeSelected();
  expect(screen.queryByText(/^循环：/)).toBeNull();
  await act(async () => fireEvent.press(loop()));
  expect(loop()).not.toBeSelected();
});

it.each(["podcast", "audiobook"])(
  "uses the same transport controls in %s Intensive Listening without changing skip behavior",
  async (sourceType) => {
    mockParams.sourceType = sourceType;
    mockContent.normalizedSourceType = sourceType;
    const player = await renderPlayer();
    await player.tick(30);

    const back = screen.getByRole("button", { name: "Skip back 15 seconds" });
    const play = screen.getByRole("button", { name: "Play audio" });
    const forward = screen.getByRole("button", {
      name: "Skip forward 15 seconds",
    });
    expect(play).toHaveStyle({ width: 80, height: 80 });
    for (const button of [back, forward]) {
      expect(button).toHaveStyle({ width: 56, height: 56 });
      expect(
        StyleSheet.flatten(button.props.style).borderWidth,
      ).toBeUndefined();
    }
    await act(async () => fireEvent.press(back));
    expect(mockSeek).toHaveBeenLastCalledWith(15);
    await act(async () => fireEvent.press(forward));
    expect(mockSeek).toHaveBeenLastCalledWith(45);
  },
);

it("keeps audiobook playback and transcription available without a line-selection prompt", async () => {
  mockParams.sourceType = "audiobook";
  Object.assign(mockContent, {
    normalizedSourceType: "audiobook",
    segments: [],
    adjustedSegments: [],
  });
  await renderPlayer();

  expect(screen.getByRole("button", { name: "Transcribe" })).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Listening controls" }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Play audio" })).toBeVisible();
  expect(screen.queryByText("Select a transcript line to focus.")).toBeNull();
});

it("offers audiobook Save only after revealing the active sentence", async () => {
  mockParams.sourceType = "audiobook";
  Object.assign(mockContent, { normalizedSourceType: "audiobook" });
  const player = await renderPlayer();
  await player.tick(3);
  expect(screen.getByTestId("intensive-transcript")).toBeVisible();
  expect(screen.queryByText(/^now playing$/i)).toBeNull();
  const save = { name: "Save current sentence" };
  expect(screen.queryByRole("button", save)).toBeNull();
  fireEvent.press(
    screen.getAllByRole("button", { name: "Masked transcript sentence" })[0],
  );
  expect(screen.getByRole("button", save)).toBeVisible();
  await player.tick(15);
  expect(screen.queryByRole("button", save)).toBeNull();
});

it("adjusts audiobook Intensive speed independently of the podcast preference", async () => {
  mockParams.sourceType = "audiobook";
  mockContent.normalizedSourceType = "audiobook";
  const podcastSpeed = useSettingsStore.getState().podcastSpeed;
  await renderPlayer();
  const rail = within(screen.getByTestId("intensive-player-action-rail"));
  fireEvent.press(rail.getByRole("button", { name: "Playback speed 1×" }));
  fireEvent.press(
    screen.getByRole("button", { name: "Increase playback speed" }),
  );
  expect(mockAudio.setAudioPlaybackRate).toHaveBeenCalledWith(1.1);
  expect(useSettingsStore.getState().podcastSpeed).toBe(podcastSpeed);
});

it("keeps audiobook playback available without presenting or resolving a progress conflict", async () => {
  mockParams.sourceType = "audiobook";
  Object.assign(mockContent, { normalizedSourceType: "audiobook" });
  const player = await renderPlayer();

  // Publish the conflict after the player is ready, as a checkpoint would.
  mockAudiobookProgress.record = {
    positionSeconds: 25,
    conflict: { server: { positionSeconds: 65 } },
  };
  await player.tick(3);

  expect(screen.getByText("Mobile intensive interactions")).toBeVisible();
  expect(screen.queryByText("Playback position needs your choice")).toBeNull();
  expect(
    screen.queryAllByRole("button", {
      name: /^Use (device|synced) position\b/,
    }),
  ).toHaveLength(0);
  fireEvent.press(screen.getByRole("button", { name: "Play audio" }));
  expect(mockAudio.toggleAudioPlay).toHaveBeenCalledTimes(1);
  expect(mockAudiobookProgress.chooseConflict).not.toHaveBeenCalled();
  expect(mockSeek).not.toHaveBeenCalled();
});

it("toggles replay and final context without removing the count choices", async () => {
  await renderPlayer();
  const tools = screen.getByRole("button", { name: "Session tools" });
  expect(tools.props.accessibilityState.expanded).toBe(false);
  fireEvent.press(tools);
  // The trigger is hidden from accessibility while the modal sheet is open.
  expect(
    screen.getByTestId("player-session-tools-toggle", {
      includeHiddenElements: true,
    }).props.accessibilityState.expanded,
  ).toBe(true);

  const replay = () => screen.getByLabelText("Replay after Mark");
  const reveal = () => screen.getByLabelText("Reveal context on final replay");

  fireEvent(replay(), "valueChange", false);
  expect(replay().props.value).toBe(false);
  expect(reveal()).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Replay 5 total plays" }),
  ).toBeVisible();

  fireEvent(replay(), "valueChange", true);
  expect(reveal()).toBeEnabled();
  const selectedCount = screen.getByRole("button", {
    name: "Replay 2 total plays",
    selected: true,
  });
  const nextCount = screen.getByRole("button", {
    name: "Replay 5 total plays",
    selected: false,
  });
  expect(StyleSheet.flatten(selectedCount.props.style)).toEqual(
    StyleSheet.flatten(nextCount.props.style),
  );
  const selectedInk = StyleSheet.flatten(
    screen.getByText("×2").props.style,
  ).color;
  expect(screen.getByText("×5")).not.toHaveStyle({ color: selectedInk });
  fireEvent.press(nextCount);
  expect(
    screen.getByRole("button", {
      name: "Replay 5 total plays",
      selected: true,
    }),
  ).toBeVisible();
  expect(screen.getByText("×5")).toHaveStyle({ color: selectedInk });
  fireEvent(reveal(), "valueChange", false);
  expect(reveal().props.value).toBe(false);
});

it("offers alignment before the first permission decision", async () => {
  subtitleChoices = subtitleConsent(false, true);
  await renderPlayer();
  fireEvent.press(screen.getByRole("button", { name: "Session tools" }));
  expect(
    await screen.findByRole("button", { name: "Align subtitles" }),
  ).toBeEnabled();
});

it.each([
  {
    reason: "no service",
    optedIn: true,
    route: true,
    capture: true,
    offered: false,
  },
  { reason: "no playback capture", optedIn: true, route: true, capture: false },
])(
  "keeps only manual offset controls when $reason",
  async ({ optedIn, route, capture, offered = true }) => {
    mockAlignmentOffered = offered;
    subtitleChoices = subtitleConsent(optedIn, route);
    mockAudio.canCaptureRecentAudio = capture;
    await renderPlayer();
    fireEvent.press(screen.getByRole("button", { name: "Session tools" }));
    expect(
      screen.queryByRole("button", { name: "Align subtitles" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Decrease subtitle offset" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Increase subtitle offset" }),
    ).toBeEnabled();
  },
);

it("aligns on the first tap with saved Live CC consent and keeps the offset adjustable", async () => {
  subtitleChoices = subtitleConsent(true, true);
  const update = jest
    .spyOn(aiConsentApi, "update")
    .mockResolvedValue(subtitleChoices);
  let finish!: (value: PodcastAlignmentResponse) => void;
  const post = jest.spyOn(podcastApi, "alignTranscript").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const streaming = await renderPlayer();
  fireEvent.press(screen.getByRole("button", { name: "Session tools" }));
  for (const description of [
    "Count is total plays, not extra repeats.",
    "Only the latest replay window is unmasked.",
    "Fine-tune transcript timing.",
  ]) {
    expect(screen.queryByText(description)).toBeNull();
  }
  const align = await screen.findByRole("button", { name: "Align subtitles" });
  expect(mockAudio.snapshotRecentAudio).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.press(align);
  });
  expect(update).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0][1].pcm_base64).toBe("captured-15");
  expect(
    screen.getByRole("button", { name: "Align subtitles" }),
  ).toBeDisabled();
  await act(async () =>
    finish({
      status: "matched",
      transcript_revision: "r1",
      offset_seconds: 37,
      media_start_seconds: 45,
      media_end_seconds: 60,
    }),
  );
  expect(screen.getByText("+37.0s")).toBeVisible();
  fireEvent.press(
    screen.getByRole("button", { name: "Decrease subtitle offset" }),
  );
  expect(screen.getByText("+36.9s")).toBeVisible();

  streaming.unmount();
  await renderPlayer();
  fireEvent.press(screen.getByRole("button", { name: "Session tools" }));
  expect(screen.getByText("+0.0s")).toBeVisible();
});

it("restores a downloaded alignment from device storage only for the matching transcript and persists Reset", async () => {
  const { downloads, addDownload } = useDownloadStore.getState();
  const { persist } = useDownloadStore;
  const { storage } = persist.getOptions();
  const wasOnline = onlineManager.isOnline();
  let savedOnDevice: string | null = null;
  persist.setOptions({
    storage: {
      getItem: () =>
        savedOnDevice === null ? null : JSON.parse(savedOnDevice),
      setItem: (_name, value) => {
        savedOnDevice = JSON.stringify(value);
      },
      removeItem: () => {
        savedOnDevice = null;
      },
    },
  });
  const restoreDeviceDownloads = async () => {
    const diskSnapshot = savedOnDevice;
    useDownloadStore.setState({ downloads: {} });
    savedOnDevice = diskSnapshot;
    await persist.rehydrate();
  };
  const openTools = () =>
    fireEvent.press(screen.getByRole("button", { name: "Session tools" }));

  mockPersistenceScope = "account-a";
  mockContent.downloadedPodcastAudioPath = fixtureDownloadPath;
  mockContent.playbackUrl = fixtureDownloadPath;
  subtitleChoices = subtitleConsent(true, true);
  const align = jest.spyOn(podcastApi, "alignTranscript").mockResolvedValue({
    status: "matched",
    transcript_revision: "r1",
    offset_seconds: 37,
    media_start_seconds: 45,
    media_end_seconds: 60,
  });

  try {
    addDownload(
      fixtureDownloadEpisode,
      fixtureDownloadPath,
      1024,
      mockPersistenceScope,
    );
    addDownload(fixtureDownloadEpisode, fixtureDownloadPath, 1024, "account-b");

    const first = await renderPlayer();
    openTools();
    const button = await screen.findByRole("button", {
      name: "Align subtitles",
    });
    await act(async () => fireEvent.press(button));
    expect(screen.getByText("+37.0s")).toBeVisible();
    fireEvent.press(
      screen.getByRole("button", { name: "Decrease subtitle offset" }),
    );
    first.unmount();

    await restoreDeviceDownloads();
    onlineManager.setOnline(false);
    const reopened = await renderPlayer();
    openTools();
    expect(screen.getByText("+36.9s")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Align subtitles" }),
    ).toBeNull();

    mockPersistenceScope = "account-b";
    await reopened.tick(3);
    expect(screen.getByText("+0.0s")).toBeVisible();

    mockPersistenceScope = "account-a";
    mockContent.podcastTranscriptRevision = "r2";
    await reopened.tick(3);
    expect(screen.getByText("+0.0s")).toBeVisible();
    fireEvent.press(
      screen.getByRole("button", { name: "Reset subtitle offset" }),
    );
    reopened.unmount();

    mockContent.podcastTranscriptRevision = "r1";
    await restoreDeviceDownloads();
    const afterReset = await renderPlayer();
    openTools();
    expect(screen.getByText("+0.0s")).toBeVisible();
    expect(align).toHaveBeenCalledTimes(1);
    afterReset.unmount();
  } finally {
    persist.setOptions({ storage });
    await act(async () => {
      useDownloadStore.setState({ downloads });
      onlineManager.setOnline(wasOnline);
    });
  }
});

const getUnderlinedTokens = () =>
  screen.root.findAll(
    (token) =>
      typeof token.type === "string" &&
      StyleSheet.flatten(token.props.style)?.borderBottomWidth === 1.5,
  );

it("underlines collocations in the visible downloaded transcript without starting playback", async () => {
  const previousSegments = mockContent.adjustedSegments;
  const previousPlaybackUrl = mockContent.playbackUrl;
  const delayedSegments = segments.map((segment) => ({
    ...segment,
    startTime: segment.startTime + 2,
    endTime: segment.endTime + 2,
  }));
  mockContent.adjustedSegments = delayedSegments;
  mockContent.playbackUrl = "file:///podcasts/810.mp3";
  mockAudio.currentAudioSeconds = 0;
  mockAudio.audioPositionSecondsRef.current = 0;

  const isUnderlined = (word: string) =>
    getUnderlinedTokens().some((token) => within(token).queryByText(word));

  try {
    await renderPlayer();
    showTranscript();
    expect(screen.getByText("Take")).toBeVisible();
    expect(isUnderlined("Take")).toBe(true);

    const list = screen
      .UNSAFE_getAllByType(FlatList)
      .find((item) => item.props.testID === "intensive-transcript")!;
    const farRow = {
      item: delayedSegments[6],
      key: delayedSegments[6].id,
      index: 6,
      isViewable: true,
    };
    const scrollEvent = browseTranscript();
    act(() => {
      list.props.onViewableItemsChanged({
        viewableItems: [farRow],
        changed: [farRow],
      });
    });
    const transcript = screen.getByTestId("intensive-transcript");
    fireEvent(transcript, "momentumScrollBegin", scrollEvent);
    fireEvent(transcript, "momentumScrollEnd", scrollEvent);
    await act(async () => jest.advanceTimersByTime(200));
    expect(isUnderlined("Far")).toBe(true);
    expect(isUnderlined("Take")).toBe(false);
    expect(mockAudio.toggleAudioPlay).not.toHaveBeenCalled();
    expect(mockSeek).not.toHaveBeenCalled();
  } finally {
    mockContent.adjustedSegments = previousSegments;
    mockContent.playbackUrl = previousPlaybackUrl;
  }
});

it("retires old subtitle lookups on an unsupported track without seeking or pausing playback", async () => {
  const player = await renderPlayer();
  showTranscript();
  expect(screen.getByText("Take")).toBeVisible();
  mockContent.trackMetadata = { audio_language: "fr", content_language: "fr" };
  mockContent.podcastTranscriptRevision = "r2";
  await player.tick(4);
  expect(mockCloseInspector).toHaveBeenCalled();
  expect(screen.queryByText("Take")).toBeNull();
  expect(screen.getByText(segments[0].text)).toBeVisible();
  expect(getUnderlinedTokens()).toHaveLength(0);
  expect(mockAudio.toggleAudioPlay).not.toHaveBeenCalled();
  expect(mockSeek).not.toHaveBeenCalled();
});

it("follows short words in a revealed collocation without replacing the lookup or scrolling the list", async () => {
  const timed = [
    {
      ...segments[0],
      timedSpans: [
        { text_start: 0, text_end: 4, start_ms: 3000, end_ms: 3090 },
        { text_start: 5, text_end: 9, start_ms: 3100, end_ms: 3250 },
      ],
    },
    ...segments.slice(1),
  ];
  mockContent.segments = mockContent.adjustedSegments = timed;
  mockAudio.isAudioPlaying = true;
  await renderPlayer();
  fireEvent.press(screen.getByRole("button", { name: "Session tools" }));
  const highlight = screen.getByLabelText("Highlight spoken words");
  expect(highlight.props.value).toBe(false);
  fireEvent(highlight, "valueChange", true);
  expect(useSettingsStore.getState().podcastWordFocusEnabled).toBe(true);
  fireEvent.press(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByText("Take")).toBeNull();
  fireEvent.press(
    screen.getAllByRole("button", { name: "Masked transcript sentence" })[0],
  );
  const ink = (word: string) =>
    StyleSheet.flatten(screen.getByText(word).props.style)?.color;
  const spoken = ink("Take");
  const quiet = ink("care");
  expect(spoken).toBeDefined();
  expect(quiet).not.toBe(spoken);
  const original = screen.getByText("care");
  mockScrollToTranscriptIndex.mockClear();
  mockAudio.audioPositionSecondsRef.current = 3.12;
  await act(async () => {
    jest.advanceTimersByTime(100);
  });
  expect(ink("Take")).toBe(quiet);
  expect(ink("care")).toBe(spoken);
  expect(screen.getByText("care")).toBe(original);
  expect(mockScrollToTranscriptIndex).not.toHaveBeenCalled();
  fireEvent.press(original, { stopPropagation: jest.fn() });
  expect(mockOpenLookup).toHaveBeenCalledWith(
    expect.objectContaining({ text: "take care", keyWord: "care" }),
  );
  expect(mockSeek).not.toHaveBeenCalled();
});

it("joins collocation underline edges across words and spaces in the real transcript renderer", async () => {
  await renderPlayer();
  showTranscript();

  const underlinedTokens = getUnderlinedTokens();
  const firstWord = underlinedTokens.find((token) =>
    within(token).queryByText("Take"),
  )!;
  const lastWord = underlinedTokens.find((token) =>
    within(token).queryByText("care"),
  )!;
  expect(StyleSheet.flatten(firstWord.props.style)).toMatchObject({
    borderBottomRightRadius: 0,
  });
  const spacer = underlinedTokens[underlinedTokens.indexOf(firstWord) + 1];
  expect(StyleSheet.flatten(spacer.props.style)).toMatchObject({
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    marginLeft: -1,
    paddingHorizontal: 0,
  });
  expect(StyleSheet.flatten(lastWord.props.style)).toMatchObject({
    borderBottomLeftRadius: 0,
    marginLeft: -1,
  });
});

it("allows word/collocation lookup in inactive revealed rows, including outside the preview window, without seeking or resuming follow", async () => {
  const player = await renderPlayer();
  browseTranscript();
  const scroll = mockScrollToTranscriptIndex;
  scroll.mockClear();
  expect(screen.queryByText("Far")).toBeNull();
  const hidden = screen.getAllByRole("button", {
    name: "Masked transcript sentence",
  });
  fireEvent.press(hidden[0]);
  fireEvent.press(hidden[6]);
  fireEvent.press(screen.getByText("listening"), {
    stopPropagation: jest.fn(),
  });
  fireEvent.press(screen.getByText("Far"), { stopPropagation: jest.fn() });
  expect(mockOpenLookup).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      text: "listening",
      source: expect.objectContaining({
        content_language: "en-US",
        learning_language: "en",
        contentRevision: "r1",
      }),
      location: expect.objectContaining({ segmentIndex: 0 }),
    }),
  );
  expect(mockOpenLookup).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      text: "far away",
      keyWord: "away",
      location: expect.objectContaining({ segmentIndex: 6 }),
    }),
  );
  expect(mockSeek).not.toHaveBeenCalled();
  await act(async () => jest.advanceTimersByTime(3_000));
  await player.tick(15);
  expect(scroll).not.toHaveBeenCalled();
});

it("reveals replay text and timestamps together and resumes follow when Mark starts the final play after browsing", async () => {
  const player = await renderPlayer();
  browseTranscript();
  const scroll = mockScrollToTranscriptIndex;
  scroll.mockClear();
  expect(screen.queryByText("0s")).toBeNull();
  await act(async () => {
    fireEvent.press(screen.getByRole("button", { name: "Mark unclear" }));
  });
  expect(mockSeek).toHaveBeenCalledWith(0, "replay");
  expect(mockResume).toHaveBeenCalled();
  expect(screen.queryByText(/Replay \d+ of \d+|context revealed/i)).toBeNull();
  expect(screen.getByText("0s")).toBeVisible();
  expect(screen.getByText("10s")).toBeVisible();
  expect(screen.getByText("listening")).toBeVisible();
  expect(scroll).toHaveBeenLastCalledWith({
    index: 0,
    animated: true,
    viewPosition: 0.35,
  });
  scroll.mockClear();
  await player.tick(15);
  expect(scroll).toHaveBeenLastCalledWith({
    index: 1,
    animated: true,
    viewPosition: 0.35,
  });
});

it.each([0, 1])(
  "centers sentence %i and resumes follow when selected after manual browsing",
  async (targetIndex) => {
    mockAudio.isAudioPlaying = true;
    mockAudio.isAudioPlayingRef.current = true;
    const player = await renderPlayer();
    showTranscript();
    browseTranscript();
    const scroll = mockScrollToTranscriptIndex;
    scroll.mockClear();
    fireEvent.press(
      screen.getAllByTestId("transcript-start-time")[targetIndex],
    );
    await act(async () => jest.advanceTimersByTime(20));
    expect(mockSeek).toHaveBeenCalledWith(targetIndex * 10);
    expect(scroll).toHaveBeenLastCalledWith({
      index: targetIndex,
      animated: true,
      viewPosition: 0.35,
    });

    await player.tick(targetIndex * 10 + 1);
    scroll.mockClear();
    await player.tick((targetIndex + 1) * 10 + 1);
    expect(scroll).toHaveBeenLastCalledWith({
      index: targetIndex + 1,
      animated: true,
      viewPosition: 0.35,
    });
    browseTranscript();
    scroll.mockClear();
    await player.tick((targetIndex + 2) * 10 + 1);
    expect(scroll).not.toHaveBeenCalled();
  },
);

it.each(["lookup", "saved sentence"])(
  "resumes follow when jumping from a Study Basket %s after browsing",
  async (kind) => {
    const player = await renderPlayer();
    if (kind === "lookup") {
      fireEvent.press(
        screen.getAllByRole("button", {
          name: "Masked transcript sentence",
        })[0],
      );
      fireEvent.press(screen.getByText("listening"), {
        stopPropagation: jest.fn(),
      });
    } else {
      fireEvent.press(
        screen.getByRole("button", { name: "Save current sentence" }),
      );
    }
    browseTranscript();
    const scroll = mockScrollToTranscriptIndex;
    scroll.mockClear();
    fireEvent.press(screen.getByRole("button", { name: "Open Study Log" }));
    await act(async () => {
      fireEvent.press(
        screen.getByRole("button", {
          name:
            kind === "lookup"
              ? "Open lookup listening"
              : `Open saved sentence ${segments[0].text}`,
        }),
      );
    });
    expect(mockSeek).toHaveBeenCalledWith(0);
    expect(scroll).toHaveBeenLastCalledWith({
      index: 0,
      animated: true,
      viewPosition: 0.35,
    });
    scroll.mockClear();
    await player.tick(15);
    expect(scroll).toHaveBeenLastCalledWith({
      index: 1,
      animated: true,
      viewPosition: 0.35,
    });
  },
);

it("restores the basket tab, scroll position and selected mark after closing and reopening", async () => {
  useSettingsStore.setState({ unclearMarkAutoReplayCount: 0 });
  const player = await renderPlayer();
  fireEvent.press(
    screen.getByRole("button", { name: "Save current sentence" }),
  );
  for (const seconds of [3, 15, 25, 35]) {
    await player.tick(seconds);
    fireEvent.press(screen.getByRole("button", { name: "Mark unclear" }));
  }
  fireEvent.press(screen.getByRole("button", { name: "Open Study Log" }));
  fireEvent.press(screen.getByRole("tab", { name: "Unclear Marks (4)" }));
  const list = screen.getByTestId("study-basket-list");
  const basketProps = () =>
    screen
      .UNSAFE_getAllByType(LegendList)
      .find((candidate) => candidate.props.testID === "study-basket-list")!
      .props;
  const scrollEvent = {
    nativeEvent: {
      contentOffset: { x: 0, y: 220 },
      contentSize: { width: 390, height: 900 },
      layoutMeasurement: { width: 390, height: 300 },
    },
  };
  act(() => basketProps().onMetricsChange({ headerSize: 76 }));
  fireEvent.scroll(list, scrollEvent);
  await act(async () => {
    fireEvent.press(
      screen.getByRole("button", { name: "Play unclear mark at 0:10" }),
    );
  });
  expect(mockSeek).toHaveBeenCalledTimes(1);
  fireEvent.press(screen.getByRole("button", { name: "Close Study Log" }));
  expect(screen.queryByTestId("study-basket-list")).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Open Study Log" }));

  const reopenedList = screen.getByTestId("study-basket-list", {
    includeHiddenElements: true,
  });
  expect(reopenedList).not.toBeVisible();
  expect(screen.getByRole("button", { name: "Close Study Log" })).toBeVisible();
  expect(basketProps().initialScrollIndex).toEqual({
    index: 1,
    viewOffset: -12,
    viewPosition: 0,
  });
  act(() => basketProps().onLoad());
  expect(
    screen.getByRole("tab", { name: "Unclear Marks (4)", selected: true }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", {
      name: "Play unclear mark at 0:10",
      selected: true,
    }),
  ).toBeVisible();

  mockParams.contentId = "811";
  await player.tick(3);
  fireEvent.press(screen.getByRole("button", { name: "Open Study Log" }));
  expect(screen.getByTestId("study-basket-list")).toBeVisible();
  expect(
    screen.getByRole("tab", { name: "Saved Sentences (1)", selected: true }),
  ).toBeVisible();
});

it("keeps the basket list unchanged on playback ticks while actions use the latest transcript", async () => {
  const player = await renderPlayer();
  fireEvent.press(
    screen.getAllByRole("button", { name: "Masked transcript sentence" })[0],
  );
  fireEvent.press(screen.getByText("listening"), {
    stopPropagation: jest.fn(),
  });
  fireEvent.press(screen.getByRole("button", { name: "Open Study Log" }));
  const basketList = () =>
    screen
      .UNSAFE_getAllByType(FlatList)
      .find((list) => list.props.testID === "study-basket-list")!;
  const header = basketList().props.ListHeaderComponent;
  const renderItem = basketList().props.renderItem;
  await player.tick(3.25);
  await player.tick(3.5);
  expect(basketList().props.ListHeaderComponent).toBe(header);
  expect(basketList().props.renderItem).toBe(renderItem);

  const previousSegments = mockContent.adjustedSegments;
  try {
    mockContent.adjustedSegments = segments.map((segment) => ({
      ...segment,
      startTime: segment.startTime + 2,
      endTime: segment.endTime + 2,
    }));
    await player.tick(3.75);
    await act(async () => {
      fireEvent.press(
        screen.getByRole("button", { name: "Open lookup listening" }),
      );
    });
    expect(mockSeek).toHaveBeenLastCalledWith(2);
  } finally {
    mockContent.adjustedSegments = previousSegments;
  }
});

it("dispatches only the latest distant basket jump when the transcript lays out", async () => {
  const longTranscript = Array.from({ length: 180 }, (_, segmentIndex) => ({
    id: `late-${segmentIndex}`,
    text: `Sentence ${segmentIndex}`,
    startTime: segmentIndex * 10,
    endTime: (segmentIndex + 1) * 10,
    segmentIndex,
  }));
  mockContent.segments = longTranscript;
  mockContent.adjustedSegments = longTranscript;
  mockAudio.totalAudioSeconds = 1800;
  mockSeededLookups = [156, 172].map((sentenceIndex) => ({
    key: `lookup-${sentenceIndex}`,
    kind: "phrase",
    learningLanguage: "en",
    canonicalText: `lookup ${sentenceIndex}`,
    text: `lookup ${sentenceIndex}`,
    sentence: longTranscript[sentenceIndex].text,
    sentenceIndex,
    sourceId: "podcast:810",
    count: 1,
  }));
  mockTranscriptLayout.scrollLength = 0;
  await renderPlayer();
  fireEvent.press(screen.getByRole("button", { name: "Open Study Log" }));
  await act(async () => {
    fireEvent.press(
      screen.getByRole("button", { name: "Open lookup lookup 156" }),
    );
    fireEvent.press(
      screen.getByRole("button", { name: "Open lookup lookup 172" }),
    );
  });
  expect(mockScrollToTranscriptIndex).not.toHaveBeenCalled();
  expect(mockSeek.mock.calls).toEqual([[1560], [1720]]);

  layoutTranscript();
  expect(mockScrollToTranscriptIndex).toHaveBeenCalledTimes(1);
  expect(mockScrollToTranscriptIndex).toHaveBeenCalledWith({
    index: 172,
    animated: false,
    viewPosition: 0.35,
  });
});

it("cancels a pending transcript jump on browse and resumes follow with Back to playing without seeking", async () => {
  mockTranscriptLayout.scrollLength = 0;
  const player = await renderPlayer();
  const list = screen.getByTestId("intensive-transcript");
  const scroll = mockScrollToTranscriptIndex;
  const scrollEvent = browseTranscript();
  layoutTranscript();
  await act(async () => jest.advanceTimersByTime(10_000));
  await player.tick(15);
  expect(scroll).not.toHaveBeenCalled();

  fireEvent.press(
    screen.getByRole("button", { name: "Back to playing sentence" }),
  );
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(scroll).toHaveBeenCalledWith({
    index: 1,
    animated: true,
    viewPosition: 0.35,
  });
  expect(mockSeek).not.toHaveBeenCalled();
  scroll.mockClear();
  // Returning via animated scroll emits native momentum events too. They are
  // not a new user browse and must not immediately disable follow again.
  fireEvent(list, "momentumScrollBegin", scrollEvent);
  fireEvent(list, "momentumScrollEnd", scrollEvent);
  await player.tick(25);
  expect(scroll).toHaveBeenLastCalledWith({
    index: 2,
    animated: true,
    viewPosition: 0.35,
  });
});

it("wires native drag/tap seeking in milliseconds to one playback seek in seconds, and disables it until audio is ready", async () => {
  const player = await renderPlayer();
  const target = screen.getByTestId("intensive-seek-bar-touch-target");
  fireEvent(target, "layout", { nativeEvent: { layout: { width: 200 } } });
  const [pan, tap] = target.props.gesture.__gestures as Array<{
    __handlers: Record<string, (...args: any[]) => void>;
  }>;
  act(() => {
    pan.__handlers.onStart({ x: 20 });
    pan.__handlers.onUpdate({ x: 150 });
  });
  expect(mockSeek).not.toHaveBeenCalled();
  await act(async () => {
    pan.__handlers.onEnd({ x: 150 }, true);
    pan.__handlers.onFinalize({}, true);
  });
  expect(mockSeek).toHaveBeenCalledTimes(1);
  expect(mockSeek).toHaveBeenLastCalledWith(90);
  mockSeek.mockClear();
  await act(async () => {
    tap.__handlers.onEnd({ x: 50 }, true);
    pan.__handlers.onFinalize({}, false);
  });
  expect(mockSeek).toHaveBeenCalledTimes(1);
  expect(mockSeek).toHaveBeenLastCalledWith(30);

  mockAudio.isAudioReady = false;
  await player.tick(3);
  expect(screen.getByTestId("intensive-seek-bar-touch-target")).toBeDisabled();
});
