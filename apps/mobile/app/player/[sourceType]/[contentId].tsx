import { playMobileHaptic } from "../../../src/lib/mobileHaptics";
import { useActiveLearning } from "../../../src/telemetry/useActiveLearning";
import {
  type Dispatch,
  type SetStateAction,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type PressableStateCallbackType,
} from "react-native";
import {
  LegendList,
  type LegendListRef,
  type OnViewableItemsChangedInfo,
} from "@legendapp/list/react-native";
import { useReducedMotion } from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";
import { CachedCoverImage as Image } from "../../../src/components/CachedCoverImage";
import {
  useFocusEffect,
  useIsFocused,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import {
  lexicalFields,
  type LearningLanguage,
} from "@noquitlingo/language-core";
import { CacheReadError } from "@noquitlingo/shared/client-cache";
import { useAssistantPlayback } from "@noquitlingo/shared/assistant";
import { useMutation } from "@tanstack/react-query";
import {
  audiobookApi,
  authService,
  lexicalMasteryApi,
  podcastReviewApi,
  reviewApi,
} from "@noquitlingo/api";
import { usePodcastStore, useSettingsStore } from "@noquitlingo/store";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  buildActiveSegmentLookup,
  buildAudiobookStudySourceId,
  findActiveSegmentIndex,
  type CollocationDisplayLevel,
  type CollocationStore,
  filterCollocationsByLevel,
  studyBasketLexicalIdentity,
  subtitleLanguage,
  subtitleLookupSource,
  getPodcastABLoopPointProblem,
  getPodcastClipPlanScopeKey,
  MIN_PODCAST_AB_LOOP_SECONDS,
  mergeLookupItemsIntoStudyHighlights,
  useCollocationLoader,
  usePodcastClipPlan,
  usePodcastClipPractice,
  usePodcastTranscriptAlignment,
  PodcastWordFocusContext,
  usePodcastWordFocus,
  useTimedSegmentIndex,
  type LookupOrigin,
} from "@noquitlingo/shared";
import {
  createMediaActivityContribution,
  mediaActivity,
  type ActivityResourceRef,
  type MediaReplayTrigger,
} from "@noquitlingo/shared/current-activity";
import {
  trackEvent,
  trackScreenView,
} from "../../../src/utils/analyticsTracker";
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  FileWarning,
  Headphones,
  ListChecks,
  LocateFixed,
  Repeat,
  Repeat1,
  Scissors,
  X,
} from "lucide-react-native";
import { showNativeAlert } from "../../../src/components/ui/nativeDialog";
import { showNativeNotice } from "../../../src/components/ui/nativeNotice";
import { NativeBottomSheet } from "../../../src/components/ui/NativeBottomSheet";
import { ABLoopIcon } from "../../../src/components/ui/ABLoopIcon";
import {
  COMPACT_HEADER_BUTTON_HEIGHT,
  CompactHeaderButton,
} from "../../../src/components/ui/CompactHeaderButton";
import { GlossyIcon } from "../../../src/components/ui/GlossyIcon";
import { HeaderBackButton } from "../../../src/components/ui/HeaderBackButton";
import { ReadFailureRow } from "../../../src/components/ui/ReadFailureRow";
import { RetryIconButton } from "../../../src/components/ui/RetryIconButton";
import { StyledPressable } from "../../../src/components/ui/StyledPressable";
import { ToolsToggleButton } from "../../../src/components/ui/ToolsToggleButton";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../../src/utils/mobileActionFailure";
import { audioService } from "../../../src/services/AudioService";
import { useWordExplainer } from "../../../src/hooks/useWordExplainer";
import { useAiFeaturePermission } from "../../../src/features/ai-consent/useAiPermissions";
import { useEventCallback } from "../../../src/hooks/useEventCallback";
import { DictionaryModal } from "../../../src/components/DictionaryModal";
import {
  type BookmarkedSentence,
  type LookupItem,
  type SegmentItem,
  type StudyBasketItem,
  type UnclearMark,
} from "../../../src/features/player/unifiedPlayerTypes";
import { useUnifiedPlayerLocalState } from "../../../src/features/player/useUnifiedPlayerLocalState";
import { useUnifiedPlayerContent } from "../../../src/features/player/useUnifiedPlayerContent";
import { AudiobookTranscriptPicker } from "../../../src/features/audiobook/AudiobookTranscriptPicker";
import { useInlineExpoAudioPlayer } from "../../../src/features/player/useInlineExpoAudioPlayer";
import {
  audiobookResumePosition,
  useAudiobookIntensiveProgress,
} from "../../../src/features/player/useAudiobookIntensiveProgress";
import {
  findActiveSegmentIndexByTime,
  getReusableActiveSegmentPreviousIndex,
} from "../../../src/features/player/activeSegmentLookup";
import { useMobilePodcastAlignmentOffset } from "../../../src/features/player/useMobilePodcastAlignmentOffset";
import { usePodcastDownloadPosition } from "../../../src/features/player/usePodcastDownloadPosition";
import { usePodcastIntensiveProgress } from "../../../src/features/player/usePodcastIntensiveProgress";
import { usePodcastIntensiveSessionTracking } from "../../../src/features/player/usePodcastIntensiveSessionTracking";
import {
  clamp,
  DEFAULT_SEGMENT_REPLAY_SPAN_SECONDS,
  DEFAULT_UNCLEAR_REWIND_SECONDS,
  formatSeconds,
} from "../../../src/features/player/unifiedPlayerUtils";
import {
  StudyBasketDrawerContent,
  type StudyBasketDrawerState,
  UnifiedPlayerSegmentRow,
} from "../../../src/features/player/UnifiedPlayerPanels";
import { PlaybackSeekBar } from "../../../src/features/player/PlaybackSeekBar";
import { PodcastFocusText } from "../../../src/features/player/PodcastFocusText";
import { SessionToolsSheet } from "../../../src/features/player/SessionToolsSheet";
import { usePodcastPlayerAdjustment } from "../../../src/features/podcast/usePodcastPlayerAdjustment";
import { PodcastEpisodeHeaderTitle } from "../../../src/features/player/PodcastEpisodeHeaderTitle";
import { PodcastTranscriptVisibilityButton } from "../../../src/features/player/PodcastTranscriptVisibilityButton";
import {
  LearningActions,
  UnifiedPlayerPlayButton,
} from "../../../src/features/player/UnifiedPlayerPrimaryControls";
import {
  PodcastPlaybackControls,
  PlaybackButtons,
  PlaybackTimeline,
} from "../../../src/features/podcast/PodcastListenLayout";
import { AUDIOBOOK_COVER_ASPECT_RATIO } from "../../../src/features/podcast/playerLayout";
import {
  getMobileUnifiedAudioControlsState,
  getMobileUnifiedAudioFallbackMessage,
  getMobileUnifiedCollocationLoaderOptions,
  getMobileUnifiedCollocationWindowTexts,
  getMobileReplayTotalPlays,
  getMobileReplayWindowSegmentIds,
  getMobileUnifiedInitialTranscriptVisibility,
  getMobileUnifiedPlayerLayout,
  getMobileUnifiedReplayTransitionCompletion,
  getMobileUnifiedTranscriptAutoScrollIndex,
  getMobileUnifiedTranscriptVisualActiveIndex,
  isMobileUnifiedTranscriptCollocationPreviewRow,
  shouldAutoScrollMobileUnifiedTranscript,
  shouldSelectMobileUnifiedSegmentForLookup,
  shouldEnableMobileUnifiedTranscriptLookup,
  type MobileTranscriptVisibility,
} from "../../../src/features/player/mobileUnifiedPlayerLayout";
import { buildNativeSentenceTokenSpans } from "../../../src/features/reading/native/renderSentenceTokens";
import {
  getNativeSentenceTokenJoinStyle,
  getNativeSentenceTokenStyle,
} from "../../../src/features/reading/native/NativeSentence";
import { mobileRoutes } from "../../../src/navigation/routes";
import {
  useEffectiveHighlightSets,
  refreshActiveWordbookSnapshot,
} from "../../../src/lib/activeWordbookSnapshot";
import { mobileMMKV } from "../../../src/lib/mmkvStorage";
import { useActiveMobilePersistenceScopeKey } from "../../../src/lib/useActiveMobilePersistenceScopeKey";
import { usePodcastSubtitleOffsetSession } from "../../../src/features/player/podcastSubtitleOffsetSessionStore";
import { useFocusedActivitySource } from "../../../src/currentActivity/useFocusedActivitySource";
import { PodcastClipPlanCardView } from "../../../src/features/player/PodcastClipPlanCard";
import { isPodcastClipExportAvailable } from "../../../src/features/podcast/media3Audio";
import {
  flushPendingPodcastClipUploads,
  materializePodcastClipUploads,
} from "../../../src/features/podcast/podcastClipUploadQueue";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../src/theme/mobileThemeContext";
import { createThemedStyles } from "../../../src/theme/mobileTheme";

const EMPTY_WORD_HIGHLIGHTS = new Set<string>();
const TRANSCRIPT_COLLOCATION_PREVIEW_RADIUS = 2;
const TRANSCRIPT_INITIAL_PREVIEW_ROWS = 8;
const TRANSCRIPT_ACTION_BUTTON_SIZE = 44;
const TRANSCRIPT_SIDE_INSET = 16;
const PODCAST_TRANSCRIPT_ACTIONS_EXPANDED_KEY =
  "podcast:intensive:transcript-actions-expanded";

function readPodcastTranscriptActionsExpanded() {
  return mobileMMKV.getBoolean(PODCAST_TRANSCRIPT_ACTIONS_EXPANDED_KEY) ?? true;
}

function subscribeToPodcastTranscriptActions(onChange: () => void) {
  const subscription = mobileMMKV.addOnValueChangedListener((key) => {
    if (key === PODCAST_TRANSCRIPT_ACTIONS_EXPANDED_KEY) onChange();
  });
  return () => subscription.remove();
}

type TranscriptVisibleWindow = {
  visibleStartIndex: number;
  visibleEndIndex: number;
};

const playerRouteStyles = createThemedStyles(({ colors }) => ({
  headerCover: {
    width: COMPACT_HEADER_BUTTON_HEIGHT,
    height: COMPACT_HEADER_BUTTON_HEIGHT,
    borderRadius: 8,
    backgroundColor: colors.surface.raised,
  },
  headerBookCover: {
    width: COMPACT_HEADER_BUTTON_HEIGHT * AUDIOBOOK_COVER_ASPECT_RATIO,
  },
  transcriptViewport: { flex: 1, minHeight: 0 },
  transcriptList: { flex: 1 },
  transcriptDivider: {
    // Center the chevron on the rule, with half its touch target on each side.
    height: TRANSCRIPT_ACTION_BUTTON_SIZE / 2,
    borderTopWidth: 1,
    borderTopColor: colors.border.default,
    backgroundColor: colors.surface.canvas,
  },
  transcriptActionsToggle: {
    position: "absolute",
    end: TRANSCRIPT_SIDE_INSET,
    bottom: 0,
    width: TRANSCRIPT_ACTION_BUTTON_SIZE,
    height: TRANSCRIPT_ACTION_BUTTON_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  transcriptChevron: { backgroundColor: colors.surface.canvas },
  transcriptActions: {
    position: "absolute",
    end: TRANSCRIPT_SIDE_INSET,
    bottom: TRANSCRIPT_ACTION_BUTTON_SIZE,
    zIndex: 1,
    gap: 6,
  },
  floatingStudyBasket: {
    position: "absolute",
    right: 0,
    top: "50%",
    transform: [{ translateY: -36 }],
    zIndex: 50,
  },
  transcriptActionButton: {
    width: TRANSCRIPT_ACTION_BUTTON_SIZE,
    height: TRANSCRIPT_ACTION_BUTTON_SIZE,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: TRANSCRIPT_ACTION_BUTTON_SIZE / 2,
    borderWidth: 1,
    borderColor: colors.border.default,
    backgroundColor: colors.surface.card,
  },
  transcriptActionButtonPressed: { backgroundColor: colors.surface.raised },
  unavailableHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    minHeight: 56,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomColor: colors.border.default,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  unavailableHeaderTitle: {
    color: colors.text.primary,
    flex: 1,
    fontSize: 16,
    fontWeight: "700",
  },
  unavailableBody: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  unavailableMessage: {
    color: colors.text.secondary,
    textAlign: "center",
  },
  studyBasketClipBadge: {
    position: "absolute",
    top: -4,
    end: -2,
    backgroundColor: colors.action.primaryBg,
    borderRadius: 8,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  studyBasketClipCount: {
    color: colors.action.primaryFg,
    fontSize: 11,
    fontWeight: "600",
  },
  studyBasketHeader: {
    backgroundColor: colors.surface.card,
  },
  studyBasketHeaderButton: {
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: 8,
  },
  studyBasketSurface: {
    backgroundColor: colors.surface.card,
  },
}));

function InteractiveSegmentText({
  learningLanguage,
  segment,
  selected,
  playbackActive,
  focusReading,
  transcriptTextHidden,
  transcriptRevealed,
  collocationPreviewActive,
  collocationStore,
  collocationDisplayLevel,
  activeWordbookSet,
  activeWordbookPhraseSet,
  globalStudyWordSet,
  globalStudyPhraseSet,
  knownWords,
  setSelectedSegmentId,
  setGlobalStudyWordSet,
  setGlobalStudyPhraseSet,
  trackLookupItem,
  handleWordClick,
}: {
  learningLanguage: LearningLanguage | null;
  segment: SegmentItem;
  selected: boolean;
  playbackActive: boolean;
  focusReading: boolean;
  transcriptTextHidden: boolean;
  transcriptRevealed: boolean;
  collocationPreviewActive: boolean;
  collocationStore: CollocationStore;
  collocationDisplayLevel: CollocationDisplayLevel;
  activeWordbookSet: Set<string>;
  activeWordbookPhraseSet: Set<string>;
  globalStudyWordSet: Set<string>;
  globalStudyPhraseSet: Set<string>;
  knownWords: Set<string>;
  setSelectedSegmentId: (id: string) => void;
  setGlobalStudyWordSet: Dispatch<SetStateAction<Set<string>>>;
  setGlobalStudyPhraseSet: Dispatch<SetStateAction<Set<string>>>;
  trackLookupItem: (lookupText: string, segment: SegmentItem) => void;
  handleWordClick: (
    word: string,
    sentence: string,
    keyWord: string | undefined,
    segment: SegmentItem,
  ) => void;
}) {
  const { themeId } = useMobileTheme();
  const showCollocations =
    learningLanguage != null &&
    collocationPreviewActive &&
    !transcriptTextHidden;
  const subscribeCollocations = useCallback(
    (listener: () => void) =>
      showCollocations
        ? collocationStore.subscribeSentences([segment.text], listener)
        : () => undefined,
    [showCollocations, collocationStore, segment.text],
  );
  const getCollocationSnapshot = useCallback(
    () =>
      showCollocations
        ? collocationStore.getSentencesSnapshot([segment.text])
        : 0,
    [showCollocations, collocationStore, segment.text],
  );
  useSyncExternalStore(
    subscribeCollocations,
    getCollocationSnapshot,
    getCollocationSnapshot,
  );

  // The visual row can outlive playbackActive during a pause. Keep its
  // text runs mounted; the context owns the word, never the lookup target.
  const followWords = selected && focusReading;
  const primaryText = selected || focusReading;
  if (transcriptTextHidden || !learningLanguage) {
    // Keep real wrapping text under the veil, but don't mount a control per
    // word (or subscribe to its decorations) until the user can see it.
    return (
      <Text
        accessible={false}
        className={`w-full text-base leading-6 ${
          primaryText ? "text-text-primary" : "text-text-secondary"
        }`}
      >
        {followWords ? (
          <PodcastFocusText text={segment.text} start={0} />
        ) : (
          segment.text
        )}
      </Text>
    );
  }

  const rawCollocations = showCollocations
    ? collocationStore.getCollocations(segment.text) || []
    : [];
  const collocations = filterCollocationsByLevel(
    rawCollocations as any,
    collocationDisplayLevel,
  );

  const spans = buildNativeSentenceTokenSpans({
    text: segment.text,
    highlightSet: activeWordbookSet,
    studyWordSet: globalStudyWordSet,
    studyPhraseSet: globalStudyPhraseSet,
    wordbookPhraseSet: activeWordbookPhraseSet,
    knownWords,
    collocations: collocations as any,
    showHighlights: true,
    preserveWordBoundaries: true,
  });

  return spans.map((span) => {
    const tokenTextClass =
      span.variant === "plain" || span.variant === "word"
        ? primaryText
          ? "text-text-primary text-base leading-6"
          : "text-text-secondary text-base leading-6"
        : "text-text-primary text-base leading-6";

    const content =
      followWords && span.charStart !== undefined && span.text.trim() ? (
        <PodcastFocusText text={span.text} start={span.charStart} />
      ) : (
        span.text
      );
    if (!span.lookupText) {
      return (
        <Text key={span.key} className={tokenTextClass}>
          {content}
        </Text>
      );
    }

    const lookupEnabled = shouldEnableMobileUnifiedTranscriptLookup({
      transcriptTextHidden,
      transcriptRevealed,
      playbackActive,
      spanVariant: span.variant,
    });

    return (
      <Pressable
        key={span.key}
        disabled={!lookupEnabled}
        pointerEvents={lookupEnabled ? "auto" : "none"}
        onPress={(event) => {
          event?.stopPropagation?.();
          const { canonicalText: lookupText, kind } =
            studyBasketLexicalIdentity(span.lookupText!, learningLanguage);
          if (
            shouldSelectMobileUnifiedSegmentForLookup({
              segmentSelected: selected,
            })
          ) {
            setSelectedSegmentId(segment.id);
          }
          handleWordClick(lookupText, segment.text, span.keyWord, segment);
          startTransition(() => {
            if (kind === "phrase") {
              setGlobalStudyPhraseSet((prev) => {
                if (prev.has(lookupText)) return prev;
                const next = new Set(prev);
                next.add(lookupText);
                return next;
              });
            } else if (lookupText) {
              setGlobalStudyWordSet((prev) => {
                if (prev.has(lookupText)) return prev;
                const next = new Set(prev);
                next.add(lookupText);
                return next;
              });
            }
            trackLookupItem(span.lookupText!, segment);
          });
        }}
        style={[
          getNativeSentenceTokenStyle(span.variant, themeId),
          getNativeSentenceTokenJoinStyle(span),
        ]}
      >
        <Text className={tokenTextClass}>{content}</Text>
      </Pressable>
    );
  });
}

export default function UnifiedPlayerRoute() {
  const { formatMessage, formatter, t } = useI18n();

  const { surfaces, nativeWindFallbacks, colors } = useMobileTheme();
  const themedPlayerRouteStyles = useThemedStyles(playerRouteStyles);
  const transcriptActionButtonStyle = ({
    pressed,
  }: PressableStateCallbackType) => [
    themedPlayerRouteStyles.transcriptActionButton,
    pressed && themedPlayerRouteStyles.transcriptActionButtonPressed,
  ];
  const router = useRouter();
  const {
    sourceType,
    contentId,
    track: rawTrack,
  } = useLocalSearchParams<{
    sourceType: string;
    contentId: string;
    track?: string;
  }>();
  const audiobookTrackIndex = useMemo(() => {
    const value = Number(rawTrack ?? 0);
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }, [rawTrack]);

  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(
    null,
  );
  const [isAudiobookTranscribing, setIsAudiobookTranscribing] = useState(false);
  const [activeReplayInfo, setActiveReplayInfo] = useState<{
    targetId: string;
    remainingLoops: number;
    startSeconds: number;
    endSeconds: number;
  } | null>(null);
  const adjustment = usePodcastPlayerAdjustment();
  const [showSessionTools, setShowSessionTools] = useState(false);
  const [showStudyBasketDrawer, setShowStudyBasketDrawer] = useState(false);
  const [
    audiobookTranscriptActionsExpanded,
    setAudiobookTranscriptActionsExpanded,
  ] = useState(false);
  const podcastTranscriptActionsExpanded = useSyncExternalStore(
    subscribeToPodcastTranscriptActions,
    readPodcastTranscriptActionsExpanded,
    readPodcastTranscriptActionsExpanded,
  );
  const [transcriptActionsHeight, setTranscriptActionsHeight] = useState(0);
  const [transcriptVisibility, setTranscriptVisibility] =
    useState<MobileTranscriptVisibility>("mask");
  const [visibleTranscriptWindow, setVisibleTranscriptWindow] =
    useState<TranscriptVisibleWindow | null>(null);
  const [manuallyRevealedSegmentIds, setManuallyRevealedSegmentIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [replayRevealedSegmentIds, setReplayRevealedSegmentIds] = useState<
    Set<string>
  >(new Set());
  const [loopMode, setLoopMode] = useState<"off" | "segment" | "ab">("off");
  const [loopStart, setLoopStart] = useState<number | null>(null);
  const [loopEnd, setLoopEnd] = useState<number | null>(null);
  const [loopSegmentId, setLoopSegmentId] = useState<string | null>(null);
  const markerGuard = useRef<() => boolean>(() => false);
  const [manualClipEvidenceBySegment, setManualClipEvidenceBySegment] =
    useState<Map<number, { evidenceKey: string; positionSeconds: number }>>(
      new Map(),
    );
  const [clipPlanOpenContentKey, setClipPlanOpenContentKey] = useState<
    string | null
  >(null);

  const [replayTransitionActive, setReplayTransitionActive] = useState(false);
  const wasAudioPlayingBeforeInspectRef = useRef(false);
  const inspectorOpenRef = useRef(false);
  const transcriptBrowsingActiveRef = useRef(false);
  const transcriptListRef = useRef<LegendListRef>(null);
  const lastTranscriptScrollTargetIdRef = useRef<string | null>(null);
  const pendingTranscriptJumpRef = useRef<{
    segmentId: string;
    index: number;
  } | null>(null);
  const transcriptCollocationWindowTimeoutRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const transcriptBrowseIdleTimeoutRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const transcriptManualSeekFrameRef = useRef<number | null>(null);
  const transcriptFollowingPlaybackRef = useRef(true);
  const pendingTranscriptCollocationWindowRef =
    useRef<TranscriptVisibleWindow | null>(null);
  const transcriptViewabilityConfigRef = useRef({
    itemVisiblePercentThreshold: 20,
  });
  const previousActiveSegmentsRef = useRef<readonly SegmentItem[] | null>(null);
  const previousActiveSegmentIndexRef = useRef<number | null>(null);
  const stickyTranscriptActiveSegmentIndexRef = useRef<number | null>(null);
  const stickyTranscriptContentKeyRef = useRef<string | null>(null);
  const lastLoopJumpAtRef = useRef(0);
  const podcastAccountScopeKey = useActiveMobilePersistenceScopeKey();
  const podcastEpisodeId = Number(contentId);
  const podcastOffsetScope =
    sourceType === "podcast" &&
    podcastAccountScopeKey &&
    Number.isInteger(podcastEpisodeId) &&
    podcastEpisodeId > 0
      ? {
          accountScopeKey: podcastAccountScopeKey,
          episodeId: podcastEpisodeId,
        }
      : null;
  const {
    offsetSeconds: podcastSubtitleOffsetSeconds,
    setOffsetSeconds: setPodcastSubtitleOffsetSeconds,
  } = usePodcastSubtitleOffsetSession(podcastOffsetScope);
  const audiobookSubtitleOffsetSeconds = useSettingsStore(
    (state) => state.audiobookSubtitleOffsetSeconds,
  );
  const podcastSpeed = useSettingsStore((state) => state.podcastSpeed);
  const podcastWordFocusEnabled = useSettingsStore(
    (state) => state.podcastWordFocusEnabled,
  );
  const setPodcastWordFocusEnabled = useSettingsStore(
    (state) => state.setPodcastWordFocusEnabled,
  );
  const unclearMarkAutoReplayCount = useSettingsStore(
    (state) => state.unclearMarkAutoReplayCount,
  );
  const collocationDisplayLevel = useSettingsStore(
    (state) => state.collocationDisplayLevel,
  );
  const revealContextOnFinalReplay = useSettingsStore(
    (state) => state.unclearMarkRevealContextOnFinalReplay,
  );
  const setPodcastSpeed = useSettingsStore((state) => state.setPodcastSpeed);
  const setUnclearMarkAutoReplayCount = useSettingsStore(
    (state) => state.setUnclearMarkAutoReplayCount,
  );
  const setRevealContextOnFinalReplay = useSettingsStore(
    (state) => state.setUnclearMarkRevealContextOnFinalReplay,
  );
  const setAudiobookSubtitleOffsetSeconds = useSettingsStore(
    (state) => state.setAudiobookSubtitleOffsetSeconds,
  );
  const accountLanguage = useSettingsStore((state) => state.learningLanguage);
  const [globalStudyWordSet, setGlobalStudyWordSet] = useState<Set<string>>(
    new Set(),
  );
  const [globalStudyPhraseSet, setGlobalStudyPhraseSet] = useState<Set<string>>(
    new Set(),
  );
  const [sessionKnownWords, setSessionKnownWords] = useState<Set<string>>(
    new Set(),
  );

  const manualSubtitleOffsetSeconds =
    sourceType === "podcast"
      ? podcastSubtitleOffsetSeconds
      : audiobookSubtitleOffsetSeconds;

  const {
    normalizedSourceType,
    loading,
    error,
    restrictionError,
    insecureAudio,
    retry: retryContentLoad,
    title,
    trackMetadata,
    segments: unshiftedSegments,
    adjustedSegments: manuallyAdjustedSegments,
    podcastTranscriptRevision,
    podcastJobStatus,
    podcastCacheScope,
    podcastResume,
    playbackUrl,
    playbackAccessPending,
    playbackSessionKey,
    downloadedPodcastAudioPath,
    artworkUrl,
    transcriptionStatus,
    transcribeCurrentAudiobook,
    transcriptChoices,
    audiobookChapter,
    audiobookTrackId,
    audiobookMediaRevision,
    audiobookTranscriptRevision,
    audiobookProgress,
  } = useUnifiedPlayerContent({
    sourceType,
    contentId,
    subtitleOffsetSeconds: manualSubtitleOffsetSeconds,
    podcastScopeKey: podcastAccountScopeKey,
    audiobookTrackIndex,
  });
  const { contentLanguage, learningLanguage } = useMemo(
    () => subtitleLanguage(trackMetadata, unshiftedSegments, accountLanguage),
    [trackMetadata, unshiftedSegments, accountLanguage],
  );
  const selectedRevision =
    (normalizedSourceType === "audiobook"
      ? audiobookTranscriptRevision
      : podcastTranscriptRevision) ?? undefined;
  const trackKey = JSON.stringify([
    playbackSessionKey,
    audiobookTrackId,
    contentLanguage,
    selectedRevision,
  ]);
  const latestTrack = useRef(trackKey);
  latestTrack.current = trackKey;
  const effectiveHighlightSets = useEffectiveHighlightSets(learningLanguage);
  const activeWordbookSet = effectiveHighlightSets.wordbookWordSet;
  const activeWordbookPhraseSet = effectiveHighlightSets.wordbookPhraseSet;
  const phrasePermission = useAiFeaturePermission("phrase");
  const collocationLoaderOptions = getMobileUnifiedCollocationLoaderOptions();
  const { collocationStore, loadCollocations, prefetchCollocations } =
    useCollocationLoader({
      ...collocationLoaderOptions,
      learningLanguage,
      enabled: Boolean(learningLanguage),
      generationPermission: phrasePermission,
    });
  const {
    selectedWord,
    inspectorData,
    isInspecting,
    retryDictionary,
    isExplaining,
    contextExplanation,
    explanationStore,
    currentSentenceContext,
    explainStyle,
    contextualLookupSession,
    aiConversation,
    openLookup,
    setExtraContext,
    closeInspector,
    changeExplainStyle,
    recordLookupInteraction,
  } = useWordExplainer({
    learningLanguage: learningLanguage ?? undefined,
    contentLanguage,
    contentRevision: selectedRevision,
  });
  const displayedTrack = useRef(trackKey);
  useEffect(() => {
    if (displayedTrack.current === trackKey) return;
    displayedTrack.current = trackKey;
    closeInspector();
    setSessionKnownWords(new Set());
    setGlobalStudyWordSet(new Set());
    setGlobalStudyPhraseSet(new Set());
  }, [trackKey, closeInspector]);
  const retryPending = useRef(false);
  const [contentRetrying, setContentRetrying] = useState(false);
  const retryUnavailableContent = async () => {
    if (retryPending.current) return;
    retryPending.current = true;
    setContentRetrying(true);
    try {
      await retryContentLoad();
    } catch (failure) {
      reportMobileActionFailure(failure, { operation: "player.content.retry" });
    } finally {
      retryPending.current = false;
      setContentRetrying(false);
    }
  };

  const recordActiveLearning = useActiveLearning(
    !loading && !error && unshiftedSegments.length > 0,
    playbackSessionKey,
    normalizedSourceType === "audiobook" ? "audiobook" : "podcast",
  );
  const alignmentIdentity =
    normalizedSourceType === "podcast" &&
    playbackUrl &&
    podcastTranscriptRevision
      ? JSON.stringify([
          playbackSessionKey,
          playbackUrl,
          podcastTranscriptRevision,
        ])
      : null;
  const playingPodcastDownloadPath =
    normalizedSourceType === "podcast" &&
    playbackUrl === downloadedPodcastAudioPath
      ? downloadedPodcastAudioPath
      : null;
  const alignedOffset = useMobilePodcastAlignmentOffset({
    identity: alignmentIdentity,
    manualOffset: manualSubtitleOffsetSeconds,
    episodeId: podcastEpisodeId,
    scopeKey: podcastAccountScopeKey,
    localPath: playingPodcastDownloadPath,
    transcriptRevision: podcastTranscriptRevision,
  });
  const subtitleOffsetSeconds = alignedOffset.seconds;
  const cancelAlignmentRef = useRef<() => void>(() => undefined);
  const adjustedSegments = useMemo(() => {
    if (!alignedOffset.isAutomatic) return manuallyAdjustedSegments;
    return unshiftedSegments.map((segment) => {
      const startTime = Math.max(0, segment.startTime + subtitleOffsetSeconds);
      return {
        ...segment,
        startTime,
        endTime: Math.max(
          startTime + 0.1,
          segment.endTime + subtitleOffsetSeconds,
        ),
      };
    });
  }, [
    alignedOffset.isAutomatic,
    manuallyAdjustedSegments,
    unshiftedSegments,
    subtitleOffsetSeconds,
  ]);

  useEffect(() => {
    if (!error) return;
    const stage = error instanceof CacheReadError ? error.stage : null;
    reportMobileActionFailure(error, {
      operation: `${normalizedSourceType || "unknown"}.player.load${stage ? `.${stage}` : ""}`,
    });
  }, [error, normalizedSourceType]);

  const handleAudiobookTranscribe = useCallback(async () => {
    const current = authService.captureRuntimeGuard();
    setIsAudiobookTranscribing(true);
    try {
      await transcribeCurrentAudiobook();
      if (!current()) return;
      showNativeNotice({
        title: describeMessage("content:audiobook.transcriptionStarted"),
        message: describeMessage("content:audiobook.transcriptionBackground"),
        tone: "info",
      });
    } catch (transcriptionError) {
      if (!current()) return;

      reportMobileActionFailure(transcriptionError, {
        operation: "audiobook.intensive.transcription.start",
      });
      showNativeNotice({
        title: describeMessage("content:audiobook.transcriptionFailed"),
        message: getMobileActionFailureFeedback(transcriptionError, {
          messageDescriptor: describeMessage(
            "content:audiobook.transcriptionFailedMessage",
          ),
        }).messageDescriptor,
        tone: "warning",
      });
    } finally {
      setIsAudiobookTranscribing(false);
    }
  }, [transcribeCurrentAudiobook]);

  const transcriptDurationSeconds = useMemo(
    () =>
      adjustedSegments.reduce(
        (duration, segment) => Math.max(duration, segment.endTime || 0),
        0,
      ),
    [adjustedSegments],
  );
  const audiobookStudyIdentity = useMemo(() => {
    if (
      normalizedSourceType !== "audiobook" ||
      !contentId ||
      !audiobookTrackId
    ) {
      return null;
    }
    return {
      bookId: contentId,
      origin: "remote" as const,
      chapterId: audiobookTrackId,
      mediaRevision: audiobookMediaRevision,
      transcriptRevision: audiobookTranscriptRevision,
    };
  }, [
    audiobookMediaRevision,
    audiobookTrackId,
    audiobookTranscriptRevision,
    contentId,
    normalizedSourceType,
  ]);
  const transcriptListKey = JSON.stringify([
    podcastAccountScopeKey,
    normalizedSourceType,
    contentId,
    audiobookStudyIdentity?.chapterId,
  ]);
  const studyBasketDrawerStateRef = useRef<{
    key: string;
    state: StudyBasketDrawerState;
  } | null>(null);
  if (studyBasketDrawerStateRef.current?.key !== transcriptListKey) {
    studyBasketDrawerStateRef.current = {
      key: transcriptListKey,
      state: {},
    };
  }
  const buildLearningSourceId = useCallback(
    (segmentIndex: number) =>
      audiobookStudyIdentity
        ? buildAudiobookStudySourceId(audiobookStudyIdentity, segmentIndex)
        : `${normalizedSourceType}:${contentId}:${Math.max(0, segmentIndex)}`,
    [audiobookStudyIdentity, contentId, normalizedSourceType],
  );
  const {
    serverReady: studyBasketServerReady,
    lookupItems,
    setLookupItems,
    unclearMarks,
    setUnclearMarks,
    studyBasket,
    setStudyBasket,
    bookmarkedSentences,
    setBookmarkedSentences,
  } = useUnifiedPlayerLocalState({
    sourceType: normalizedSourceType,
    contentId,
    segments: adjustedSegments,
    audiobookIdentity: audiobookStudyIdentity,
  });
  const mergedStudyHighlights = useMemo(
    () =>
      mergeLookupItemsIntoStudyHighlights(
        lookupItems.filter(
          (item) => item.learningLanguage === learningLanguage,
        ),
        new Set([
          ...effectiveHighlightSets.studyWordSet,
          ...globalStudyWordSet,
        ]),
        new Set([
          ...effectiveHighlightSets.studyPhraseSet,
          ...globalStudyPhraseSet,
        ]),
      ),
    [
      learningLanguage,
      effectiveHighlightSets.studyPhraseSet,
      effectiveHighlightSets.studyWordSet,
      globalStudyPhraseSet,
      globalStudyWordSet,
      lookupItems,
    ],
  );

  const setSubtitleOffsetSeconds = (value: number) => {
    cancelAlignmentRef.current();
    if (value === 0) alignedOffset.clear();
    else if (alignedOffset.isAutomatic) {
      alignedOffset.adjust(value - subtitleOffsetSeconds);
      return;
    }
    value = clamp(value, -5, 5);
    if (normalizedSourceType === "podcast") {
      setPodcastSubtitleOffsetSeconds(value);
      return;
    }
    setAudiobookSubtitleOffsetSeconds(value);
  };

  useEffect(
    () => () => {
      if (transcriptCollocationWindowTimeoutRef.current) {
        clearTimeout(transcriptCollocationWindowTimeoutRef.current);
        transcriptCollocationWindowTimeoutRef.current = null;
      }
      if (transcriptBrowseIdleTimeoutRef.current) {
        clearTimeout(transcriptBrowseIdleTimeoutRef.current);
        transcriptBrowseIdleTimeoutRef.current = null;
      }
      if (transcriptManualSeekFrameRef.current !== null) {
        cancelAnimationFrame(transcriptManualSeekFrameRef.current);
        transcriptManualSeekFrameRef.current = null;
      }
      pendingTranscriptCollocationWindowRef.current = null;
    },
    [],
  );

  useEffect(() => {
    if (!normalizedSourceType || !contentId) return;
    trackScreenView("unified_player", {
      source_type: normalizedSourceType,
      content_id: contentId,
    });
  }, [contentId, normalizedSourceType]);

  useEffect(() => {
    setSessionKnownWords(new Set());
    setShowSessionTools(false);
    setShowStudyBasketDrawer(false);
    setAudiobookTranscriptActionsExpanded(false);
    setTranscriptVisibility(
      normalizedSourceType
        ? getMobileUnifiedInitialTranscriptVisibility(normalizedSourceType)
        : "show",
    );
    setVisibleTranscriptWindow(null);
    setManuallyRevealedSegmentIds(new Set());
    setReplayRevealedSegmentIds(new Set());
    setLoopMode("off");
    setLoopStart(null);
    setLoopEnd(null);
    setLoopSegmentId(null);
    lastTranscriptScrollTargetIdRef.current = null;
    pendingTranscriptJumpRef.current = null;
    if (transcriptCollocationWindowTimeoutRef.current) {
      clearTimeout(transcriptCollocationWindowTimeoutRef.current);
      transcriptCollocationWindowTimeoutRef.current = null;
    }
    if (transcriptBrowseIdleTimeoutRef.current) {
      clearTimeout(transcriptBrowseIdleTimeoutRef.current);
      transcriptBrowseIdleTimeoutRef.current = null;
    }
    if (transcriptManualSeekFrameRef.current !== null) {
      cancelAnimationFrame(transcriptManualSeekFrameRef.current);
      transcriptManualSeekFrameRef.current = null;
    }
    pendingTranscriptCollocationWindowRef.current = null;
    transcriptBrowsingActiveRef.current = false;
    transcriptFollowingPlaybackRef.current = true;
    previousActiveSegmentsRef.current = null;
    previousActiveSegmentIndexRef.current = null;
    stickyTranscriptActiveSegmentIndexRef.current = null;
    stickyTranscriptContentKeyRef.current = null;
    setClipPlanOpenContentKey(null);
  }, [audiobookStudyIdentity?.chapterId, contentId, normalizedSourceType]);

  useFocusEffect(
    useCallback(() => {
      setShowSessionTools(false);
      setShowStudyBasketDrawer(false);
      setClipPlanOpenContentKey(null);

      return () => {
        setShowSessionTools(false);
        setShowStudyBasketDrawer(false);
        setClipPlanOpenContentKey(null);
      };
    }, []),
  );

  useEffect(() => {
    if (normalizedSourceType !== "podcast") return;

    void audioService.unload().finally(() => {
      usePodcastStore.getState().reset();
    });
  }, [contentId, normalizedSourceType]);

  const resetReplay = useCallback(() => {
    setActiveReplayInfo(null);
    setReplayTransitionActive(false);
  }, []);

  const {
    initialPositionSeconds: podcastDownloadPosition,
    savedDurationSeconds: podcastDownloadDuration,
    savePosition: savePodcastDownloadPosition,
  } = usePodcastDownloadPosition({
    resume: podcastResume,
    episodeId: podcastEpisodeId,
    scopeKey: podcastAccountScopeKey,
    localPath: playingPodcastDownloadPath,
    sessionKey: playbackSessionKey,
  });

  const isABLoopActive =
    loopMode === "ab" &&
    loopStart !== null &&
    loopEnd !== null &&
    loopEnd > loopStart;
  const podcastProgress = usePodcastIntensiveProgress({
    episodeId: normalizedSourceType === "podcast" ? podcastEpisodeId : null,
    sessionKey: playbackSessionKey,
    repeating:
      loopMode === "segment" ||
      isABLoopActive ||
      Boolean(activeReplayInfo) ||
      replayTransitionActive,
    saveDownload: savePodcastDownloadPosition,
  });

  const {
    audioObservationRef,
    audioPositionSecondsRef,
    audioPlaybackRateRef,
    isAudioPlayingRef,
    isAudioReady,
    audioLoadFailed,
    isAudioPlaying,
    isAudioBuffering,
    currentAudioSeconds,
    totalAudioSeconds,
    hasAudioPlayer,
    readPlaybackPosition,
    syncTranscriptPosition,
    observeAudio,
    pauseAudio,
    resumeAudio,
    seekAudio,
    audioPlaybackRate,
    setAudioPlaybackRate,
    retryAudioLoad,
    canCaptureRecentAudio,
    snapshotRecentAudio,
    toggleAudioPlay,
  } = useInlineExpoAudioPlayer({
    sourceType: normalizedSourceType,
    contentId,
    playbackUrl,
    podcastCacheScope,
    sessionKey: playbackSessionKey,
    fallbackDurationSeconds: transcriptDurationSeconds,
    initialPositionSeconds:
      normalizedSourceType === "audiobook"
        ? audiobookResumePosition(
            {
              bookId: contentId,
              scopeId: podcastAccountScopeKey,
              trackIndex: audiobookTrackIndex,
              trackId: audiobookTrackId,
              mediaRevision: audiobookMediaRevision,
            },
            audiobookProgress,
          )
        : podcastDownloadPosition,
    savedPodcastDurationSeconds: podcastDownloadDuration,
    onPodcastPlayback: podcastProgress.onPlayback,
    onResetReplay: resetReplay,
  });

  // Checkpoint when playback pauses or the route leaves, even without a
  // server listening session. Opening a download alone does not move it.
  useEffect(() => {
    const pause = podcastProgress.onPause;
    if (!isAudioPlaying || !pause) return;
    return pause;
  }, [isAudioPlaying, podcastProgress.onPause]);

  const alignmentEpisodeId =
    normalizedSourceType === "podcast" && canCaptureRecentAudio
      ? podcastEpisodeId
      : null;
  const alignmentPermission = useAiFeaturePermission(
    "podcast_alignment",
    alignmentEpisodeId !== null,
  );
  const transcriptAlignment = usePodcastTranscriptAlignment({
    episodeId: alignmentEpisodeId,
    identity: alignmentIdentity,
    transcriptRevision: podcastTranscriptRevision,
    currentOffset: subtitleOffsetSeconds,
    permission: alignmentPermission,
    snapshot: snapshotRecentAudio,
    onAligned: (seconds, window) =>
      alignedOffset.apply(seconds, window.isSameSource),
  });
  cancelAlignmentRef.current = transcriptAlignment.cancel;
  const alignSubtitles = useCallback(async () => {
    const feedback = await transcriptAlignment.align();
    if (feedback)
      showNativeNotice({
        message:
          typeof feedback === "string"
            ? describeMessage(`player:alignment.${feedback}`)
            : feedback.message,
        tone:
          feedback === "aligned"
            ? "success"
            : typeof feedback === "string"
              ? "info"
              : "warning",
        dedupeKey: "podcast-alignment",
      });
  }, [transcriptAlignment.align]);

  const changeAudiobookTrack = useCallback(
    (index: number) => {
      router.replace({
        pathname: mobileRoutes.audiobookPlayer(contentId),
        params: { track: String(index) },
      } as never);
    },
    [contentId, router],
  );
  // Keep checkpointing while the playback-position choice UI is deferred.
  useAudiobookIntensiveProgress({
    sessionKey:
      normalizedSourceType === "audiobook" ? playbackSessionKey : null,
    bookId: contentId,
    scopeId: podcastAccountScopeKey,
    trackIndex: audiobookTrackIndex,
    trackId: audiobookTrackId,
    mediaRevision: audiobookMediaRevision,
    initialProgress: audiobookProgress,
    observationRef: audioObservationRef,
    isPlaying: isAudioPlaying,
    seek: seekAudio,
    onTrackChange: changeAudiobookTrack,
  });

  useEffect(() => {
    if (normalizedSourceType !== "podcast" || !isAudioReady) return;
    setAudioPlaybackRate(podcastSpeed);
  }, [isAudioReady, normalizedSourceType, podcastSpeed, setAudioPlaybackRate]);

  const { recordPodcastInteraction, sessionKey: podcastTrackingSessionKey } =
    usePodcastIntensiveSessionTracking({
      sourceType: normalizedSourceType,
      contentId,
      isAudioPlaying,
      isFinished: podcastProgress.isFinished,
      audioPositionSecondsRef,
      audioPlaybackRateRef,
      isAudioPlayingRef,
    });
  const podcastAnalyticsSessionId = podcastTrackingSessionKey?.startsWith(
    "podcast-session:",
  )
    ? podcastTrackingSessionKey.slice("podcast-session:".length)
    : undefined;
  const podcastClipScopeKey = getPodcastClipPlanScopeKey(podcastEpisodeId);
  const clipPractice = usePodcastClipPractice(
    normalizedSourceType === "podcast" && podcastClipScopeKey
      ? podcastEpisodeId
      : null,
    podcastTranscriptRevision,
    learningLanguage,
  );
  const practiceSegmentLookup = useMemo(
    () => buildActiveSegmentLookup(adjustedSegments),
    [adjustedSegments],
  );
  const podcastClipAvailable =
    Boolean(learningLanguage) &&
    isPodcastClipExportAvailable() &&
    normalizedSourceType === "podcast" &&
    Number.isInteger(podcastEpisodeId) &&
    podcastEpisodeId > 0 &&
    Boolean(downloadedPodcastAudioPath) &&
    Boolean(podcastAccountScopeKey) &&
    podcastClipScopeKey != null;

  useEffect(() => {
    if (!podcastAccountScopeKey) return;
    void flushPendingPodcastClipUploads(podcastAccountScopeKey);
  }, [podcastAccountScopeKey]);

  useEffect(() => {
    setManualClipEvidenceBySegment(new Map());
    if (!learningLanguage || !podcastClipAvailable || !podcastClipScopeKey)
      return;
    const admitted = authService.captureRuntimeGuard();
    let cancelled = false;
    // A callback belongs to this visit, even if we switch A → B → A.
    const current = () =>
      !cancelled && latestTrack.current === trackKey && admitted();
    markerGuard.current = current;
    void podcastReviewApi
      .getEvidence(podcastEpisodeId, podcastClipScopeKey, learningLanguage)
      .then((evidence) => {
        if (!current()) return;
        setManualClipEvidenceBySegment(
          new Map(
            evidence
              .filter(
                (item) =>
                  item.kind === "manual_clip" &&
                  item.learning_language === learningLanguage &&
                  (item.transcript_revision ?? null) ===
                    (podcastTranscriptRevision ?? null) &&
                  item.session_key === podcastClipScopeKey &&
                  item.sentence_index != null,
              )
              .map((item) => [
                item.sentence_index as number,
                {
                  evidenceKey: item.evidence_key,
                  positionSeconds: item.position_seconds ?? 0,
                },
              ]),
          ),
        );
      })
      .catch((clipError: unknown) => {
        if (current()) {
          reportMobileActionFailure(clipError, {
            operation: "podcast.clip_markers.load",
            severity: "warning",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    podcastAccountScopeKey,
    trackKey,
    learningLanguage,
    podcastTranscriptRevision,
    podcastClipAvailable,
    podcastClipScopeKey,
    podcastEpisodeId,
  ]);

  const podcastClipPlanController = usePodcastClipPlan({
    learningLanguage,
    transcriptRevision: podcastTranscriptRevision,
    episodeId: podcastEpisodeId,
    audioDurationSeconds: totalAudioSeconds,
    enabled: podcastClipAvailable,
    getObservations: clipPractice.getObservations,
    onConfirmed: async (result) => {
      if (!downloadedPodcastAudioPath || !podcastAccountScopeKey) {
        throw new Error("Downloaded Podcast audio is unavailable.");
      }
      const sync = await materializePodcastClipUploads({
        result,
        scopeKey: podcastAccountScopeKey,
        sourceUri: downloadedPodcastAudioPath,
      });
      const countParams = (count: number) => ({
        count,
        formattedCount: formatter.formatNumber(count),
      });
      showNativeNotice({
        message:
          sync.pending > 0
            ? formatter.formatList(
                [
                  t("podcast:clip.saved", countParams(sync.created)),
                  t(
                    "podcast:clip.materialization.waiting",
                    countParams(sync.pending),
                  ),
                ],
                { style: "short", type: "unit" },
              )
            : describeMessage(
                "podcast:clip.materialization.completeReady",
                countParams(sync.uploaded),
              ),
        tone: "success",
      });
    },
  });
  const loadPodcastClipPlan = podcastClipPlanController.actions.load;
  const togglePodcastClipPlan = useCallback(() => {
    if (!podcastClipAvailable || !contentId) return;
    const key = `podcast:${contentId}`;
    const nextOpen = clipPlanOpenContentKey !== key;
    setClipPlanOpenContentKey(nextOpen ? key : null);
    if (nextOpen) void loadPodcastClipPlan();
  }, [
    clipPlanOpenContentKey,
    contentId,
    loadPodcastClipPlan,
    podcastClipAvailable,
  ]);
  const podcastClipPlanVisible =
    podcastClipAvailable &&
    Boolean(contentId) &&
    clipPlanOpenContentKey === `podcast:${contentId}`;
  const podcastClipCandidateCount =
    podcastClipPlanController.data.plan?.candidate_count ?? 0;

  // Keep the list boundary stable on playback ticks, including with Clips open.
  const studyBasketListHeader = useMemo(
    () =>
      podcastClipPlanVisible ? (
        <PodcastClipPlanCardView controller={podcastClipPlanController} />
      ) : null,
    [
      podcastClipPlanVisible,
      podcastClipPlanController.data.coverage,
      podcastClipPlanController.data.plan,
      podcastClipPlanController.data.snapshot,
      podcastClipPlanController.data.loading,
      podcastClipPlanController.data.saveState,
      podcastClipPlanController.data.error,
      podcastClipPlanController.actions.setCoverage,
      podcastClipPlanController.actions.load,
      podcastClipPlanController.actions.save,
    ],
  );

  const selectedSegment = useMemo(
    () =>
      adjustedSegments.find((segment) => segment.id === selectedSegmentId) ??
      null,
    [adjustedSegments, selectedSegmentId],
  );

  const isPlayerFocused = useIsFocused();
  const reduceMotion = useReducedMotion();
  const wordFocusEnabled =
    normalizedSourceType === "podcast" && podcastWordFocusEnabled === true;
  const playbackClock = {
    position: currentAudioSeconds,
    playing:
      isPlayerFocused && isAudioPlaying && isAudioReady && !isAudioBuffering,
    rate: audioPlaybackRate,
    readPosition: readPlaybackPosition,
  };
  const timedIndex = useTimedSegmentIndex(
    adjustedSegments,
    playbackClock,
    syncTranscriptPosition,
    wordFocusEnabled,
  );
  const activeSegmentIndex = useMemo(
    () =>
      timedIndex ??
      findActiveSegmentIndexByTime(adjustedSegments, currentAudioSeconds, {
        previousIndex: getReusableActiveSegmentPreviousIndex(
          adjustedSegments,
          previousActiveSegmentsRef.current,
          previousActiveSegmentIndexRef.current,
        ),
      }),
    [adjustedSegments, currentAudioSeconds, timedIndex],
  );
  useEffect(() => {
    previousActiveSegmentsRef.current = adjustedSegments;
    previousActiveSegmentIndexRef.current = activeSegmentIndex;
  }, [activeSegmentIndex, adjustedSegments]);
  if (stickyTranscriptContentKeyRef.current !== transcriptListKey) {
    stickyTranscriptContentKeyRef.current = transcriptListKey;
    stickyTranscriptActiveSegmentIndexRef.current = null;
  }
  useEffect(() => {
    if (activeSegmentIndex !== null) {
      stickyTranscriptActiveSegmentIndexRef.current = activeSegmentIndex;
    }
  }, [activeSegmentIndex]);
  const activeSegment =
    activeSegmentIndex === null
      ? null
      : (adjustedSegments[activeSegmentIndex] ?? null);
  const visualActiveSegmentIndex = getMobileUnifiedTranscriptVisualActiveIndex({
    activeIndex: activeSegmentIndex,
    stickyIndex: stickyTranscriptActiveSegmentIndexRef.current,
    segmentCount: adjustedSegments.length,
  });
  const visualActiveSegment =
    visualActiveSegmentIndex === null
      ? null
      : (adjustedSegments[visualActiveSegmentIndex] ?? null);
  const actionSegment = selectedSegment ?? activeSegment;
  // Stick to the highlighted line in gaps, never to a previous chapter's data.
  const focusActionSegment = actionSegment ?? visualActiveSegment;
  const visualActiveSegmentId =
    selectedSegmentId ?? activeSegment?.id ?? visualActiveSegment?.id ?? null;
  const activeTranscriptSegmentIndex =
    visualActiveSegment?.segmentIndex ?? null;

  const clearManualPeek = useCallback(() => {
    setManuallyRevealedSegmentIds(new Set());
  }, []);

  const handleTranscriptVisibilityChange = useCallback(
    (nextVisibility: MobileTranscriptVisibility) => {
      if (transcriptVisibility === nextVisibility) return;
      clearManualPeek();
      setReplayRevealedSegmentIds(new Set());
      if (nextVisibility === "mask") {
        setSelectedSegmentId(null);
      }
      setTranscriptVisibility(nextVisibility);
    },
    [clearManualPeek, transcriptVisibility],
  );

  useEffect(() => {
    clearManualPeek();
  }, [clearManualPeek, contentId, transcriptVisibility]);

  const focusSegment =
    wordFocusEnabled &&
    isPlayerFocused &&
    visualActiveSegment &&
    visualActiveSegment.id === visualActiveSegmentId &&
    (transcriptVisibility === "show" ||
      manuallyRevealedSegmentIds.has(visualActiveSegment.id) ||
      replayRevealedSegmentIds.has(visualActiveSegment.id))
      ? unshiftedSegments[visualActiveSegment.segmentIndex]
      : undefined;
  const wordFocus = usePodcastWordFocus({
    text: focusSegment?.text ?? "",
    spans: focusSegment?.timedSpans,
    start: focusSegment?.startTime ?? 0,
    end: focusSegment?.endTime ?? 0,
    nextStart: focusSegment
      ? unshiftedSegments[focusSegment.segmentIndex + 1]?.startTime
      : undefined,
    reduceMotion,
    ...playbackClock,
    offset: subtitleOffsetSeconds,
  });
  const roundedActivityPositionSeconds = Math.floor(
    Math.max(0, currentAudioSeconds),
  );
  const mediaActivityResource = useMemo<ActivityResourceRef | null>(
    () =>
      normalizedSourceType && contentId
        ? {
            type:
              normalizedSourceType === "podcast"
                ? "podcast_episode"
                : "audiobook_chapter",
            id:
              normalizedSourceType === "audiobook"
                ? audiobookStudyIdentity?.chapterId || contentId
                : contentId,
            title: title || undefined,
            sourceId:
              normalizedSourceType === "audiobook" ? contentId : undefined,
            revision:
              (normalizedSourceType === "podcast"
                ? podcastTranscriptRevision
                : audiobookTranscriptRevision) || undefined,
          }
        : null,
    [
      audiobookStudyIdentity?.chapterId,
      contentId,
      normalizedSourceType,
      title,
      podcastTranscriptRevision,
      audiobookTranscriptRevision,
    ],
  );
  const activitySegments = useMemo(
    () =>
      adjustedSegments.map((segment) => ({
        index: segment.segmentIndex,
        text: segment.text,
        startSeconds: segment.startTime,
        endSeconds: segment.endTime,
      })),
    [adjustedSegments],
  );
  const [activityManualReveal, activityReplayReveal] = useMemo(
    () =>
      [manuallyRevealedSegmentIds, replayRevealedSegmentIds].map(
        (ids) =>
          new Set(
            adjustedSegments
              .filter((segment) => ids.has(segment.id))
              .map((segment) => segment.segmentIndex),
          ),
      ),
    [adjustedSegments, manuallyRevealedSegmentIds, replayRevealedSegmentIds],
  );
  const playerActivityContribution = useMemo(
    () =>
      normalizedSourceType && contentId
        ? createMediaActivityContribution({
            id: "mobile:unified-player",
            platform: "mobile",
            title: title || "Player",
            priority: 50,
            resource: mediaActivityResource!,
            sourceType: normalizedSourceType,
            playback: {
              isPlaying: isAudioPlaying,
              positionSec: roundedActivityPositionSeconds,
              durationSec: totalAudioSeconds,
              playbackRate: audioPlaybackRate,
            },
            transcriptVisibility,
            manuallyRevealedSegmentIndexes: activityManualReveal,
            replayRevealedSegmentIndexes: activityReplayReveal,
            subtitleOffsetSeconds,
            intensiveListening: {
              enabled: true,
              focusedSegmentIndex: activeSegment?.segmentIndex,
              loopMode: loopMode !== "off",
            },
            studyBasket: { count: studyBasket.length, recentItems: [] },
            activeSegmentIndex:
              selectedSegment?.segmentIndex ??
              activeSegment?.segmentIndex ??
              visualActiveSegment?.segmentIndex ??
              0,
            segments: activitySegments,
            selectedLookup: selectedWord
              ? {
                  term: selectedWord,
                  sentenceIndex:
                    selectedSegment?.segmentIndex ??
                    activeSegment?.segmentIndex ??
                    undefined,
                  sentenceText: currentSentenceContext,
                  sourceId: buildLearningSourceId(
                    selectedSegment?.segmentIndex ??
                      activeSegment?.segmentIndex ??
                      0,
                  ),
                }
              : undefined,
          })
        : null,
    [
      activeSegment?.segmentIndex,
      activitySegments,
      audioPlaybackRate,
      activityManualReveal,
      activityReplayReveal,
      loopMode,
      studyBasket.length,
      subtitleOffsetSeconds,
      transcriptVisibility,
      buildLearningSourceId,
      contentId,
      currentSentenceContext,
      isAudioPlaying,
      mediaActivityResource,
      normalizedSourceType,
      roundedActivityPositionSeconds,
      selectedSegment?.segmentIndex,
      selectedWord,
      title,
      totalAudioSeconds,
      visualActiveSegment?.segmentIndex,
    ],
  );

  useFocusedActivitySource(
    "mobile:unified-player",
    playerActivityContribution
      ? {
          contribution: playerActivityContribution,
          role: "primary",
          attention: "focused",
          signature: JSON.stringify([
            mediaActivityResource,
            playerActivityContribution.state,
          ]),
        }
      : null,
  );

  const awaitingABEnd =
    loopMode === "ab" && loopStart !== null && !isABLoopActive;
  const abLoopIntentRef = useRef(0);
  useEffect(
    () => () => {
      abLoopIntentRef.current += 1;
    },
    [playbackSessionKey],
  );
  const clearABLoop = useCallback(() => {
    abLoopIntentRef.current += 1;
    setLoopStart(null);
    setLoopEnd(null);
    setLoopMode((previousMode) =>
      previousMode === "ab" ? "off" : previousMode,
    );
  }, []);
  const loopSegment = loopSegmentId
    ? (adjustedSegments.find((segment) => segment.id === loopSegmentId) ?? null)
    : null;
  const toggleSegmentLoop = useCallback(() => {
    resetReplay();
    if (loopMode === "segment") {
      playMobileHaptic("selection");
      setLoopSegmentId(null);
      setLoopMode("off");
      return;
    }

    const target = focusActionSegment;
    if (!target) {
      showNativeNotice({
        message: describeMessage("player:errors.selectTranscriptLineFirst"),
        tone: "warning",
      });
      return;
    }

    playMobileHaptic("selection");
    clearABLoop();
    setLoopSegmentId(target.id);
    setLoopMode("segment");
  }, [focusActionSegment, clearABLoop, loopMode, resetReplay]);
  const advanceABLoop = useEventCallback(async () => {
    if (isABLoopActive) {
      clearABLoop();
      return;
    }
    const audio = observeAudio();
    const duration = audio.duration || totalAudioSeconds;
    if (
      !audio.ready ||
      !Number.isFinite(duration) ||
      duration < MIN_PODCAST_AB_LOOP_SECONDS
    )
      return;
    const start = awaitingABEnd ? loopStart : null;
    const position = audio.position;
    const problem = getPodcastABLoopPointProblem({ start, position, duration });
    if (problem) {
      showNativeNotice({
        message: t(
          problem === "tooLateForA"
            ? "podcast:review.mobile.loopMoveBack"
            : "podcast:review.mobile.loopMoveForward",
          {
            time: formatter.formatNumber(MIN_PODCAST_AB_LOOP_SECONDS, {
              style: "unit",
              unit: "second",
              unitDisplay: "short",
              maximumFractionDigits: 2,
            }),
          },
        ),
        dedupeKey: problem,
      });
      return;
    }
    playMobileHaptic("selection");
    resetReplay();
    if (start === null) {
      setLoopStart(position);
      setLoopEnd(null);
      setLoopMode("ab");
      return;
    }

    const intent = ++abLoopIntentRef.current;
    const isCurrent = authService.captureLocalAdmissionGuard();
    setLoopEnd(position);
    const seeked = await seekAudio(start, "replay");
    if (!isCurrent() || intent !== abLoopIntentRef.current) return;
    if (!seeked) {
      setLoopEnd(null);
      showNativeNotice({
        message: describeMessage("player:errors.seekAudio"),
        tone: "warning",
        dedupeKey: "unified-player-loop-seek-failed",
      });
      return;
    }
    if (!audio.playing) await resumeAudio("play");
  });

  useEffect(() => {
    if (!isAudioPlaying || activeReplayInfo || replayTransitionActive) return;

    const now = Date.now();
    if (now - lastLoopJumpAtRef.current < 120) return;

    if (loopMode === "segment") {
      const target = loopSegment ?? activeSegment;
      if (!target || currentAudioSeconds < target.endTime - 0.03) return;
      lastLoopJumpAtRef.current = now;
      const canonical = unshiftedSegments[target.segmentIndex];
      const current = authService.captureLocalAdmissionGuard();
      void seekAudio(Math.max(0, target.startTime), "replay").then(
        (applied) => {
          if (applied && current() && canonical) {
            clipPractice.loop({
              ...canonical,
              sentenceIndex: canonical.segmentIndex,
            });
          }
        },
      );
      return;
    }

    if (
      loopMode === "ab" &&
      loopStart != null &&
      loopEnd != null &&
      loopEnd > loopStart &&
      currentAudioSeconds >= loopEnd - 0.03
    ) {
      lastLoopJumpAtRef.current = now;
      const current = authService.captureLocalAdmissionGuard();
      void seekAudio(Math.max(0, loopStart), "replay").then((applied) => {
        if (applied && current())
          clipPractice.loop({ startTime: loopStart, endTime: loopEnd });
      });
    }
  }, [
    activeReplayInfo,
    activeSegment,
    clipPractice,
    currentAudioSeconds,
    isAudioPlaying,
    loopEnd,
    loopMode,
    loopSegment,
    loopStart,
    replayTransitionActive,
    seekAudio,
    unshiftedSegments,
  ]);
  const adjustedSegmentIds = useMemo(
    () => adjustedSegments.map((segment) => segment.id),
    [adjustedSegments],
  );
  const transcriptAutoScrollIndex = useMemo(
    () =>
      getMobileUnifiedTranscriptAutoScrollIndex({
        activeSegmentId: activeSegment?.id ?? null,
        segmentIds: adjustedSegmentIds,
      }),
    [activeSegment?.id, adjustedSegmentIds],
  );

  useEffect(() => {
    if (!selectedSegmentId) return;
    if (!selectedSegment) {
      setSelectedSegmentId(null);
      return;
    }
    if (activeSegment?.id === selectedSegmentId) {
      setSelectedSegmentId(null);
    }
  }, [activeSegment?.id, selectedSegment, selectedSegmentId]);

  const flushPendingTranscriptJump = useCallback(() => {
    const list = transcriptListRef.current;
    const jump = pendingTranscriptJumpRef.current;
    if (!list || !jump) return;
    const { scrollLength, data, startBuffered, endBuffered } = list.getState();
    if (!(scrollLength > 0) || data[jump.index]?.id !== jump.segmentId) return;

    pendingTranscriptJumpRef.current = null;
    // LegendList estimates the full extent and measures the destination window.
    // Jump directly to distant rows rather than animating through the transcript.
    void list.scrollToIndex({
      index: jump.index,
      animated: jump.index >= startBuffered && jump.index <= endBuffered,
      viewPosition: 0.35,
    });
  }, []);

  const requestTranscriptJump = useCallback(
    (segmentId: string, index: number) => {
      lastTranscriptScrollTargetIdRef.current = segmentId;
      pendingTranscriptJumpRef.current = { segmentId, index };
      flushPendingTranscriptJump();
    },
    [flushPendingTranscriptJump],
  );

  useEffect(() => {
    if (
      !shouldAutoScrollMobileUnifiedTranscript({
        targetIndex: transcriptAutoScrollIndex,
        activeSegmentId: activeSegment?.id ?? null,
        lastAutoScrolledSegmentId: lastTranscriptScrollTargetIdRef.current,
        userScrollSuppressed: !transcriptFollowingPlaybackRef.current,
      })
    ) {
      return;
    }
    if (transcriptAutoScrollIndex === null || !activeSegment?.id) return;
    requestTranscriptJump(activeSegment.id, transcriptAutoScrollIndex);
  }, [
    activeSegment?.id,
    requestTranscriptJump,
    transcriptAutoScrollIndex,
    transcriptListKey,
  ]);

  const cancelTranscriptCollocationTimers = useCallback(() => {
    if (transcriptCollocationWindowTimeoutRef.current) {
      clearTimeout(transcriptCollocationWindowTimeoutRef.current);
      transcriptCollocationWindowTimeoutRef.current = null;
    }
    if (transcriptBrowseIdleTimeoutRef.current) {
      clearTimeout(transcriptBrowseIdleTimeoutRef.current);
      transcriptBrowseIdleTimeoutRef.current = null;
    }
  }, []);

  const beginTranscriptBrowse = useCallback(() => {
    // Manual browsing lasts until the user follows a sentence or taps the locator.
    transcriptFollowingPlaybackRef.current = false;
    pendingTranscriptJumpRef.current = null;
    transcriptBrowsingActiveRef.current = true;
    cancelTranscriptCollocationTimers();
  }, [cancelTranscriptCollocationTimers]);

  useEffect(() => {
    if (selectedWord && !inspectorOpenRef.current) {
      inspectorOpenRef.current = true;
      wasAudioPlayingBeforeInspectRef.current = isAudioPlaying;
      if (isAudioPlaying) {
        void pauseAudio();
      }
      return;
    }

    if (!selectedWord && inspectorOpenRef.current) {
      inspectorOpenRef.current = false;
      if (wasAudioPlayingBeforeInspectRef.current) {
        wasAudioPlayingBeforeInspectRef.current = false;
        void resumeAudio();
      }
    }
  }, [isAudioPlaying, pauseAudio, resumeAudio, selectedWord]);

  const loadTranscriptCollocationWindowNow = useCallback(
    (visibleStartIndex: number, visibleEndIndex: number) => {
      const { visibleTexts, aheadTexts } =
        getMobileUnifiedCollocationWindowTexts({
          segments: adjustedSegments,
          visibleStartIndex,
          visibleEndIndex,
          prefetchAhead: collocationLoaderOptions.prefetchAhead,
        });

      if (visibleTexts.length) {
        void loadCollocations(visibleTexts);
      }
      if (aheadTexts.length) {
        prefetchCollocations(aheadTexts);
      }
    },
    [
      adjustedSegments,
      collocationLoaderOptions.prefetchAhead,
      loadCollocations,
      prefetchCollocations,
    ],
  );

  const flushPendingTranscriptCollocationWindow = useCallback(() => {
    if (transcriptCollocationWindowTimeoutRef.current) {
      clearTimeout(transcriptCollocationWindowTimeoutRef.current);
      transcriptCollocationWindowTimeoutRef.current = null;
    }
    const pendingWindow = pendingTranscriptCollocationWindowRef.current;
    pendingTranscriptCollocationWindowRef.current = null;
    if (!pendingWindow) return;
    setVisibleTranscriptWindow((previous) =>
      previous?.visibleStartIndex === pendingWindow.visibleStartIndex &&
      previous.visibleEndIndex === pendingWindow.visibleEndIndex
        ? previous
        : pendingWindow,
    );
    loadTranscriptCollocationWindowNow(
      pendingWindow.visibleStartIndex,
      pendingWindow.visibleEndIndex,
    );
  }, [loadTranscriptCollocationWindowNow]);

  const scheduleTranscriptCollocationWindowLoad = useCallback(
    (visibleStartIndex: number, visibleEndIndex: number) => {
      pendingTranscriptCollocationWindowRef.current = {
        visibleStartIndex,
        visibleEndIndex,
      };

      if (transcriptBrowsingActiveRef.current) {
        return;
      }

      if (transcriptCollocationWindowTimeoutRef.current) {
        clearTimeout(transcriptCollocationWindowTimeoutRef.current);
      }

      transcriptCollocationWindowTimeoutRef.current = setTimeout(
        flushPendingTranscriptCollocationWindow,
        collocationLoaderOptions.windowLoadDebounceMs,
      );
    },
    [
      collocationLoaderOptions.windowLoadDebounceMs,
      flushPendingTranscriptCollocationWindow,
    ],
  );

  const endTranscriptBrowse = useCallback(() => {
    if (transcriptBrowseIdleTimeoutRef.current) {
      clearTimeout(transcriptBrowseIdleTimeoutRef.current);
    }
    transcriptBrowseIdleTimeoutRef.current = setTimeout(() => {
      transcriptBrowseIdleTimeoutRef.current = null;
      transcriptBrowsingActiveRef.current = false;
      flushPendingTranscriptCollocationWindow();
    }, collocationLoaderOptions.windowLoadDebounceMs);
  }, [
    collocationLoaderOptions.windowLoadDebounceMs,
    flushPendingTranscriptCollocationWindow,
  ]);

  const beginTranscriptMomentum = useCallback(() => {
    // Native animated scrollToIndex also emits momentum events. Only a real
    // user drag may transfer scrolling ownership away from playback.
    if (transcriptBrowsingActiveRef.current) beginTranscriptBrowse();
  }, [beginTranscriptBrowse]);

  const endTranscriptMomentum = useCallback(() => {
    if (transcriptBrowsingActiveRef.current) endTranscriptBrowse();
  }, [endTranscriptBrowse]);

  const followTranscriptSegment = useEventCallback((segmentId: string) => {
    const index = adjustedSegmentIds.indexOf(segmentId);
    if (index < 0) return;
    cancelTranscriptCollocationTimers();
    pendingTranscriptCollocationWindowRef.current = null;
    // Explicit sentence navigation takes ownership back from manual browsing,
    // even when the active sentence has not changed.
    transcriptBrowsingActiveRef.current = false;
    transcriptFollowingPlaybackRef.current = true;
    requestTranscriptJump(segmentId, index);
  });

  const returnToPlayingTranscript = useEventCallback(() => {
    const index = transcriptAutoScrollIndex ?? visualActiveSegmentIndex;
    if (index === null) return;
    const segment = adjustedSegments[index];
    if (!segment) return;
    setSelectedSegmentId(null);
    followTranscriptSegment(segment.id);
  });

  useEffect(() => {
    if (!adjustedSegments.length) return;
    loadTranscriptCollocationWindowNow(
      0,
      Math.min(23, adjustedSegments.length - 1),
    );
  }, [adjustedSegments.length, loadTranscriptCollocationWindowNow]);

  useEffect(() => {
    if (activeTranscriptSegmentIndex === null) return;
    const startIndex = Math.max(
      0,
      activeTranscriptSegmentIndex - TRANSCRIPT_COLLOCATION_PREVIEW_RADIUS,
    );
    const endIndex = Math.min(
      adjustedSegments.length - 1,
      activeTranscriptSegmentIndex + TRANSCRIPT_COLLOCATION_PREVIEW_RADIUS,
    );
    const previewTexts = adjustedSegments
      .slice(startIndex, endIndex + 1)
      .map((segment) => segment.text)
      .filter((text) => text.trim().length > 0);
    if (!previewTexts.length) return;
    void loadCollocations(previewTexts);
  }, [activeTranscriptSegmentIndex, adjustedSegments, loadCollocations]);

  const trackLookupItem = useCallback(
    (lookupText: string, segment: SegmentItem, onlyIfMissing = false) => {
      if (
        !normalizedSourceType ||
        !contentId ||
        !learningLanguage ||
        !lookupText.trim()
      )
        return;
      const identity = studyBasketLexicalIdentity(lookupText, learningLanguage);
      const { key } = identity;
      const track = {
        transcriptRevision: selectedRevision,
        mediaRevision: audiobookMediaRevision,
        startTime: segment.startTime,
        endTime: segment.endTime,
      };
      const sourceId = buildLearningSourceId(segment.segmentIndex);

      setLookupItems((prev) => {
        const existingIndex = prev.findIndex((item) => item.key === key);
        if (existingIndex >= 0) {
          if (onlyIfMissing) return prev;
          const next = [...prev];
          const existing = next[existingIndex];
          next[existingIndex] = {
            ...existing,
            ...track,
            sentence: segment.text || existing.sentence,
            sentenceIndex: segment.segmentIndex,
            sourceId,
            count: existing.count + 1,
          };
          return next;
        }

        return [
          {
            ...identity,
            ...track,
            text: lookupText.trim(),
            sentence: segment.text || "",
            sentenceIndex: segment.segmentIndex,
            sourceId,
            count: 1,
          },
          ...prev,
        ];
      });
    },
    [
      buildLearningSourceId,
      contentId,
      normalizedSourceType,
      learningLanguage,
      selectedRevision,
      audiobookMediaRevision,
      setLookupItems,
    ],
  );

  const changePlaybackRate = (rate: number) => {
    if (setAudioPlaybackRate(rate) && normalizedSourceType === "podcast") {
      setPodcastSpeed(rate);
    }
  };

  useAssistantPlayback(
    "mobile:unified-player",
    isPlayerFocused && isAudioReady && playbackSessionKey ? trackKey : null,
    {
      learningLanguage,
      observe: observeAudio,
      play: async () => {
        await resumeAudio("play");
      },
      pause: async () => {
        await pauseAudio();
      },
      seek: async (seconds) => {
        await seekAudio(seconds);
      },
      rate: changePlaybackRate,
      saveWord:
        normalizedSourceType === "podcast" &&
        learningLanguage &&
        studyBasketServerReady
          ? (word, segment) => {
              const current = adjustedSegments.find(
                (row) => row.segmentIndex === segment.index,
              );
              if (!current) return false;
              trackLookupItem(word, current, true);
              return true;
            }
          : undefined,
    },
  );

  // Playback ticks change the event-time scene, not the rendered transcript.
  const handleContextualWordClick = useEventCallback(
    (
      word: string,
      sentence: string,
      keyWord?: string,
      directSegment?: SegmentItem,
      lookupOrigin?: LookupOrigin,
    ) => {
      if (!normalizedSourceType || !contentId || !learningLanguage) return;
      const segment = directSegment || selectedSegment || activeSegment;
      const segmentIndex = segment?.segmentIndex ?? 0;
      const segmentPosition = Math.max(
        0,
        adjustedSegments.findIndex(
          (candidate) => candidate.segmentIndex === segmentIndex,
        ),
      );
      setExtraContext({
        prevSentence:
          segmentPosition > 0
            ? adjustedSegments[segmentPosition - 1]?.text || null
            : null,
        nextSentence:
          segmentPosition < adjustedSegments.length - 1
            ? adjustedSegments[segmentPosition + 1]?.text || null
            : null,
      });
      openLookup({
        text: word,
        sentence,
        keyWord,
        sceneKind: normalizedSourceType,
        source: {
          ...subtitleLookupSource(
            contentLanguage,
            learningLanguage,
            selectedRevision,
          ),
          sourceType: normalizedSourceType,
          resourceId: mediaActivityResource?.id || contentId,
          sourceId: buildLearningSourceId(segmentIndex),
          sourceTitle: title || null,
        },
        location: {
          segmentIndex,
          startSeconds: segment?.startTime,
          endSeconds: segment?.endTime,
          positionSeconds: currentAudioSeconds,
        },
        contextWindow: adjustedSegments
          .slice(Math.max(0, segmentPosition - 3), segmentPosition + 4)
          .map((candidate) => ({
            text: candidate.text,
            index: candidate.segmentIndex,
            startSeconds: candidate.startTime,
            endSeconds: candidate.endTime,
          })),
        lookupOrigin,
      });
      if (mediaActivityResource) {
        mediaActivity.lookupOpened({
          sourceId: "mobile:unified-player",
          resource: mediaActivityResource,
          term: word,
          keyWord,
          sentence,
          sentenceIndex: segmentIndex,
          startSec: segment?.startTime,
          endSec: segment?.endTime,
        });
      }
    },
  );

  const renderInteractiveSegmentText = useCallback(
    (
      segment: SegmentItem,
      selected: boolean,
      _rowIndex: number,
      state: {
        playbackActive: boolean;
        focusReading: boolean;
        collocationPreviewActive: boolean;
        transcriptTextHidden: boolean;
        transcriptRevealed: boolean;
      },
    ) => {
      return (
        <InteractiveSegmentText
          learningLanguage={learningLanguage}
          segment={segment}
          selected={selected}
          playbackActive={state.playbackActive}
          focusReading={state.focusReading}
          transcriptTextHidden={state.transcriptTextHidden}
          transcriptRevealed={state.transcriptRevealed}
          collocationPreviewActive={state.collocationPreviewActive}
          collocationStore={collocationStore}
          collocationDisplayLevel={collocationDisplayLevel}
          activeWordbookSet={activeWordbookSet}
          activeWordbookPhraseSet={activeWordbookPhraseSet}
          globalStudyWordSet={mergedStudyHighlights.wordSet}
          globalStudyPhraseSet={mergedStudyHighlights.phraseSet}
          knownWords={sessionKnownWords}
          setSelectedSegmentId={setSelectedSegmentId}
          setGlobalStudyWordSet={setGlobalStudyWordSet}
          setGlobalStudyPhraseSet={setGlobalStudyPhraseSet}
          trackLookupItem={trackLookupItem}
          handleWordClick={handleContextualWordClick}
        />
      );
    },
    [
      activeWordbookSet,
      activeWordbookPhraseSet,
      collocationStore,
      collocationDisplayLevel,
      handleContextualWordClick,
      learningLanguage,
      mergedStudyHighlights,
      sessionKnownWords,
      trackLookupItem,
    ],
  );

  const buildReviewPayload = useCallback(
    (item: { text: string; segmentIndex: number }) => {
      if (!learningLanguage) throw new Error("unsupported_language");
      return {
        learning_language: learningLanguage,
        source_id: buildLearningSourceId(item.segmentIndex),
        sentence_index: Math.max(0, item.segmentIndex),
        sentence_text: item.text.trim(),
        difficulty_type: "vocabulary",
        enrollment_reason: "explicit_sentence" as const,
      };
    },
    [buildLearningSourceId, learningLanguage],
  );

  const addToReviewMutation = useMutation({
    mutationFn: (item: { text: string; segmentIndex: number }) => {
      const normalized = item.text.trim();
      if (!normalized) {
        throw new Error("Empty text");
      }
      return reviewApi.create(buildReviewPayload(item));
    },
    onSuccess: () => {
      showNativeNotice({
        message: describeMessage("player:notices.selectionAdded"),
        tone: "success",
      });
    },
    onError: (mutationError) => {
      void showNativeAlert(
        getMobileActionFailureFeedback(
          mutationError,
          {
            titleDescriptor: describeMessage(
              "player:errors.selectionReviewTitle",
            ),
            messageDescriptor: describeMessage(
              "player:errors.selectionReviewMessage",
            ),
          },
          { operation: "player.review.add_selection" },
        ),
      );
    },
  });

  const addCollectedToReviewMutation = useMutation({
    mutationFn: async () => {
      const bucket = new Map<string, StudyBasketItem | BookmarkedSentence>();

      studyBasket.forEach((item) => {
        bucket.set(item.id, item);
      });
      bookmarkedSentences.forEach((item) => {
        bucket.set(item.id, item);
      });

      if (bucket.size === 0) {
        throw new Error("No collected items");
      }

      const results = await Promise.allSettled(
        Array.from(bucket.values(), async (item) => {
          await reviewApi.create(buildReviewPayload(item));
          return item.id;
        }),
      );
      const succeededIds = results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      const failedResults = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );

      if (succeededIds.length === 0 && failedResults[0]) {
        throw failedResults[0].reason;
      }

      return {
        total: bucket.size,
        succeededIds,
        failedCount: failedResults.length,
        firstFailure: failedResults[0]?.reason,
      };
    },
    onSuccess: ({ total, succeededIds, failedCount, firstFailure }) => {
      const succeededIdSet = new Set(succeededIds);
      setStudyBasket((current) =>
        current.filter((item) => !succeededIdSet.has(item.id)),
      );
      setBookmarkedSentences((current) =>
        current.filter((item) => !succeededIdSet.has(item.id)),
      );
      trackEvent({
        event_name: "unified_player_batch_add_review",
        module: "player",
        action: "batch_add_review",
        source_type: normalizedSourceType || undefined,
        content_id: contentId,
        count: succeededIds.length,
      });

      if (failedCount > 0) {
        reportMobileActionFailure(firstFailure, {
          operation: "player.review.add_collected",
          severity: "warning",
        });
        showNativeNotice({
          title: describeMessage("player:errors.collectedPartialTitle"),
          message: describeMessage("player:errors.collectedPartialMessage", {
            count: failedCount,
            succeeded: formatter.formatNumber(succeededIds.length),
            total: formatter.formatNumber(total),
            failed: formatter.formatNumber(failedCount),
          }),
          tone: "warning",
          durationMs: 6000,
        });
        return;
      }

      showNativeNotice({
        message: describeMessage("player:notices.collectedAdded", {
          count: succeededIds.length,
          formattedCount: formatter.formatNumber(succeededIds.length),
        }),
        tone: "success",
      });
    },
    onError: (mutationError) => {
      if (
        mutationError instanceof Error &&
        mutationError.message === "No collected items"
      ) {
        showNativeNotice({
          message: describeMessage("player:errors.collectFirst"),
          tone: "warning",
        });
        return;
      }
      void showNativeAlert(
        getMobileActionFailureFeedback(
          mutationError,
          {
            titleDescriptor: describeMessage(
              "player:errors.collectedFailedTitle",
            ),
            messageDescriptor: describeMessage(
              "player:errors.collectedFailedMessage",
            ),
          },
          { operation: "player.review.add_collected" },
        ),
      );
    },
  });

  const openAudiobookPlayer = useCallback(
    (startAt?: number) => {
      if (normalizedSourceType !== "audiobook" || !contentId) {
        return;
      }

      const startAtParam =
        typeof startAt === "number" && Number.isFinite(startAt)
          ? Math.max(0, startAt)
          : undefined;

      trackEvent({
        event_name: "unified_player_open_native",
        module: "player",
        action: "open_native",
        source_type: "audiobook",
        content_id: contentId,
        position_seconds: startAtParam,
      });
      router.push({
        pathname: "/audiobook/[bookId]",
        params: {
          bookId: contentId,
          ...(startAtParam !== undefined
            ? { startAt: String(startAtParam) }
            : {}),
        },
      });
    },
    [contentId, normalizedSourceType, router],
  );

  const revealReplayWindow = useCallback(
    (startSeconds: number, endSeconds: number) => {
      if (transcriptVisibility !== "mask" || !revealContextOnFinalReplay) {
        return;
      }
      const segmentIds = getMobileReplayWindowSegmentIds(adjustedSegments, {
        startSeconds,
        endSeconds,
      });
      if (!segmentIds.length) return;
      setReplayRevealedSegmentIds((current) => {
        const next = new Set(current);
        segmentIds.forEach((segmentId) => next.add(segmentId));
        return next;
      });
    },
    [adjustedSegments, revealContextOnFinalReplay, transcriptVisibility],
  );

  const markUnclear = (targetSegment: SegmentItem) => {
    const duplicate = unclearMarks.some(
      (mark) =>
        mark.text === targetSegment.text &&
        Math.abs(mark.markTime - targetSegment.startTime) < 0.1,
    );
    if (!duplicate) {
      playMobileHaptic("selection");
      const markId = `${targetSegment.id}-${Date.now()}`;
      setUnclearMarks((prev) =>
        [
          ...prev,
          {
            id: markId,
            mediaRevision: audiobookStudyIdentity?.mediaRevision,
            transcriptRevision: selectedRevision,
            text: targetSegment.text,
            markTime: targetSegment.startTime,
            sentenceIndex: targetSegment.segmentIndex,
            sourceId: buildLearningSourceId(targetSegment.segmentIndex),
            startTime: targetSegment.startTime,
            endTime: targetSegment.endTime,
            markCount: 1,
            jumpCount: 0,
            lastMarkedAt: new Date().toISOString(),
            autoReplayCountUsed: Math.max(0, unclearMarkAutoReplayCount),
          },
        ].sort((a, b) => a.markTime - b.markTime),
      );
    }
    if (mediaActivityResource) {
      mediaActivity.unclearMarked({
        sourceId: "mobile:unified-player",
        resource: mediaActivityResource,
        sentenceIndex: targetSegment.segmentIndex,
        sentence: targetSegment.text,
        startSec: targetSegment.startTime,
        endSec: targetSegment.endTime,
      });
    }
    trackEvent({
      event_name: "unified_player_mark_unclear",
      module: "player",
      action: "mark_unclear",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
      session_id: podcastAnalyticsSessionId,
      position_seconds: targetSegment.startTime,
    });
    if (unclearMarkAutoReplayCount > 0) {
      void startSegmentReplay(
        targetSegment,
        targetSegment.id,
        "programmatic",
        "unclear_auto_replay",
      );
    }
  };

  const findSegmentForMark = useCallback(
    (mark: UnclearMark) => {
      const byTime = adjustedSegments.find(
        (segment) =>
          mark.markTime >= segment.startTime - 0.2 &&
          mark.markTime <= segment.endTime + 0.2,
      );
      if (byTime) return byTime;
      return (
        adjustedSegments.find((segment) => segment.text === mark.text) || null
      );
    },
    [adjustedSegments],
  );

  const startSegmentReplay = useCallback(
    async (
      segment: SegmentItem,
      targetId: string,
      trigger: MediaReplayTrigger,
      triggerDetail?: string,
      offsetStart = true,
    ) => {
      const replayStart = offsetStart
        ? Math.max(0, segment.startTime - DEFAULT_UNCLEAR_REWIND_SECONDS)
        : Math.max(0, segment.startTime);
      const replayEnd = Math.max(
        replayStart + 0.3,
        segment.endTime || replayStart + DEFAULT_SEGMENT_REPLAY_SPAN_SECONDS,
      );

      if (!hasAudioPlayer()) {
        if (normalizedSourceType === "audiobook") {
          openAudiobookPlayer(replayStart);
        } else {
          showNativeNotice({
            title: describeMessage("player:errors.audioUnavailableTitle"),
            message: describeMessage("player:errors.audioUnavailableMessage"),
            tone: "warning",
          });
        }
        return;
      }

      followTranscriptSegment(segment.id);
      const totalLoops = getMobileReplayTotalPlays(unclearMarkAutoReplayCount);
      if (transcriptVisibility === "show") {
        setSelectedSegmentId(segment.id);
      }
      if (totalLoops === 1) {
        revealReplayWindow(replayStart, replayEnd);
      }
      setActiveReplayInfo({
        targetId,
        remainingLoops: totalLoops,
        startSeconds: replayStart,
        endSeconds: replayEnd,
      });

      const seekApplied = await seekAudio(replayStart, "replay");
      if (!seekApplied) {
        setActiveReplayInfo(null);
        return;
      }
      const playbackResumed = await resumeAudio("play");
      if (!playbackResumed) {
        setActiveReplayInfo(null);
        return;
      }

      if (mediaActivityResource) {
        mediaActivity.segmentReplayed({
          sourceId: "mobile:unified-player",
          resource: mediaActivityResource,
          segmentIndex: segment.segmentIndex,
          startSec: replayStart,
          endSec: replayEnd,
          trigger,
          triggerDetail,
        });
      }

      trackEvent({
        event_name: "unified_player_replay_start",
        module: "player",
        action: "replay_start",
        source_type: normalizedSourceType || undefined,
        content_id: contentId,
        session_id: podcastAnalyticsSessionId,
        position_seconds: replayStart,
        attributes: {
          target_id: targetId,
          replay_end_seconds: replayEnd,
          total_plays: totalLoops,
          sentence_index: segment.segmentIndex,
          trigger: triggerDetail,
        },
      });
    },
    [
      contentId,
      normalizedSourceType,
      followTranscriptSegment,
      hasAudioPlayer,
      mediaActivityResource,
      openAudiobookPlayer,
      podcastAnalyticsSessionId,
      resumeAudio,
      revealReplayWindow,
      seekAudio,
      transcriptVisibility,
      unclearMarkAutoReplayCount,
    ],
  );

  useEffect(() => {
    if (!activeReplayInfo || !isAudioPlaying || replayTransitionActive) {
      return;
    }
    const replaySegment = adjustedSegments.find(
      (segment) => segment.id === activeReplayInfo.targetId,
    );
    if (!replaySegment) {
      setActiveReplayInfo(null);
      return;
    }

    const replayStart = activeReplayInfo.startSeconds;
    const replayEnd = activeReplayInfo.endSeconds;

    if (currentAudioSeconds < replayEnd - 0.05) {
      return;
    }

    setReplayTransitionActive(true);
    const completion = getMobileUnifiedReplayTransitionCompletion({
      remainingLoops: activeReplayInfo.remainingLoops,
    });
    if (completion.nextReplayInfo) {
      if (completion.nextReplayInfo.remainingLoops === 1) {
        revealReplayWindow(replayStart, replayEnd);
      }
      setActiveReplayInfo((prev) =>
        prev
          ? {
              ...prev,
              remainingLoops: completion.nextReplayInfo.remainingLoops,
            }
          : prev,
      );
      void seekAudio(replayStart, "replay");
      setTimeout(() => {
        setReplayTransitionActive(false);
      }, 120);
      return;
    }

    setActiveReplayInfo(null);
    if (completion.shouldPublishTransitionReset) {
      setReplayTransitionActive(false);
    }
    if (completion.shouldPauseAfterFinalLoop) {
      void pauseAudio().finally(() => {
        if (completion.shouldSeekToStart) {
          void seekAudio(replayStart, "replay");
        }
      });
    }
  }, [
    activeReplayInfo,
    adjustedSegments,
    currentAudioSeconds,
    isAudioPlaying,
    pauseAudio,
    replayTransitionActive,
    revealReplayWindow,
    seekAudio,
  ]);

  const seekWithActivity = useEventCallback(
    async (
      targetSeconds: number,
      trigger: "seek" | "skip" | "keyboard" | "touch" | "programmatic",
      triggerDetail?: string,
    ) => {
      if (adjustment.activeAdjustment) adjustment.collapseAdjustmentControl();
      const fromSec = Math.max(0, audioPositionSecondsRef.current);
      const current = authService.captureLocalAdmissionGuard();
      const boundedTarget = Math.max(
        0,
        totalAudioSeconds > 0
          ? Math.min(targetSeconds, totalAudioSeconds)
          : targetSeconds,
      );
      const applied = await seekAudio(boundedTarget);
      if (
        applied &&
        current() &&
        mediaActivityResource &&
        boundedTarget < fromSec - 0.05
      ) {
        if (
          trigger !== "programmatic" &&
          (triggerDetail === "progress_bar" ||
            triggerDetail === "skip_back_15" ||
            triggerDetail === "transcript_segment")
        ) {
          const index = findActiveSegmentIndex(
            boundedTarget,
            practiceSegmentLookup,
            0.05,
          );
          const target = adjustedSegments[index];
          const canonical = unshiftedSegments[index];
          if (
            target &&
            canonical &&
            boundedTarget >= target.startTime - 0.05 &&
            boundedTarget <= target.endTime + 0.05
          ) {
            clipPractice.returnTo({
              ...canonical,
              sentenceIndex: canonical.segmentIndex,
            });
          }
        }
        mediaActivity.playbackRewound({
          sourceId: "mobile:unified-player",
          resource: mediaActivityResource,
          fromSec,
          toSec: boundedTarget,
          trigger,
          triggerDetail,
        });
      }
      return applied;
    },
  );

  const seekFromProgress = useEventCallback(async (millis: number) => {
    await seekWithActivity(millis / 1000, "seek", "progress_bar");
  });

  const focusBasketLookup = useEventCallback((item: LookupItem) => {
    const target = adjustedSegments.find(
      (segment) => segment.segmentIndex === item.sentenceIndex,
    );
    if (!target) return;
    followTranscriptSegment(target.id);
    setSelectedSegmentId(target.id);
    void seekWithActivity(target.startTime, "touch", "study_basket_lookup");
  });
  const removeBasketLookup = useEventCallback((key: string) => {
    setLookupItems((previous) => previous.filter((item) => item.key !== key));
  });
  const focusBasketBookmark = useEventCallback((item: BookmarkedSentence) => {
    followTranscriptSegment(item.id);
    setSelectedSegmentId(item.id);
    void seekWithActivity(item.startTime, "touch", "study_basket_bookmark");
  });
  const removeBasketBookmark = useEventCallback((id: string) => {
    setBookmarkedSentences((previous) =>
      previous.filter((entry) => entry.id !== id),
    );
  });
  const playBasketUnclearMark = useEventCallback(
    (mark: UnclearMark, playbackRate: number = 1) => {
      const target = findSegmentForMark(mark);
      if (!target) {
        showNativeNotice({
          message: describeMessage("player:errors.selectTranscriptReplay"),
          tone: "warning",
        });
        return;
      }
      changePlaybackRate(playbackRate);
      setUnclearMarks((previous) =>
        previous.map((entry) =>
          entry.id === mark.id
            ? { ...entry, jumpCount: (entry.jumpCount ?? 0) + 1 }
            : entry,
        ),
      );
      void startSegmentReplay(
        target,
        target.id,
        "button",
        "unclear_mark_replay",
      );
    },
  );

  const removeUnclearMark = useEventCallback((markId: string) => {
    setUnclearMarks((prev) => prev.filter((mark) => mark.id !== markId));
    trackEvent({
      event_name: "unified_player_remove_unclear",
      module: "player",
      action: "remove_unclear",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
      attributes: { mark_id: markId },
    });
  });

  const addSelectionToBasket = () => {
    const targetSegment = actionSegment;
    if (!targetSegment) {
      showNativeNotice({
        message: describeMessage("player:errors.selectSentenceFirst"),
        tone: "warning",
      });
      return;
    }
    setStudyBasket((prev) => {
      if (prev.some((item) => item.id === targetSegment.id)) {
        return prev;
      }
      return [
        ...prev,
        {
          id: targetSegment.id,
          mediaRevision: audiobookStudyIdentity?.mediaRevision,
          transcriptRevision: selectedRevision,
          text: targetSegment.text,
          startTime: targetSegment.startTime,
          endTime: targetSegment.endTime,
          segmentIndex: targetSegment.segmentIndex,
        },
      ];
    });
    trackEvent({
      event_name: "unified_player_basket_add",
      module: "player",
      action: "basket_add",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
      session_id: podcastAnalyticsSessionId,
      position_seconds: targetSegment.startTime,
    });
  };

  const toggleSelectedBookmark = () => {
    const targetSegment = actionSegment;
    if (!targetSegment) {
      showNativeNotice({
        message: describeMessage("player:errors.selectSentenceFirst"),
        tone: "warning",
      });
      return;
    }

    const exists = bookmarkedSentences.some(
      (item) => item.id === targetSegment.id,
    );

    setBookmarkedSentences((prev) => {
      if (prev.some((item) => item.id === targetSegment.id)) {
        return prev.filter((item) => item.id !== targetSegment.id);
      }
      return [
        {
          id: targetSegment.id,
          mediaRevision: audiobookStudyIdentity?.mediaRevision,
          transcriptRevision: selectedRevision,
          text: targetSegment.text,
          startTime: targetSegment.startTime,
          endTime: targetSegment.endTime,
          segmentIndex: targetSegment.segmentIndex,
        },
        ...prev,
      ];
    });
    playMobileHaptic("selection");
    if (!exists && mediaActivityResource) {
      mediaActivity.sentenceBookmarked({
        sourceId: "mobile:unified-player",
        resource: mediaActivityResource,
        sentenceIndex: targetSegment.segmentIndex,
        sentence: targetSegment.text,
        startSec: targetSegment.startTime,
        endSec: targetSegment.endTime,
      });
    }

    trackEvent({
      event_name: "unified_player_bookmark_toggle",
      module: "player",
      action: exists ? "bookmark_remove" : "bookmark_add",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
      session_id: podcastAnalyticsSessionId,
      position_seconds: targetSegment.startTime,
      attributes: {
        segment_id: targetSegment.id,
        segment_index: targetSegment.segmentIndex,
      },
    });
  };

  const toggleSegmentBookmark = useCallback(
    (targetSegment: SegmentItem) => {
      const exists = bookmarkedSentences.some(
        (item) => item.id === targetSegment.id,
      );

      setBookmarkedSentences((prev) => {
        if (prev.some((item) => item.id === targetSegment.id)) {
          return prev.filter((item) => item.id !== targetSegment.id);
        }
        return [
          {
            id: targetSegment.id,
            mediaRevision: audiobookStudyIdentity?.mediaRevision,
            transcriptRevision: selectedRevision,
            text: targetSegment.text,
            startTime: targetSegment.startTime,
            endTime: targetSegment.endTime,
            segmentIndex: targetSegment.segmentIndex,
          },
          ...prev,
        ];
      });
      playMobileHaptic("selection");
      if (!exists && mediaActivityResource) {
        mediaActivity.sentenceBookmarked({
          sourceId: "mobile:unified-player",
          resource: mediaActivityResource,
          sentenceIndex: targetSegment.segmentIndex,
          sentence: targetSegment.text,
          startSec: targetSegment.startTime,
          endSec: targetSegment.endTime,
        });
      }

      trackEvent({
        event_name: "unified_player_bookmark_toggle",
        module: "player",
        action: exists ? "bookmark_remove" : "bookmark_add",
        source_type: normalizedSourceType || undefined,
        content_id: contentId,
        session_id: podcastAnalyticsSessionId,
        position_seconds: targetSegment.startTime,
        attributes: {
          segment_id: targetSegment.id,
          segment_index: targetSegment.segmentIndex,
        },
      });
    },
    [
      audiobookStudyIdentity,
      selectedRevision,
      bookmarkedSentences,
      contentId,
      mediaActivityResource,
      normalizedSourceType,
      podcastAnalyticsSessionId,
      setBookmarkedSentences,
    ],
  );

  const togglePodcastClip = useCallback(
    (targetSegment: SegmentItem) => {
      if (
        !learningLanguage ||
        !podcastClipAvailable ||
        !podcastClipScopeKey ||
        !Number.isInteger(podcastEpisodeId) ||
        podcastEpisodeId <= 0
      ) {
        return;
      }
      const segmentIndex = targetSegment.segmentIndex;
      const current = markerGuard.current;
      if (!current()) return;
      const existing = manualClipEvidenceBySegment.get(segmentIndex);
      const evidenceKey =
        existing?.evidenceKey ??
        `manual:${podcastClipScopeKey}:${podcastTranscriptRevision ?? "und"}:segment:${segmentIndex}`;
      const positionSeconds = Math.max(0, currentAudioSeconds || 0);
      setManualClipEvidenceBySegment((current) => {
        const next = new Map(current);
        if (existing) next.delete(segmentIndex);
        else next.set(segmentIndex, { evidenceKey, positionSeconds });
        return next;
      });
      const request = existing
        ? podcastReviewApi.removeEvidence(
            podcastEpisodeId,
            podcastClipScopeKey,
            evidenceKey,
            learningLanguage,
          )
        : podcastReviewApi.putEvidence(podcastEpisodeId, {
            learning_language: learningLanguage,
            transcript_revision: podcastTranscriptRevision,
            session_key: podcastClipScopeKey,
            evidence_key: evidenceKey,
            kind: "manual_clip",
            observed_at: new Date().toISOString(),
            position_seconds: positionSeconds,
            sentence_index: segmentIndex,
            sentence_text: targetSegment.text,
            occurrence_count: 1,
            metadata: {
              input_mode: "intensive_listening",
              client: Platform.OS,
            },
          });
      void request
        .then(() => {
          if (!current()) return;
          playMobileHaptic("confirm", current);
          showNativeNotice({
            message: describeMessage(
              existing
                ? "player:notices.clipRemoved"
                : "player:notices.clipMarked",
            ),
            tone: "success",
          });
        })
        .catch((clipError: unknown) => {
          if (!current()) return;
          setManualClipEvidenceBySegment((current) => {
            const next = new Map(current);
            if (existing) next.set(segmentIndex, existing);
            else next.delete(segmentIndex);
            return next;
          });
          reportMobileActionFailure(clipError, {
            operation: existing
              ? "podcast.clip_marker.remove"
              : "podcast.clip_marker.add",
          });
          showNativeNotice({
            title: describeMessage("player:errors.clipMarkerTitle"),
            message: describeMessage("player:errors.clipMarkerMessage"),
            tone: "warning",
            durationMs: 6000,
          });
        });
    },
    [
      currentAudioSeconds,
      manualClipEvidenceBySegment,
      learningLanguage,
      podcastTranscriptRevision,
      podcastClipAvailable,
      podcastClipScopeKey,
      podcastEpisodeId,
    ],
  );

  const onMarkAsKnown = useCallback(
    async (word: string) => {
      const current = authService.captureLocalAdmissionGuard();
      if (!learningLanguage) return false;
      const mastery = await lexicalMasteryApi.set({
        ...lexicalFields(word, learningLanguage),
        text: word,
        mastered: true,
      });
      if (!current() || latestTrack.current !== trackKey) return false;
      playMobileHaptic("confirm", current);
      const canonicalText = mastery.canonical_text;
      recordLookupInteraction({
        type: "vocabulary_mastery_changed",
        mastered: true,
      });
      setSessionKnownWords((prev) => new Set(prev).add(canonicalText));
      setGlobalStudyWordSet((prev) => {
        if (!prev.has(canonicalText)) return prev;
        const next = new Set(prev);
        next.delete(canonicalText);
        return next;
      });
      setGlobalStudyPhraseSet((prev) => {
        if (!prev.has(canonicalText)) return prev;
        const next = new Set(prev);
        next.delete(canonicalText);
        return next;
      });
      void refreshActiveWordbookSnapshot().catch((error) => {
        reportMobileActionFailure(error, {
          operation: "player.active_wordbook.refresh_after_mastery",
          severity: "warning",
        });
      });
      return true;
    },
    [recordLookupInteraction, learningLanguage, trackKey],
  );

  const onAddWordToReview = useCallback(
    async (word: string) => {
      const current = authService.captureLocalAdmissionGuard();
      if (!learningLanguage) return false;
      const mastery = await lexicalMasteryApi.set({
        ...lexicalFields(word, learningLanguage),
        text: word,
        mastered: false,
      });
      if (!current() || latestTrack.current !== trackKey) return false;
      playMobileHaptic("confirm", current);
      recordLookupInteraction({ type: "vocabulary_review_enrolled" });
      setSessionKnownWords((prev) => {
        const next = new Set(prev);
        next.delete(mastery.canonical_text);
        return next;
      });
      void refreshActiveWordbookSnapshot().catch((error) => {
        reportMobileActionFailure(error, {
          operation: "player.active_wordbook.refresh_after_review_add",
          severity: "warning",
        });
      });
      return true;
    },
    [recordLookupInteraction, learningLanguage, trackKey],
  );

  const bookmarkedSegmentIds = useMemo(
    () => new Set(bookmarkedSentences.map((item) => item.id)),
    [bookmarkedSentences],
  );
  const focusActionSegmentBookmarked = Boolean(
    focusActionSegment && bookmarkedSegmentIds.has(focusActionSegment.id),
  );
  const focusActionSegmentClipped = Boolean(
    focusActionSegment &&
    manualClipEvidenceBySegment.has(focusActionSegment.segmentIndex),
  );
  const isPodcast = normalizedSourceType === "podcast";
  const headerTitle =
    audiobookChapter?.title ||
    title ||
    t(isPodcast ? "podcast:title" : "player:status.audiobook");
  const hasPlaybackUrl = Boolean(playbackUrl);
  const showAudioControls = hasPlaybackUrl || playbackAccessPending;
  const hasTranscript = adjustedSegments.length > 0;
  const transcriptActionsExpanded = isPodcast
    ? podcastTranscriptActionsExpanded
    : audiobookTranscriptActionsExpanded;
  const showTranscriptActions = hasTranscript && transcriptActionsExpanded;
  const TranscriptChevron = transcriptActionsExpanded ? ChevronDown : ChevronUp;
  const segmentLoopActive = loopMode === "segment";
  const LoopIcon = segmentLoopActive ? Repeat1 : Repeat;
  const audioFallbackState = getMobileUnifiedAudioFallbackMessage({
    audioLoadFailed,
    playbackAccessPending,
    hasPlaybackUrl,
  });
  const audioFallbackMessage = insecureAudio
    ? null
    : audioFallbackState === "load_failed"
      ? t("player:status.audioLoadFailed")
      : audioFallbackState === "missing" && !restrictionError
        ? t("player:status.audioMissing")
        : null;
  const audioControlsState = getMobileUnifiedAudioControlsState({
    hasAudioPlayer: hasPlaybackUrl && !audioLoadFailed && hasAudioPlayer(),
    isAudioBuffering,
    isAudioReady: hasPlaybackUrl && isAudioReady,
    replayTransitionActive,
  });
  // Show the initial rows' collocations even before native viewability or the
  // audio clock supplies a position. After that, only the settled viewport
  // adds previews beyond the playback neighborhood and individual reveals.
  const previewStartIndex = visibleTranscriptWindow?.visibleStartIndex ?? 0;
  const previewEndIndex =
    visibleTranscriptWindow?.visibleEndIndex ??
    TRANSCRIPT_INITIAL_PREVIEW_ROWS - 1;
  const handleTranscriptSegmentPress = useCallback(
    (segment: SegmentItem) => {
      if (transcriptVisibility === "mask") {
        if (replayRevealedSegmentIds.has(segment.id)) return;
        const canonical = unshiftedSegments[segment.segmentIndex];
        if (canonical)
          clipPractice.reveal({
            ...canonical,
            sentenceIndex: canonical.segmentIndex,
          });
        setManuallyRevealedSegmentIds((previous) =>
          previous.has(segment.id)
            ? previous
            : new Set([...previous, segment.id]),
        );
        return;
      }

      followTranscriptSegment(segment.id);
      setSelectedSegmentId(segment.id);
      if (transcriptManualSeekFrameRef.current !== null) {
        cancelAnimationFrame(transcriptManualSeekFrameRef.current);
      }
      transcriptManualSeekFrameRef.current = requestAnimationFrame(() => {
        transcriptManualSeekFrameRef.current = null;
        void seekWithActivity(segment.startTime, "touch", "transcript_segment");
      });
    },
    [
      clipPractice,
      followTranscriptSegment,
      replayRevealedSegmentIds,
      seekWithActivity,
      transcriptVisibility,
      unshiftedSegments,
    ],
  );
  const handleTranscriptViewableItemsChanged = useCallback(
    ({ viewableItems }: OnViewableItemsChangedInfo<SegmentItem>) => {
      const visibleIndices = viewableItems
        .map((item) => item.index)
        .filter((index): index is number => typeof index === "number")
        .sort((left, right) => left - right);
      const firstVisibleIndex = visibleIndices[0];
      const lastVisibleIndex = visibleIndices[visibleIndices.length - 1];
      if (
        typeof firstVisibleIndex !== "number" ||
        typeof lastVisibleIndex !== "number"
      ) {
        return;
      }
      scheduleTranscriptCollocationWindowLoad(
        firstVisibleIndex,
        lastVisibleIndex,
      );
    },
    [scheduleTranscriptCollocationWindowLoad],
  );
  // LegendList caches mounted cells by item data and extraData, so also use
  // this memoized callback to invalidate the cells when presentation changes.
  const renderTranscriptSegment = useCallback(
    ({ item: segment, index }: { item: SegmentItem; index: number }) => (
      <UnifiedPlayerSegmentRow
        segment={segment}
        selected={segment.id === visualActiveSegmentId}
        playbackActive={segment.id === activeSegment?.id}
        wordFocusEnabled={wordFocusEnabled}
        collocationPreviewActive={
          (transcriptVisibility === "show" &&
            index >= previewStartIndex &&
            index <= previewEndIndex) ||
          isMobileUnifiedTranscriptCollocationPreviewRow({
            rowIndex: segment.segmentIndex,
            activeIndex: activeTranscriptSegmentIndex,
            previewRadius: TRANSCRIPT_COLLOCATION_PREVIEW_RADIUS,
          })
        }
        isBookmarked={bookmarkedSegmentIds.has(segment.id)}
        isClipped={manualClipEvidenceBySegment.has(segment.segmentIndex)}
        wordbookHighlights={EMPTY_WORD_HIGHLIGHTS}
        transcriptVisibility={transcriptVisibility}
        transcriptRevealed={
          manuallyRevealedSegmentIds.has(segment.id) ||
          replayRevealedSegmentIds.has(segment.id)
        }
        onPress={handleTranscriptSegmentPress}
        renderText={renderInteractiveSegmentText}
      />
    ),
    [
      activeSegment?.id,
      activeTranscriptSegmentIndex,
      bookmarkedSegmentIds,
      handleTranscriptSegmentPress,
      manualClipEvidenceBySegment,
      manuallyRevealedSegmentIds,
      previewStartIndex,
      previewEndIndex,
      renderInteractiveSegmentText,
      replayRevealedSegmentIds,
      transcriptVisibility,
      visualActiveSegmentId,
      wordFocusEnabled,
    ],
  );

  if (!normalizedSourceType || !contentId) {
    return (
      <SafeAreaView
        className="flex-1 bg-surface-canvas items-center justify-center px-6"
        style={surfaces.page}
      >
        <Text className="text-action-destructive-bg font-bold mb-3">
          {t("player:status.unsupportedContent")}
        </Text>
        <TouchableOpacity
          accessibilityRole="button"
          onPress={() => router.dismissTo(mobileRoutes.tabHome() as never)}
          className="px-4 py-2 rounded-lg bg-surface-card border border-border-default"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-primary">
            {t("player:actions.backToNav")}
          </Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  if (loading || error) {
    const code = error instanceof CacheReadError ? error.code : null;
    const status =
      code === "unauthorized"
        ? 401
        : code === "forbidden"
          ? 403
          : (error as { status?: number } | null)?.status;
    const failure = error
      ? getMobileActionFailureFeedback(code && status ? { status } : error, {})
      : null;
    const unavailableMessage =
      normalizedSourceType !== "podcast"
        ? t("content:audiobook.readerUnavailable")
        : code === "not-found" || status === 404 || status === 410
          ? t("podcast:player.episodeUnavailableTitle")
          : failure?.category === "authentication" ||
              failure?.category === "authorization"
            ? formatMessage(failure.titleDescriptor)
            : podcastJobStatus === "queued" || podcastJobStatus === "running"
              ? t("podcast:transcription.inProgressTitle")
              : t("podcast:review.mobile.transcriptUnavailable");
    const guidance =
      failure &&
      (failure.category === "authentication" ||
        failure.category === "authorization" ||
        failure.category === "connection" ||
        failure.category === "rate_limited")
        ? formatMessage(failure.messageDescriptor)
        : null;
    return (
      <SafeAreaView
        className="flex-1 bg-surface-canvas"
        style={surfaces.page}
        testID={loading ? undefined : "player-unavailable-screen"}
      >
        <View style={themedPlayerRouteStyles.unavailableHeader}>
          <HeaderBackButton
            accessibilityLabel={t("player:actions.back")}
            onPress={() => {
              if (router.canGoBack()) router.back();
              else
                router.replace(
                  (normalizedSourceType === "podcast"
                    ? mobileRoutes.podcastRoot()
                    : mobileRoutes.audiobookLibrary()) as never,
                );
            }}
          />
          <Text
            accessibilityRole="header"
            style={themedPlayerRouteStyles.unavailableHeaderTitle}
          >
            {t("player:session.intensiveListening")}
          </Text>
        </View>
        <View style={themedPlayerRouteStyles.unavailableBody}>
          {error ? (
            <>
              <ReadFailureRow
                variant="screen"
                message={unavailableMessage}
                onRetry={() => void retryUnavailableContent()}
                retryAccessibilityLabel={t(
                  "player:actions.reloadPlayerContent",
                )}
                retrying={contentRetrying || loading}
              />
              {guidance ? (
                <Text style={themedPlayerRouteStyles.unavailableMessage}>
                  {guidance}
                </Text>
              ) : null}
            </>
          ) : (
            <ActivityIndicator size="small" color={colors.text.primary} />
          )}
        </View>
      </SafeAreaView>
    );
  }

  const mobileLayout = getMobileUnifiedPlayerLayout({
    sourceType: normalizedSourceType,
  });
  const showSegmentLoop =
    showAudioControls &&
    mobileLayout.inlineToolSections.includes("segmentLoop");
  // Reserve the podcast buttons before the resume seek finds a sentence.
  const showLearningActions = isPodcast
    ? hasTranscript
    : Boolean(focusActionSegment);
  const canSaveFocus =
    !mobileLayout.requiresRevealToSave ||
    transcriptVisibility === "show" ||
    (focusActionSegment &&
      (manuallyRevealedSegmentIds.has(focusActionSegment.id) ||
        replayRevealedSegmentIds.has(focusActionSegment.id)));
  const headerCoverStyle = [
    themedPlayerRouteStyles.headerCover,
    !isPodcast && themedPlayerRouteStyles.headerBookCover,
  ];

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      style={surfaces.page}
      onTouchStart={recordActiveLearning}
    >
      {restrictionError && !playbackAccessPending ? (
        <View className="flex-row items-center gap-3 px-3 py-2">
          <Text
            accessibilityLiveRegion="polite"
            className="flex-1 text-text-muted text-xs"
          >
            {formatMessage(restrictionError)}
          </Text>
          {!insecureAudio && (
            <RetryIconButton
              accessibilityLabel={t("player:actions.reloadPlayerContent")}
              busy={contentRetrying}
              onPress={() => void retryUnavailableContent()}
            />
          )}
        </View>
      ) : null}
      <View
        className="border-b border-border-default bg-surface-canvas"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <View className="flex-row items-center gap-2 px-3 py-0.5">
          <CompactHeaderButton
            accessibilityLabel={t("player:actions.back")}
            onPress={() => router.back()}
            variant="icon"
          >
            <ChevronLeft size={21} color={colors.text.secondary} />
          </CompactHeaderButton>

          {artworkUrl ? (
            <Image
              source={{ uri: artworkUrl }}
              contentFit="cover"
              style={headerCoverStyle}
            />
          ) : isPodcast ? (
            <View
              className="border border-border-default items-center justify-center"
              style={[headerCoverStyle, nativeWindFallbacks.borderDefault]}
            >
              <Text className="text-text-muted text-[9px] font-bold">P</Text>
            </View>
          ) : (
            <View
              className="items-start"
              style={themedPlayerRouteStyles.headerBookCover}
            >
              <Headphones size={16} color={colors.text.muted} />
            </View>
          )}
          <PodcastEpisodeHeaderTitle
            key={headerTitle}
            title={headerTitle}
            active={isPlayerFocused}
          />

          {mobileLayout.headerControlRows.includes("sessionControls") ? (
            <ToolsToggleButton
              accessibilityLabel={t("player:session.tools")}
              expanded={showSessionTools}
              onPress={() => setShowSessionTools((value) => !value)}
              testID="player-session-tools-toggle"
            />
          ) : null}
        </View>
      </View>

      <SessionToolsSheet
        visible={showSessionTools}
        onDismiss={() => setShowSessionTools(false)}
        offsetSeconds={subtitleOffsetSeconds}
        onOffsetChange={setSubtitleOffsetSeconds}
        onChooseTranscript={
          normalizedSourceType === "audiobook" &&
          transcriptChoices?.data.available
            ? transcriptChoices.actions.open
            : undefined
        }
        replay={
          hasTranscript
            ? {
                count: unclearMarkAutoReplayCount,
                onCountChange: setUnclearMarkAutoReplayCount,
                revealOnFinal: revealContextOnFinalReplay,
                onRevealOnFinalChange: setRevealContextOnFinalReplay,
              }
            : undefined
        }
        podcast={
          isPodcast
            ? {
                wordFocusEnabled,
                onWordFocusChange: setPodcastWordFocusEnabled,
                alignmentBusy: transcriptAlignment.busy,
                onAlign: transcriptAlignment.available
                  ? alignSubtitles
                  : undefined,
              }
            : undefined
        }
      />
      {normalizedSourceType === "audiobook" && transcriptChoices ? (
        <AudiobookTranscriptPicker
          model={transcriptChoices}
          showTrigger={false}
        />
      ) : null}

      <View style={themedPlayerRouteStyles.transcriptViewport}>
        <PodcastWordFocusContext.Provider value={wordFocus}>
          <LegendList
            key={transcriptListKey}
            testID="intensive-transcript"
            ref={transcriptListRef}
            data={adjustedSegments}
            keyExtractor={(segment) => segment.id}
            style={themedPlayerRouteStyles.transcriptList}
            estimatedItemSize={88}
            recycleItems={false}
            contentContainerStyle={{
              paddingHorizontal: TRANSCRIPT_SIDE_INSET,
              paddingTop: 12,
              // Let the last sentence scroll above the floating controls.
              paddingBottom: showTranscriptActions
                ? transcriptActionsHeight +
                  TRANSCRIPT_ACTION_BUTTON_SIZE / 2 +
                  12
                : 24,
            }}
            onLayout={flushPendingTranscriptJump}
            onLoad={flushPendingTranscriptJump}
            ListEmptyComponent={
              <View
                className="rounded-2xl border border-border-default bg-surface-card px-5 py-8 items-center"
                style={nativeWindFallbacks.borderDefault}
              >
                <Text className="text-text-primary font-semibold">
                  {t("player:status.noTranscriptSegments")}
                </Text>
                {hasPlaybackUrl && (
                  <Text className="text-text-muted text-sm text-center mt-2">
                    {t("player:status.audioStillAvailable")}
                  </Text>
                )}
                {normalizedSourceType === "audiobook" ? (
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={
                      transcriptionStatus === "failed"
                        ? t("common:actions.retry")
                        : t("content:audiobook.transcribeAction")
                    }
                    className="mt-4 min-h-11 flex-row items-center justify-center gap-2 rounded-xl bg-action-primary-bg px-4"
                    disabled={
                      isAudiobookTranscribing ||
                      ["queued", "running", "generating"].includes(
                        transcriptionStatus ?? "",
                      )
                    }
                    onPress={() => void handleAudiobookTranscribe()}
                  >
                    {isAudiobookTranscribing ||
                    ["queued", "running", "generating"].includes(
                      transcriptionStatus ?? "",
                    ) ? (
                      <ActivityIndicator color={colors.action.primaryFg} />
                    ) : transcriptionStatus === "failed" ? (
                      <FileWarning size={18} color={colors.action.primaryFg} />
                    ) : (
                      <FileWarning size={18} color={colors.action.primaryFg} />
                    )}
                    <Text className="font-semibold text-text-inverse">
                      {isAudiobookTranscribing ||
                      ["queued", "running", "generating"].includes(
                        transcriptionStatus ?? "",
                      )
                        ? t("content:audiobook.transcribing")
                        : transcriptionStatus === "failed"
                          ? t("common:actions.retry")
                          : t("content:audiobook.transcribeAction")}
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            }
            renderItem={renderTranscriptSegment}
            extraData={renderTranscriptSegment}
            onScrollBeginDrag={beginTranscriptBrowse}
            onScrollEndDrag={endTranscriptBrowse}
            onMomentumScrollBegin={beginTranscriptMomentum}
            onMomentumScrollEnd={endTranscriptMomentum}
            onViewableItemsChanged={handleTranscriptViewableItemsChanged}
            viewabilityConfig={transcriptViewabilityConfigRef.current}
          />
        </PodcastWordFocusContext.Provider>
        {showTranscriptActions ? (
          <View
            pointerEvents="box-none"
            testID="intensive-transcript-actions"
            style={themedPlayerRouteStyles.transcriptActions}
            onLayout={({ nativeEvent }) =>
              setTranscriptActionsHeight(nativeEvent.layout.height)
            }
          >
            {showSegmentLoop ? (
              <StyledPressable
                accessible
                accessibilityRole="button"
                accessibilityLabel={t("player:loop.currentSegment")}
                accessibilityState={{ selected: segmentLoopActive }}
                disabled={!hasPlaybackUrl}
                onPress={toggleSegmentLoop}
                style={transcriptActionButtonStyle}
              >
                <LoopIcon size={18} color={colors.text.secondary} />
              </StyledPressable>
            ) : null}
            <PodcastTranscriptVisibilityButton
              value={transcriptVisibility}
              onChange={handleTranscriptVisibilityChange}
              style={transcriptActionButtonStyle}
            />
            {visualActiveSegmentIndex !== null ? (
              <StyledPressable
                accessible
                accessibilityRole="button"
                accessibilityLabel={t("player:actions.backToPlaying")}
                onPress={returnToPlayingTranscript}
                style={transcriptActionButtonStyle}
              >
                <LocateFixed size={18} color={colors.text.secondary} />
              </StyledPressable>
            ) : null}
          </View>
        ) : null}
        {hasTranscript ? (
          <>
            <View style={themedPlayerRouteStyles.transcriptDivider} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("player:session.listeningControls")}
              accessibilityState={{ expanded: transcriptActionsExpanded }}
              onPress={() => {
                if (isPodcast) {
                  mobileMMKV.set(
                    PODCAST_TRANSCRIPT_ACTIONS_EXPANDED_KEY,
                    !readPodcastTranscriptActionsExpanded(),
                  );
                } else {
                  setAudiobookTranscriptActionsExpanded((open) => !open);
                }
              }}
              style={themedPlayerRouteStyles.transcriptActionsToggle}
            >
              {({ pressed }) => (
                <TranscriptChevron
                  size={24}
                  strokeWidth={1.6}
                  color={pressed ? colors.text.primary : colors.text.secondary}
                  style={themedPlayerRouteStyles.transcriptChevron}
                />
              )}
            </Pressable>
          </>
        ) : null}
      </View>

      <View className="bg-surface-canvas">
        <PodcastPlaybackControls
          intensive
          pinPlayback
          tools={
            showAudioControls
              ? {
                  adjustment,
                  rate: isPodcast ? podcastSpeed : audioPlaybackRate,
                  speedDisabled: audioControlsState.seekDisabled,
                  onRateChange: changePlaybackRate,
                }
              : undefined
          }
          actions={
            showLearningActions ? (
              <LearningActions
                segment={focusActionSegment}
                compact={
                  podcastClipAvailable &&
                  adjustment.activeAdjustment === "speed"
                }
                bookmarked={focusActionSegmentBookmarked}
                clipped={focusActionSegmentClipped}
                onMark={markUnclear}
                onSave={canSaveFocus ? toggleSegmentBookmark : undefined}
                onClip={podcastClipAvailable ? togglePodcastClip : undefined}
              />
            ) : null
          }
          progress={
            <PlaybackTimeline
              elapsed={formatSeconds(currentAudioSeconds)}
              end={
                totalAudioSeconds > 0 ? formatSeconds(totalAudioSeconds) : "—"
              }
            >
              <PlaybackSeekBar
                accessibilityLabel={t("player:actions.seekAudio")}
                disabled={audioControlsState.seekDisabled}
                durationMillis={totalAudioSeconds * 1000}
                positionMillis={currentAudioSeconds * 1000}
                onSeek={seekFromProgress}
                testIDPrefix="intensive-seek-bar"
              />
            </PlaybackTimeline>
          }
          transport={
            showAudioControls ? (
              <PlaybackButtons
                seekDisabled={audioControlsState.seekDisabled}
                back={{
                  label: t("player:actions.skipBack"),
                  onPress: () =>
                    void seekWithActivity(
                      currentAudioSeconds - 15,
                      "skip",
                      "skip_back_15",
                    ),
                }}
                play={
                  <UnifiedPlayerPlayButton
                    isPlaying={hasPlaybackUrl && isAudioPlaying}
                    isBusy={
                      playbackAccessPending ||
                      audioControlsState.showPlayBusyIndicator
                    }
                    onPress={() => {
                      adjustment.collapseAdjustmentControl();
                      void toggleAudioPlay();
                    }}
                    disabled={audioControlsState.playDisabled}
                  />
                }
                forward={{
                  label: t("player:actions.skipForward"),
                  onPress: () =>
                    void seekWithActivity(
                      currentAudioSeconds + 15,
                      "skip",
                      "skip_forward_15",
                    ),
                }}
              />
            ) : null
          }
        />
        {showAudioControls &&
        mobileLayout.footerControlRows.includes("abLoop") ? (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={t(
              isABLoopActive
                ? "podcast:review.mobile.closeLoop"
                : awaitingABEnd
                  ? "player:loop.setB"
                  : "player:loop.setA",
            )}
            accessibilityState={{ selected: isABLoopActive }}
            accessibilityValue={
              isABLoopActive
                ? {
                    text: `${formatSeconds(loopStart)}–${formatSeconds(loopEnd)}`,
                  }
                : awaitingABEnd
                  ? { text: `A ${formatSeconds(loopStart)}` }
                  : undefined
            }
            accessibilityActions={
              awaitingABEnd
                ? [{ name: "longpress", label: t("player:loop.clearPoints") }]
                : undefined
            }
            onAccessibilityAction={({ nativeEvent }) => {
              if (awaitingABEnd && nativeEvent.actionName === "longpress")
                clearABLoop();
            }}
            onAccessibilityEscape={awaitingABEnd ? clearABLoop : undefined}
            className="mt-2 self-center h-7 min-w-8 rounded border border-border-default bg-surface-card px-1.5 items-center justify-center"
            style={nativeWindFallbacks.borderDefault}
            disabled={
              !isABLoopActive &&
              !awaitingABEnd &&
              audioControlsState.seekDisabled
            }
            onPress={() => void advanceABLoop()}
            onLongPress={() => {
              // Keep the handler installed through release so cancel can't set A again.
              if (awaitingABEnd) clearABLoop();
            }}
          >
            <ABLoopIcon
              mark={isABLoopActive ? "AB" : awaitingABEnd ? "B" : "A"}
              color={
                awaitingABEnd || isABLoopActive
                  ? colors.text.primary
                  : colors.text.secondary
              }
            />
          </TouchableOpacity>
        ) : null}
        {audioFallbackMessage ? (
          <View className="items-center pt-2">
            <Text
              accessibilityLiveRegion="polite"
              accessibilityRole="alert"
              className="text-text-muted text-xs text-center"
            >
              {audioFallbackMessage}
            </Text>
            {audioFallbackState === "load_failed" ? (
              <TouchableOpacity
                accessibilityRole="button"
                className="mt-2 rounded-lg border border-border-default bg-surface-card px-3 py-2"
                onPress={retryAudioLoad}
                style={nativeWindFallbacks.borderDefault}
              >
                <Text className="text-text-primary text-xs font-semibold">
                  {t("player:actions.tryAudioAgain")}
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}
      </View>

      {!showStudyBasketDrawer ? (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={t("player:basket.openDrawer")}
          onPress={() => {
            adjustment.collapseAdjustmentControl();
            setShowStudyBasketDrawer(true);
          }}
          className="rounded-l-2xl border border-r-0 border-border-default bg-surface-card px-2 py-2"
          style={[
            nativeWindFallbacks.borderDefault,
            themedPlayerRouteStyles.floatingStudyBasket,
          ]}
        >
          <View className="items-center gap-1">
            <ListChecks size={16} color={colors.text.secondary} />
            <ArrowLeft size={16} color={colors.text.secondary} />
          </View>
        </TouchableOpacity>
      ) : null}

      <NativeBottomSheet
        visible={showStudyBasketDrawer}
        onDismiss={() => setShowStudyBasketDrawer(false)}
        snapPoints={["65%", "100%"]}
        backgroundColor={colors.surface.card}
        backdropTestID="study-basket-backdrop"
        testID="study-basket-sheet"
      >
        <View
          className="flex-1 bg-surface-card overflow-hidden"
          style={themedPlayerRouteStyles.studyBasketSurface}
        >
          <View
            className="flex-row items-center justify-between px-3 py-3 border-b border-border-default"
            style={[
              nativeWindFallbacks.borderBottomDefault,
              themedPlayerRouteStyles.studyBasketHeader,
            ]}
          >
            <View className="flex-1 pr-3">
              <Text
                accessibilityRole="header"
                className="text-text-primary text-lg font-semibold"
              >
                {t("player:basket.title")}
              </Text>
            </View>
            <View className="flex-row items-center gap-2">
              {podcastClipAvailable ? (
                <TouchableOpacity
                  accessibilityLabel={t(
                    podcastClipPlanVisible
                      ? "player:actions.closeClipPlan"
                      : "player:actions.openClipPlan",
                  )}
                  accessibilityRole="button"
                  accessibilityState={{
                    expanded: podcastClipPlanVisible,
                    selected: podcastClipPlanVisible,
                  }}
                  onPress={togglePodcastClipPlan}
                  className="flex-row items-center justify-center gap-1.5"
                  style={themedPlayerRouteStyles.studyBasketHeaderButton}
                >
                  <GlossyIcon
                    icon={Scissors}
                    color={
                      podcastClipPlanVisible
                        ? colors.action.primaryBg
                        : undefined
                    }
                  />
                  <Text className="text-text-secondary text-xs font-medium">
                    {t("player:actions.clip")}
                  </Text>
                  {podcastClipCandidateCount > 0 ? (
                    <View
                      pointerEvents="none"
                      style={themedPlayerRouteStyles.studyBasketClipBadge}
                    >
                      <Text
                        style={themedPlayerRouteStyles.studyBasketClipCount}
                      >
                        {podcastClipCandidateCount > 99
                          ? "99+"
                          : formatter.formatNumber(podcastClipCandidateCount)}
                      </Text>
                    </View>
                  ) : null}
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity
                accessibilityLabel={t("player:basket.close")}
                accessibilityRole="button"
                onPress={() => setShowStudyBasketDrawer(false)}
                className="h-11 w-11 items-center justify-center"
              >
                <X size={20} color={colors.text.secondary} />
              </TouchableOpacity>
            </View>
          </View>

          <StudyBasketDrawerContent
            key={transcriptListKey}
            retainedState={studyBasketDrawerStateRef.current.state}
            header={studyBasketListHeader}
            transcriptVisibility={transcriptVisibility}
            lookupItems={lookupItems}
            bookmarkedSentences={bookmarkedSentences}
            unclearMarks={unclearMarks}
            onFocusLookup={focusBasketLookup}
            onRemoveLookup={removeBasketLookup}
            onFocusBookmark={focusBasketBookmark}
            onRemoveBookmark={removeBasketBookmark}
            onPlayUnclearMark={playBasketUnclearMark}
            onRemoveUnclearMark={removeUnclearMark}
          />
        </View>
      </NativeBottomSheet>

      <DictionaryModal
        visible={!!selectedWord}
        onClose={closeInspector}
        inspectorData={inspectorData}
        contextExplanation={contextExplanation}
        explanationStore={explanationStore}
        isInspecting={isInspecting}
        onRetryDictionary={retryDictionary}
        isExplaining={isExplaining}
        selectedWord={selectedWord}
        explainStyle={explainStyle}
        onExplainStyle={changeExplainStyle}
        onMarkAsKnown={onMarkAsKnown}
        onAddToReview={onAddWordToReview}
        onLookupInteraction={recordLookupInteraction}
        onLookupTerm={(term, origin) =>
          handleContextualWordClick(
            term,
            currentSentenceContext || term,
            term,
            selectedSegment || activeSegment || undefined,
            origin,
          )
        }
        onUserActivity={recordPodcastInteraction}
        currentSentenceContext={currentSentenceContext}
        contextualLookupSessionKey={contextualLookupSession?.key}
        conversation={aiConversation}
      />
    </SafeAreaView>
  );
}
