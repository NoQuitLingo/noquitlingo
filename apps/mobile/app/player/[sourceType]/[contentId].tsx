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
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  type ViewToken,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { CachedCoverImage as Image } from "../../../src/components/CachedCoverImage";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useMutation } from "@tanstack/react-query";
import {
  audiobookApi,
  authService,
  lexicalMasteryApi,
  podcastReviewApi,
  reviewApi,
} from "@lumoralingo/api";
import { usePodcastStore, useSettingsStore } from "@lumoralingo/store";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { StateTransition } from "../../../src/components/ui/StateTransition";
import {
  buildActiveSegmentLookup,
  buildAudiobookStudySourceId,
  findActiveSegmentIndex,
  type CollocationDisplayLevel,
  type CollocationStore,
  filterCollocationsByLevel,
  buildEffectiveHighlightSets,
  getPodcastClipPlanScopeKey,
  mergeLookupItemsIntoStudyHighlights,
  useCollocationLoader,
  usePodcastClipPlan,
  usePodcastClipPractice,
  usePodcastAlignmentOffset,
  usePodcastTranscriptAlignment,
  type LookupOrigin,
} from "@lumoralingo/shared";
import {
  createMediaActivityContribution,
  mediaActivity,
  type ActivityResourceRef,
  type MediaReplayTrigger,
} from "@lumoralingo/shared/current-activity";
import {
  trackEvent,
  trackScreenView,
} from "../../../src/utils/analyticsTracker";
import {
  ArrowLeft,
  Bookmark,
  ChevronLeft,
  FileWarning,
  Flag,
  ListChecks,
  LocateFixed,
  Repeat,
  Scissors,
  ScanLine,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  X,
} from "lucide-react-native";
import { rgbaToken } from "../../../src/styles/tokens";
import { showNativeAlert } from "../../../src/components/ui/nativeDialog";
import { showNativeNotice } from "../../../src/components/ui/nativeNotice";
import { NativeBottomSheet } from "../../../src/components/ui/NativeBottomSheet";
import { HeaderBackButton } from "../../../src/components/ui/HeaderBackButton";
import { ReadFailureRow } from "../../../src/components/ui/ReadFailureRow";
import { RetryIconButton } from "../../../src/components/ui/RetryIconButton";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../../src/utils/mobileActionFailure";
import { audioService } from "../../../src/services/AudioService";
import { useWordExplainer } from "../../../src/hooks/useWordExplainer";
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
import { PodcastTranscriptVisibilityButton } from "../../../src/features/player/PodcastTranscriptVisibilityButton";
import {
  PodcastMarkButton,
  UnifiedPlayerPlayButton,
} from "../../../src/features/player/UnifiedPlayerPrimaryControls";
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
  getMobileUnifiedTranscriptListPerformanceProps,
  getMobileUnifiedTranscriptFallbackIndex,
  getMobileUnifiedTranscriptAutoScrollIndex,
  getMobileUnifiedTranscriptVisualActiveIndex,
  isMobileUnifiedTranscriptCollocationPreviewRow,
  shouldAutoScrollMobileUnifiedTranscript,
  shouldSelectMobileUnifiedSegmentForLookup,
  shouldEnableMobileUnifiedTranscriptLookup,
  MOBILE_PLAYER_HEADER_CONTROL_SIZE,
  type MobileTranscriptVisibility,
} from "../../../src/features/player/mobileUnifiedPlayerLayout";
import { buildNativeSentenceTokenSpans } from "../../../src/features/reading/native/renderSentenceTokens";
import {
  getNativeSentenceTokenJoinStyle,
  getNativeSentenceTokenStyle,
} from "../../../src/features/reading/native/NativeSentence";
import { mobileRoutes } from "../../../src/navigation/routes";
import {
  getHighlightStateSnapshot,
  refreshActiveWordbookSnapshot,
  subscribeHighlightState,
} from "../../../src/lib/activeWordbookSnapshot";
import { useActiveMobilePersistenceScopeKey } from "../../../src/lib/useActiveMobilePersistenceScopeKey";
import { usePodcastSubtitleOffsetSession } from "../../../src/features/player/podcastSubtitleOffsetSessionStore";
import { useFocusedActivitySource } from "../../../src/currentActivity/useFocusedActivitySource";
import { PodcastClipPlanCardView } from "../../../src/features/player/PodcastClipPlanCard";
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
const TRANSCRIPT_USER_SCROLL_SUPPRESS_MS = 2500;
const TRANSCRIPT_COLLOCATION_PREVIEW_RADIUS = 2;

type TranscriptVisibleWindow = {
  visibleStartIndex: number;
  visibleEndIndex: number;
};

const playerRouteStyles = createThemedStyles(({ colors }) => ({
  sessionToolsButton: {
    alignSelf: "stretch",
    minHeight: MOBILE_PLAYER_HEADER_CONTROL_SIZE,
    width: MOBILE_PLAYER_HEADER_CONTROL_SIZE,
  },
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
    minWidth: 36,
    minHeight: 32,
    borderRadius: 8,
    borderCurve: "continuous",
    paddingHorizontal: 8,
    paddingVertical: 4,
    backgroundColor: "transparent",
    borderColor: colors.border.default,
    borderWidth: 1,
  },
  studyBasketHeaderButtonActive: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.1),
    borderColor: rgbaToken(colors.action.primaryBgRgb, 0.35),
  },
  studyBasketSurface: {
    backgroundColor: colors.surface.card,
  },
}));

function InteractiveSegmentText({
  segment,
  selected,
  playbackActive,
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
  segment: SegmentItem;
  selected: boolean;
  playbackActive: boolean;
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
  const subscribeCollocations = useCallback(
    (listener: () => void) =>
      collocationPreviewActive
        ? collocationStore.subscribeSentences([segment.text], listener)
        : () => undefined,
    [collocationPreviewActive, collocationStore, segment.text],
  );
  const getCollocationSnapshot = useCallback(
    () =>
      collocationPreviewActive
        ? collocationStore.getSentencesSnapshot([segment.text])
        : 0,
    [collocationPreviewActive, collocationStore, segment.text],
  );
  useSyncExternalStore(
    subscribeCollocations,
    getCollocationSnapshot,
    getCollocationSnapshot,
  );

  const rawCollocations = collocationPreviewActive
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
        ? selected
          ? "text-text-primary text-base leading-6"
          : "text-text-secondary text-base leading-6"
        : "text-text-primary text-base leading-6";

    if (!span.lookupText) {
      return (
        <Text key={span.key} className={tokenTextClass}>
          {span.text}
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
          const lookupText = span.lookupText!.toLowerCase().trim();
          if (
            shouldSelectMobileUnifiedSegmentForLookup({
              segmentSelected: selected,
            })
          ) {
            setSelectedSegmentId(segment.id);
          }
          handleWordClick(lookupText, segment.text, span.keyWord, segment);
          startTransition(() => {
            if (lookupText.includes(" ")) {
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
            trackLookupItem(lookupText, segment);
          });
        }}
        style={[
          getNativeSentenceTokenStyle(span.variant, themeId),
          getNativeSentenceTokenJoinStyle(span),
        ]}
      >
        <Text className={tokenTextClass}>{span.text}</Text>
      </Pressable>
    );
  });
}

export default function UnifiedPlayerRoute() {
  const { formatMessage, formatter, t } = useI18n();

  const { surfaces, nativeWindFallbacks, colors } = useMobileTheme();
  const themedPlayerRouteStyles = useThemedStyles(playerRouteStyles);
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
    totalLoops: number;
    startSeconds: number;
    endSeconds: number;
  } | null>(null);
  const [showSessionTools, setShowSessionTools] = useState(false);
  const [showStudyBasketDrawer, setShowStudyBasketDrawer] = useState(false);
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
  const transcriptListRef = useRef<FlatList<SegmentItem>>(null);
  const lastTranscriptAutoScrolledSegmentIdRef = useRef<string | null>(null);
  const pendingTranscriptAutoScrollRef = useRef<{
    segmentId: string;
    index: number;
    retriedAfterFailure: boolean;
  } | null>(null);
  const transcriptAutoScrollRetryTimeoutRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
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
  const transcriptUserScrollSuppressUntilRef = useRef(0);
  const transcriptViewabilityConfigRef = useRef({
    itemVisiblePercentThreshold: 20,
  });
  const lastFocusActionSegmentRef = useRef<SegmentItem | null>(null);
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
  const highlightSnapshot = useSyncExternalStore(
    subscribeHighlightState,
    getHighlightStateSnapshot,
    getHighlightStateSnapshot,
  );
  const effectiveHighlightSets = useMemo(
    () => buildEffectiveHighlightSets(highlightSnapshot),
    [highlightSnapshot],
  );
  const activeWordbookSet = effectiveHighlightSets.wordbookWordSet;
  const activeWordbookPhraseSet = effectiveHighlightSets.wordbookPhraseSet;
  const [globalStudyWordSet, setGlobalStudyWordSet] = useState<Set<string>>(
    new Set(),
  );
  const [globalStudyPhraseSet, setGlobalStudyPhraseSet] = useState<Set<string>>(
    new Set(),
  );
  const [sessionKnownWords, setSessionKnownWords] = useState<Set<string>>(
    new Set(),
  );

  const collocationLoaderOptions = getMobileUnifiedCollocationLoaderOptions();
  const { collocationStore, loadCollocations, prefetchCollocations } =
    useCollocationLoader(collocationLoaderOptions);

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
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    contextualLookupSession,
    aiConversation,
    openLookup,
    setExtraContext,
    closeInspector,
    changeExplainStyle,
    generateImage,
    recordLookupInteraction,
  } = useWordExplainer();

  const manualSubtitleOffsetSeconds =
    sourceType === "podcast"
      ? podcastSubtitleOffsetSeconds
      : audiobookSubtitleOffsetSeconds;

  const {
    normalizedSourceType,
    loading,
    error,
    restrictionError,
    retry: retryContentLoad,
    title,
    segments: unshiftedSegments,
    adjustedSegments: manuallyAdjustedSegments,
    podcastTranscriptRevision,
    playbackUrl,
    playbackSessionKey,
    downloadedPodcastAudioPath,
    artworkUrl,
    transcriptionStatus,
    transcribeCurrentAudiobook,
    transcriptChoices,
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
  const alignedOffset = usePodcastAlignmentOffset(
    alignmentIdentity,
    manualSubtitleOffsetSeconds,
  );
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
    reportMobileActionFailure(error, {
      operation: `${normalizedSourceType || "unknown"}.player.load`,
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
  const studyBasketDrawerKey = JSON.stringify([
    podcastAccountScopeKey,
    normalizedSourceType,
    contentId,
    audiobookStudyIdentity?.chapterId,
  ]);
  const studyBasketDrawerStateRef = useRef<{
    key: string;
    state: StudyBasketDrawerState;
  } | null>(null);
  if (studyBasketDrawerStateRef.current?.key !== studyBasketDrawerKey) {
    studyBasketDrawerStateRef.current = {
      key: studyBasketDrawerKey,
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
        lookupItems,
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
      if (transcriptAutoScrollRetryTimeoutRef.current) {
        clearTimeout(transcriptAutoScrollRetryTimeoutRef.current);
        transcriptAutoScrollRetryTimeoutRef.current = null;
      }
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
    lastTranscriptAutoScrolledSegmentIdRef.current = null;
    pendingTranscriptAutoScrollRef.current = null;
    if (transcriptAutoScrollRetryTimeoutRef.current) {
      clearTimeout(transcriptAutoScrollRetryTimeoutRef.current);
      transcriptAutoScrollRetryTimeoutRef.current = null;
    }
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
    transcriptUserScrollSuppressUntilRef.current = 0;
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
    audioObservationRef,
    audioPositionSecondsRef,
    isAudioPlayingRef,
    isAudioReady,
    audioLoadFailed,
    isAudioPlaying,
    isAudioBuffering,
    currentAudioSeconds,
    totalAudioSeconds,
    hasAudioPlayer,
    pauseAudio,
    resumeAudio,
    seekAudio,
    setAudioPlaybackRate,
    retryAudioLoad,
    snapshotRecentAudio,
    toggleAudioPlay,
  } = useInlineExpoAudioPlayer({
    sourceType: normalizedSourceType,
    contentId,
    playbackUrl,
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
        : 0,
    onResetReplay: resetReplay,
  });
  const transcriptAlignment = usePodcastTranscriptAlignment({
    episodeId: normalizedSourceType === "podcast" ? podcastEpisodeId : null,
    identity: alignmentIdentity,
    transcriptRevision: podcastTranscriptRevision,
    currentOffset: subtitleOffsetSeconds,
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
  const {
    record: audiobookProgressRecord,
    chooseConflict: chooseAudiobookProgressConflict,
  } = useAudiobookIntensiveProgress({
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
      currentAudioSeconds,
      totalAudioSeconds,
      audioPositionSecondsRef,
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
  );
  const practiceSegmentLookup = useMemo(
    () => buildActiveSegmentLookup(adjustedSegments),
    [adjustedSegments],
  );
  const podcastClipAvailable =
    Platform.OS === "android" &&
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
    if (
      !podcastClipAvailable ||
      !podcastClipScopeKey ||
      !Number.isInteger(podcastEpisodeId) ||
      podcastEpisodeId <= 0
    ) {
      setManualClipEvidenceBySegment(new Map());
      return;
    }
    let cancelled = false;
    void podcastReviewApi
      .getEvidence(podcastEpisodeId, podcastClipScopeKey)
      .then((evidence) => {
        if (cancelled) return;
        setManualClipEvidenceBySegment(
          new Map(
            evidence
              .filter(
                (item) =>
                  item.kind === "manual_clip" && item.sentence_index != null,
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
        if (!cancelled) {
          reportMobileActionFailure(clipError, {
            operation: "podcast.clip_markers.load",
            severity: "warning",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [podcastClipAvailable, podcastClipScopeKey, podcastEpisodeId]);

  const podcastClipPlanController = usePodcastClipPlan({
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

  const activeSegmentIndex = useMemo(
    () =>
      findActiveSegmentIndexByTime(adjustedSegments, currentAudioSeconds, {
        previousIndex: getReusableActiveSegmentPreviousIndex(
          adjustedSegments,
          previousActiveSegmentsRef.current,
          previousActiveSegmentIndexRef.current,
        ),
      }),
    [adjustedSegments, currentAudioSeconds],
  );
  useEffect(() => {
    previousActiveSegmentsRef.current = adjustedSegments;
    previousActiveSegmentIndexRef.current = activeSegmentIndex;
  }, [activeSegmentIndex, adjustedSegments]);
  const stickyTranscriptContentKey = `${normalizedSourceType || ""}:${contentId || ""}`;
  if (stickyTranscriptContentKeyRef.current !== stickyTranscriptContentKey) {
    stickyTranscriptContentKeyRef.current = stickyTranscriptContentKey;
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
  if (actionSegment) {
    lastFocusActionSegmentRef.current = actionSegment;
  }
  const focusActionSegment = actionSegment ?? lastFocusActionSegmentRef.current;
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
          }
        : null,
    [audiobookStudyIdentity?.chapterId, contentId, normalizedSourceType, title],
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
            },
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
          signature: `${normalizedSourceType || ""}:${mediaActivityResource?.id || ""}:${selectedSegment?.segmentIndex ?? activeSegment?.segmentIndex ?? ""}:${roundedActivityPositionSeconds}:${isAudioPlaying ? "playing" : "paused"}:${selectedWord || ""}`,
        }
      : null,
  );

  const loopModeLabel = t(
    loopMode === "segment"
      ? "player:loop.line"
      : loopMode === "ab"
        ? "player:loop.ab"
        : "player:loop.off",
  );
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

    const target = actionSegment ?? activeSegment;
    if (!target) {
      showNativeNotice({
        message: describeMessage("player:errors.selectTranscriptLineFirst"),
        tone: "warning",
      });
      return;
    }

    playMobileHaptic("selection");
    setLoopSegmentId(target.id);
    setLoopMode("segment");
  }, [actionSegment, activeSegment, loopMode, resetReplay]);
  const setABStart = useCallback(() => {
    if (loopStart !== currentAudioSeconds || loopMode !== "ab")
      playMobileHaptic("selection");
    resetReplay();
    setLoopStart(currentAudioSeconds);
    setLoopEnd((previousEnd) =>
      previousEnd != null && previousEnd <= currentAudioSeconds
        ? null
        : previousEnd,
    );
    setLoopMode("ab");
  }, [currentAudioSeconds, loopMode, loopStart, resetReplay]);
  const setABEnd = useCallback(() => {
    const nextEnd =
      loopStart != null && currentAudioSeconds <= loopStart
        ? loopStart + 0.1
        : currentAudioSeconds;
    if (loopEnd !== nextEnd || loopMode !== "ab") playMobileHaptic("selection");
    resetReplay();
    setLoopEnd(
      loopStart != null && currentAudioSeconds <= loopStart
        ? loopStart + 0.1
        : currentAudioSeconds,
    );
    setLoopMode("ab");
  }, [currentAudioSeconds, loopEnd, loopMode, loopStart, resetReplay]);
  const clearABLoop = useCallback(() => {
    setLoopStart(null);
    setLoopEnd(null);
    setLoopMode((previousMode) =>
      previousMode === "ab" ? "off" : previousMode,
    );
  }, []);
  const toggleABLoop = useCallback(() => {
    if (
      loopMode === "ab" ||
      (loopStart != null && loopEnd != null && loopEnd > loopStart)
    )
      playMobileHaptic("selection");
    resetReplay();
    setLoopMode((previousMode) => {
      if (previousMode === "ab") return "off";
      if (loopStart != null && loopEnd != null && loopEnd > loopStart) {
        return "ab";
      }
      return previousMode;
    });
  }, [loopEnd, loopMode, loopStart, resetReplay]);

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

  useEffect(() => {
    if (
      !shouldAutoScrollMobileUnifiedTranscript({
        targetIndex: transcriptAutoScrollIndex,
        activeSegmentId: activeSegment?.id ?? null,
        lastAutoScrolledSegmentId:
          lastTranscriptAutoScrolledSegmentIdRef.current,
        userScrollSuppressed:
          !transcriptFollowingPlaybackRef.current ||
          Date.now() < transcriptUserScrollSuppressUntilRef.current,
      })
    ) {
      return;
    }
    if (transcriptAutoScrollIndex === null || !activeSegment?.id) return;
    pendingTranscriptAutoScrollRef.current = {
      segmentId: activeSegment.id,
      index: transcriptAutoScrollIndex,
      retriedAfterFailure: false,
    };
    lastTranscriptAutoScrolledSegmentIdRef.current = activeSegment.id;
    transcriptListRef.current?.scrollToIndex({
      index: transcriptAutoScrollIndex,
      animated: true,
      viewPosition: 0.35,
    });
  }, [activeSegment?.id, transcriptAutoScrollIndex]);

  const clearPendingTranscriptAutoScroll = useCallback(() => {
    pendingTranscriptAutoScrollRef.current = null;
    if (transcriptAutoScrollRetryTimeoutRef.current) {
      clearTimeout(transcriptAutoScrollRetryTimeoutRef.current);
      transcriptAutoScrollRetryTimeoutRef.current = null;
    }
  }, []);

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

  const suppressTranscriptAutoScrollForUserBrowse = useCallback(() => {
    if (normalizedSourceType === "podcast") {
      transcriptFollowingPlaybackRef.current = false;
    }
    transcriptUserScrollSuppressUntilRef.current =
      Date.now() + TRANSCRIPT_USER_SCROLL_SUPPRESS_MS;
    clearPendingTranscriptAutoScroll();
  }, [clearPendingTranscriptAutoScroll, normalizedSourceType]);

  const beginTranscriptBrowse = useCallback(() => {
    suppressTranscriptAutoScrollForUserBrowse();
    transcriptBrowsingActiveRef.current = true;
    // Keep the latest observed window as a drag hands off to momentum.
    cancelTranscriptCollocationTimers();
  }, [
    cancelTranscriptCollocationTimers,
    suppressTranscriptAutoScrollForUserBrowse,
  ]);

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
    suppressTranscriptAutoScrollForUserBrowse();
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
    suppressTranscriptAutoScrollForUserBrowse,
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
    clearPendingTranscriptAutoScroll();
    cancelTranscriptCollocationTimers();
    pendingTranscriptCollocationWindowRef.current = null;
    // Explicit sentence playback takes ownership back from manual browsing,
    // even when replaying the active sentence would not change its ID.
    transcriptBrowsingActiveRef.current = false;
    transcriptFollowingPlaybackRef.current = true;
    transcriptUserScrollSuppressUntilRef.current = 0;
    pendingTranscriptAutoScrollRef.current = {
      segmentId,
      index,
      retriedAfterFailure: false,
    };
    lastTranscriptAutoScrolledSegmentIdRef.current = segmentId;
    transcriptListRef.current?.scrollToIndex({
      index,
      animated: true,
      viewPosition: 0.35,
    });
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
    (lookupText: string, segment: SegmentItem) => {
      if (!normalizedSourceType || !contentId) return;
      const normalized = lookupText.toLowerCase().trim();
      if (!normalized) return;

      const kind: LookupItem["kind"] = normalized.includes(" ")
        ? "phrase"
        : "word";
      const key = `${kind}:${normalized}`;
      const sourceId = buildLearningSourceId(segment.segmentIndex);

      setLookupItems((prev) => {
        const existingIndex = prev.findIndex((item) => item.key === key);
        if (existingIndex >= 0) {
          const next = [...prev];
          const existing = next[existingIndex];
          next[existingIndex] = {
            ...existing,
            sentence: segment.text || existing.sentence,
            sentenceIndex: segment.segmentIndex,
            sourceId,
            count: existing.count + 1,
          };
          return next;
        }

        return [
          {
            key,
            kind,
            text: normalized,
            sentence: segment.text || "",
            sentenceIndex: segment.segmentIndex,
            sourceId,
            count: 1,
          },
          ...prev,
        ];
      });
    },
    [buildLearningSourceId, contentId, normalizedSourceType],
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
      if (!normalizedSourceType || !contentId) return;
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
          sourceType: normalizedSourceType,
          resourceId: contentId,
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
        collocationPreviewActive: boolean;
        transcriptTextHidden: boolean;
        transcriptRevealed: boolean;
      },
    ) => {
      // Keep word tokens mounted even outside the rich-preview window so
      // revealing a row changes paint/interaction, not its wrapping tree.
      return (
        <InteractiveSegmentText
          segment={segment}
          selected={selected}
          playbackActive={state.playbackActive}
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
      mergedStudyHighlights,
      sessionKnownWords,
      trackLookupItem,
    ],
  );

  const buildReviewPayload = useCallback(
    (item: { text: string; segmentIndex: number }) => ({
      source_id: buildLearningSourceId(item.segmentIndex),
      sentence_index: Math.max(0, item.segmentIndex),
      sentence_text: item.text.trim(),
      difficulty_type: "vocabulary",
      enrollment_reason: "explicit_sentence" as const,
    }),
    [buildLearningSourceId],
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

  const markUnclear = () => {
    const targetSegment = focusActionSegment;
    if (!targetSegment) {
      showNativeNotice({
        message: describeMessage("player:errors.selectSentenceFirst"),
        tone: "warning",
      });
      return;
    }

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
        totalLoops,
        startSeconds: replayStart,
        endSeconds: replayEnd,
      });

      const seekApplied = await seekAudio(replayStart, "replay");
      if (!seekApplied) {
        setActiveReplayInfo(null);
        return;
      }
      const playbackResumed = await resumeAudio();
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
      setAudioPlaybackRate(playbackRate);
      if (normalizedSourceType === "podcast") {
        setPodcastSpeed(playbackRate);
      }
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
      bookmarkedSentences,
      contentId,
      mediaActivityResource,
      normalizedSourceType,
      podcastAnalyticsSessionId,
      setBookmarkedSentences,
    ],
  );

  const saveFocusActionSegment = useCallback(() => {
    const targetSegment = lastFocusActionSegmentRef.current;
    if (targetSegment) {
      toggleSegmentBookmark(targetSegment);
    }
  }, [toggleSegmentBookmark]);

  const togglePodcastClip = useCallback(
    (directSegment?: SegmentItem) => {
      const targetSegment = directSegment ?? lastFocusActionSegmentRef.current;
      if (
        !podcastClipAvailable ||
        !podcastClipScopeKey ||
        !targetSegment ||
        !Number.isInteger(podcastEpisodeId) ||
        podcastEpisodeId <= 0
      ) {
        return;
      }
      const segmentIndex = targetSegment.segmentIndex;
      const existing = manualClipEvidenceBySegment.get(segmentIndex);
      const evidenceKey =
        existing?.evidenceKey ??
        `manual:${podcastClipScopeKey}:segment:${segmentIndex}`;
      const positionSeconds = Math.max(0, currentAudioSeconds || 0);
      setManualClipEvidenceBySegment((current) => {
        const next = new Map(current);
        if (existing) next.delete(segmentIndex);
        else next.set(segmentIndex, { evidenceKey, positionSeconds });
        return next;
      });
      const current = authService.captureRuntimeGuard();
      const request = existing
        ? podcastReviewApi.removeEvidence(
            podcastEpisodeId,
            podcastClipScopeKey,
            evidenceKey,
          )
        : podcastReviewApi.putEvidence(podcastEpisodeId, {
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
              client: "android",
            },
          });
      void request
        .then(() => {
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
      podcastClipAvailable,
      podcastClipScopeKey,
      podcastEpisodeId,
    ],
  );

  const onMarkAsKnown = useCallback(
    async (word: string) => {
      const current = authService.captureRuntimeGuard();
      try {
        const mastery = await lexicalMasteryApi.set({
          text: word,
          mastered: true,
        });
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
        closeInspector();
      } catch (error) {
        void showNativeAlert(
          getMobileActionFailureFeedback(
            error,
            {
              titleDescriptor: describeMessage("player:errors.wordKnownTitle"),
              messageDescriptor: describeMessage(
                "player:errors.wordKnownMessage",
              ),
            },
            { operation: "player.lexical_mastery.mark_known" },
          ),
        );
      }
    },
    [closeInspector, recordLookupInteraction],
  );

  const onAddWordToReview = useCallback(
    async (word: string) => {
      const current = authService.captureRuntimeGuard();
      try {
        const mastery = await lexicalMasteryApi.set({
          text: word,
          mastered: false,
        });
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
        closeInspector();
      } catch (error) {
        void showNativeAlert(
          getMobileActionFailureFeedback(
            error,
            {
              titleDescriptor: describeMessage("player:errors.wordReviewTitle"),
              messageDescriptor: describeMessage(
                "player:errors.wordReviewMessage",
              ),
            },
            { operation: "player.lexical_mastery.add_to_review" },
          ),
        );
      }
    },
    [closeInspector, recordLookupInteraction],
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
  const mobileLayout = normalizedSourceType
    ? getMobileUnifiedPlayerLayout({
        sourceType: normalizedSourceType,
      })
    : {
        primaryHeaderSections: [],
        headerControlRows: [],
        footerControlRows: [],
        inlineToolSections: [],
        modalToolSections: [],
        footerStatusKind: "statusAndPlayback" as const,
        showsHeaderModeBadge: false,
      };
  const fallbackTitle = t(
    normalizedSourceType === "podcast"
      ? "podcast:title"
      : "player:status.audiobook",
  );
  const hasPlaybackUrl = Boolean(playbackUrl);
  const canShowAudioControls = hasPlaybackUrl;
  const audioFallbackState = getMobileUnifiedAudioFallbackMessage({
    audioLoadFailed,
    contentLoading: loading,
    hasPlaybackUrl,
  });
  const audioFallbackMessage =
    audioFallbackState === "loading"
      ? t("player:status.loadingAudio")
      : audioFallbackState === "load_failed"
        ? t("player:status.audioLoadFailed")
        : audioFallbackState === "missing"
          ? t("player:status.audioMissing")
          : null;
  const audioControlsState = getMobileUnifiedAudioControlsState({
    hasAudioPlayer: hasAudioPlayer(),
    isAudioBuffering,
    isAudioReady,
    replayTransitionActive,
  });
  const transcriptListPerformanceProps =
    getMobileUnifiedTranscriptListPerformanceProps();
  // Show the initial rows' collocations even before native viewability or the
  // audio clock supplies a position. After that, only the settled viewport
  // adds previews beyond the playback neighborhood and individual reveals.
  const previewStartIndex = visibleTranscriptWindow?.visibleStartIndex ?? 0;
  const previewEndIndex =
    visibleTranscriptWindow?.visibleEndIndex ??
    transcriptListPerformanceProps.initialNumToRender - 1;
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
    ({ viewableItems }: { viewableItems: ViewToken<SegmentItem>[] }) => {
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
  const renderTranscriptSegment = useCallback(
    ({ item: segment, index }: { item: SegmentItem; index: number }) => (
      <UnifiedPlayerSegmentRow
        segment={segment}
        selected={segment.id === visualActiveSegmentId}
        playbackActive={segment.id === activeSegment?.id}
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
        onToggleBookmark={
          normalizedSourceType === "podcast" ? undefined : toggleSegmentBookmark
        }
        onToggleClip={undefined}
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
      normalizedSourceType,
      previewStartIndex,
      previewEndIndex,
      renderInteractiveSegmentText,
      replayRevealedSegmentIds,
      toggleSegmentBookmark,
      transcriptVisibility,
      visualActiveSegmentId,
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
    const failure = error ? getMobileActionFailureFeedback(error, {}) : null;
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
                message={t(
                  normalizedSourceType === "podcast"
                    ? "podcast:player.episodeUnavailableTitle"
                    : "content:audiobook.readerUnavailable",
                )}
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

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      style={surfaces.page}
      onTouchStart={recordActiveLearning}
    >
      {restrictionError ? (
        <View className="flex-row items-center gap-3 px-3 py-2">
          <Text
            accessibilityLiveRegion="polite"
            className="flex-1 text-text-muted text-xs"
          >
            {formatMessage(restrictionError)}
          </Text>
          <RetryIconButton
            accessibilityLabel={t("player:actions.reloadPlayerContent")}
            busy={contentRetrying}
            onPress={() => void retryUnavailableContent()}
          />
        </View>
      ) : null}
      {normalizedSourceType === "audiobook" &&
      audiobookProgressRecord?.conflict ? (
        <View
          accessibilityLiveRegion="polite"
          className="border-b border-status-warning-fg bg-surface-card px-3 py-2"
          style={nativeWindFallbacks.borderBottomDefault}
        >
          <Text className="text-text-primary text-xs font-bold">
            {t("content:audiobook.progressConflictTitle")}
          </Text>
          <View className="mt-2 flex-row gap-2">
            <Pressable
              accessibilityRole="button"
              className="min-h-10 flex-1 items-center justify-center rounded-lg bg-action-primary-bg px-2"
              onPress={() => void chooseAudiobookProgressConflict("device")}
            >
              <Text className="text-text-inverse text-xs font-bold">
                {t("content:audiobook.useDevicePosition", {
                  position: formatSeconds(
                    audiobookProgressRecord.positionSeconds,
                  ),
                })}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              className="min-h-10 flex-1 items-center justify-center rounded-lg border border-border-default px-2"
              onPress={() => void chooseAudiobookProgressConflict("server")}
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-primary text-xs font-bold">
                {t("content:audiobook.useSyncedPosition", {
                  position: formatSeconds(
                    audiobookProgressRecord.conflict.server.positionSeconds,
                  ),
                })}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}
      <View
        className="border-b border-border-default bg-surface-canvas"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <View className="flex-row items-center gap-2 px-3 py-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("player:actions.back")}
            onPress={() => router.back()}
            className="h-9 w-9 shrink-0 rounded-lg border border-border-default bg-surface-card items-center justify-center"
            style={nativeWindFallbacks.borderDefault}
          >
            <ChevronLeft size={21} color={colors.text.secondary} />
          </Pressable>

          {normalizedSourceType === "podcast" ? (
            artworkUrl ? (
              <Image
                source={{ uri: artworkUrl }}
                contentFit="cover"
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  backgroundColor: colors.surface.raised,
                }}
              />
            ) : (
              <View
                className="h-8 w-8 rounded-lg border border-border-default bg-surface-raised items-center justify-center"
                style={nativeWindFallbacks.borderDefault}
              >
                <Text className="text-text-muted text-[9px] font-bold">P</Text>
              </View>
            )
          ) : null}

          <View className="min-w-0 flex-1">
            <Text className="text-text-muted text-[9px] uppercase font-bold">
              {t(
                normalizedSourceType === "podcast"
                  ? "podcast:title"
                  : "player:status.audiobook",
              )}
            </Text>
            <Text
              className="text-text-primary text-xs font-bold"
              numberOfLines={1}
            >
              {title || fallbackTitle}
            </Text>
          </View>

          {normalizedSourceType === "audiobook" && transcriptChoices ? (
            <AudiobookTranscriptPicker model={transcriptChoices} />
          ) : null}
          {mobileLayout.headerControlRows.includes("transcriptVisibility") ? (
            <PodcastTranscriptVisibilityButton
              value={transcriptVisibility}
              onChange={handleTranscriptVisibilityChange}
            />
          ) : null}

          {mobileLayout.headerControlRows.includes("sessionControls") ? (
            <Pressable
              onPress={() => setShowSessionTools((value) => !value)}
              accessibilityRole="button"
              accessibilityLabel={t("player:session.tools")}
              accessibilityState={{ expanded: showSessionTools }}
              testID="player-session-tools-toggle"
              className="shrink-0 rounded-lg border border-border-default bg-surface-card items-center justify-center"
              style={[
                themedPlayerRouteStyles.sessionToolsButton,
                showSessionTools
                  ? nativeWindFallbacks.primarySoft
                  : nativeWindFallbacks.borderDefault,
              ]}
            >
              <SlidersHorizontal
                size={15}
                color={
                  showSessionTools
                    ? colors.action.primaryBg
                    : colors.text.secondary
                }
              />
            </Pressable>
          ) : null}
        </View>

        {showSessionTools ? (
          <View
            className="mx-3 mb-3 rounded-xl border border-border-default p-3"
            style={[
              nativeWindFallbacks.borderDefault,
              { backgroundColor: colors.surface.card },
            ]}
          >
            {normalizedSourceType === "podcast" ? (
              <>
                <View className="flex-row items-center justify-between gap-3">
                  <Text className="flex-1 text-text-primary text-xs font-semibold">
                    {t("player:session.replayAfterMark")}
                  </Text>
                  <Pressable
                    accessibilityRole="switch"
                    accessibilityLabel={t("player:session.replayAfterMark")}
                    accessibilityState={{
                      checked: unclearMarkAutoReplayCount > 0,
                    }}
                    onPress={() =>
                      setUnclearMarkAutoReplayCount(
                        unclearMarkAutoReplayCount > 0 ? 0 : 2,
                      )
                    }
                    className="h-8 min-w-[52px] rounded-lg border border-border-default items-center justify-center px-2"
                    style={
                      unclearMarkAutoReplayCount > 0
                        ? nativeWindFallbacks.primarySoft
                        : nativeWindFallbacks.borderDefault
                    }
                  >
                    <Text
                      className={`text-[10px] font-bold ${
                        unclearMarkAutoReplayCount > 0
                          ? "text-action-primary-bg"
                          : "text-text-muted"
                      }`}
                    >
                      {t(
                        unclearMarkAutoReplayCount > 0
                          ? "player:state.on"
                          : "player:state.off",
                      )}
                    </Text>
                  </Pressable>
                </View>

                <View className="mt-3 flex-row gap-1.5">
                  {[1, 2, 3, 4, 5].map((count) => (
                    <Pressable
                      key={count}
                      accessibilityRole="button"
                      accessibilityLabel={t("player:session.replayCountA11y", {
                        count,
                      })}
                      accessibilityState={{
                        selected: unclearMarkAutoReplayCount === count,
                      }}
                      onPress={() => setUnclearMarkAutoReplayCount(count)}
                      className="h-8 flex-1 rounded-lg border border-border-default items-center justify-center"
                      style={
                        unclearMarkAutoReplayCount === count
                          ? nativeWindFallbacks.primarySoft
                          : nativeWindFallbacks.borderDefault
                      }
                    >
                      <Text
                        className={`text-[10px] font-bold ${
                          unclearMarkAutoReplayCount === count
                            ? "text-action-primary-bg"
                            : "text-text-secondary"
                        }`}
                      >
                        ×{formatter.formatNumber(count)}
                      </Text>
                    </Pressable>
                  ))}
                </View>

                <View
                  className="my-3 h-px bg-border-default"
                  style={{ backgroundColor: colors.border.default }}
                />

                <View className="flex-row items-center justify-between gap-3">
                  <Text className="flex-1 text-text-primary text-xs font-semibold">
                    {t("player:session.revealFinal")}
                  </Text>
                  <Pressable
                    accessibilityRole="switch"
                    accessibilityLabel={t("player:session.revealFinal")}
                    accessibilityState={{
                      checked: revealContextOnFinalReplay,
                      disabled: unclearMarkAutoReplayCount <= 0,
                    }}
                    disabled={unclearMarkAutoReplayCount <= 0}
                    onPress={() =>
                      setRevealContextOnFinalReplay(!revealContextOnFinalReplay)
                    }
                    className="h-8 min-w-[52px] rounded-lg border border-border-default items-center justify-center px-2"
                    style={[
                      revealContextOnFinalReplay
                        ? nativeWindFallbacks.primarySoft
                        : nativeWindFallbacks.borderDefault,
                      unclearMarkAutoReplayCount <= 0
                        ? { opacity: 0.45 }
                        : null,
                    ]}
                  >
                    <Text
                      className={`text-[10px] font-bold ${
                        revealContextOnFinalReplay
                          ? "text-action-primary-bg"
                          : "text-text-muted"
                      }`}
                    >
                      {t(
                        revealContextOnFinalReplay
                          ? "player:state.on"
                          : "player:state.off",
                      )}
                    </Text>
                  </Pressable>
                </View>

                <View
                  className="my-3 h-px bg-border-default"
                  style={{ backgroundColor: colors.border.default }}
                />
              </>
            ) : null}

            <View className="flex-row items-center justify-between gap-3">
              <Text className="flex-1 text-text-primary text-xs font-semibold">
                {t("player:session.subtitleOffset")}
              </Text>
              <View className="flex-row items-center">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("player:session.decreaseOffset")}
                  className="h-8 w-8 rounded-lg border border-border-default items-center justify-center"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() =>
                    setSubtitleOffsetSeconds(subtitleOffsetSeconds - 0.1)
                  }
                >
                  <Text className="text-text-secondary text-sm font-bold">
                    −
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("player:session.resetOffset")}
                  className="mx-1 h-8 min-w-[54px] rounded-lg border border-border-default items-center justify-center px-2"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() => setSubtitleOffsetSeconds(0)}
                >
                  <Text className="text-text-secondary text-[10px] font-bold">
                    {t("player:session.offsetValue", {
                      value: `${subtitleOffsetSeconds >= 0 ? "+" : ""}${formatter.formatNumber(
                        subtitleOffsetSeconds,
                        {
                          minimumFractionDigits: 1,
                          maximumFractionDigits: 1,
                        },
                      )}`,
                    })}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("player:session.increaseOffset")}
                  className="h-8 w-8 rounded-lg border border-border-default items-center justify-center"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() =>
                    setSubtitleOffsetSeconds(subtitleOffsetSeconds + 0.1)
                  }
                >
                  <Text className="text-text-secondary text-sm font-bold">
                    +
                  </Text>
                </Pressable>
                {normalizedSourceType === "podcast" ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("player:alignment.action")}
                    accessibilityHint={t(
                      transcriptAlignment.busy
                        ? "player:alignment.busy"
                        : "player:alignment.action",
                    )}
                    accessibilityState={{
                      busy: transcriptAlignment.busy,
                      disabled: transcriptAlignment.busy,
                    }}
                    disabled={transcriptAlignment.busy}
                    onPress={alignSubtitles}
                    hitSlop={6}
                    className="ms-1 h-8 w-8 items-center justify-center rounded-lg border border-border-default"
                    style={nativeWindFallbacks.borderDefault}
                  >
                    {transcriptAlignment.busy ? (
                      <ActivityIndicator
                        size="small"
                        color={colors.text.secondary}
                      />
                    ) : (
                      <ScanLine size={16} color={colors.text.secondary} />
                    )}
                  </Pressable>
                ) : null}
              </View>
            </View>
          </View>
        ) : null}
      </View>

      <FlatList
        testID="intensive-transcript"
        ref={transcriptListRef}
        data={adjustedSegments}
        keyExtractor={(segment) => segment.id}
        className="flex-1"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: 24,
        }}
        onScrollToIndexFailed={({
          index,
          highestMeasuredFrameIndex,
          averageItemLength,
        }) => {
          if (
            !transcriptFollowingPlaybackRef.current ||
            Date.now() < transcriptUserScrollSuppressUntilRef.current
          ) {
            pendingTranscriptAutoScrollRef.current = null;
            return;
          }
          const fallbackIndex = getMobileUnifiedTranscriptFallbackIndex({
            highestMeasuredFrameIndex,
            targetIndex: index,
          });
          if (
            index > highestMeasuredFrameIndex &&
            Number.isFinite(averageItemLength) &&
            averageItemLength > 0
          ) {
            // Mount the distant playing row before retrying exact alignment.
            transcriptListRef.current?.scrollToOffset({
              offset: averageItemLength * index,
              animated: false,
            });
          } else if (fallbackIndex === null) {
            pendingTranscriptAutoScrollRef.current = null;
          } else {
            transcriptListRef.current?.scrollToIndex({
              index: fallbackIndex,
              animated: true,
              viewPosition: 0.35,
            });
          }
          const pending = pendingTranscriptAutoScrollRef.current;
          if (!pending || pending.retriedAfterFailure) return;
          pendingTranscriptAutoScrollRef.current = {
            ...pending,
            retriedAfterFailure: true,
          };
          if (transcriptAutoScrollRetryTimeoutRef.current) {
            clearTimeout(transcriptAutoScrollRetryTimeoutRef.current);
          }
          transcriptAutoScrollRetryTimeoutRef.current = setTimeout(() => {
            transcriptAutoScrollRetryTimeoutRef.current = null;
            const currentPending = pendingTranscriptAutoScrollRef.current;
            if (!transcriptFollowingPlaybackRef.current) return;
            if (
              currentPending?.segmentId !== pending.segmentId ||
              currentPending.index !== pending.index
            ) {
              return;
            }
            transcriptListRef.current?.scrollToIndex({
              index: pending.index,
              animated: true,
              viewPosition: 0.35,
            });
            lastTranscriptAutoScrolledSegmentIdRef.current = pending.segmentId;
          }, 250);
        }}
        ListEmptyComponent={
          <View
            className="rounded-2xl border border-border-default bg-surface-card px-5 py-8 items-center"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-primary font-semibold">
              {t("player:status.noTranscriptSegments")}
            </Text>
            <Text className="text-text-muted text-sm text-center mt-2">
              {t("player:status.audioStillAvailable")}
            </Text>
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
        onScrollBeginDrag={beginTranscriptBrowse}
        onScrollEndDrag={endTranscriptBrowse}
        onMomentumScrollBegin={beginTranscriptMomentum}
        onMomentumScrollEnd={endTranscriptMomentum}
        onViewableItemsChanged={handleTranscriptViewableItemsChanged}
        viewabilityConfig={transcriptViewabilityConfigRef.current}
        {...transcriptListPerformanceProps}
      />

      <View
        className="border-t border-border-default bg-surface-card px-4 pt-2 pb-3"
        style={nativeWindFallbacks.borderTopDefault}
      >
        {mobileLayout.footerStatusKind !== "playbackOnly" &&
        (normalizedSourceType !== "audiobook" ||
          adjustedSegments.length > 0) ? (
          <View className="mb-2">
            <Text className="text-text-muted text-[10px] uppercase font-bold">
              {t("player:status.nowPlaying")}
            </Text>
            <Text
              className="text-text-primary text-sm font-semibold"
              numberOfLines={1}
            >
              {actionSegment?.text ||
                activeSegment?.text ||
                t("player:status.selectTranscriptFocus")}
            </Text>
          </View>
        ) : null}

        {normalizedSourceType === "podcast" && focusActionSegment ? (
          <View className="mb-2 flex-row items-center gap-1.5">
            <PodcastMarkButton onPress={markUnclear} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(
                focusActionSegmentBookmarked
                  ? "player:actions.removeSavedSentence"
                  : "player:actions.saveCurrentSentence",
              )}
              accessibilityState={{ selected: focusActionSegmentBookmarked }}
              onPress={saveFocusActionSegment}
              className="h-9 flex-1 rounded-lg border border-border-default flex-row items-center justify-center gap-1.5"
              style={nativeWindFallbacks.borderDefault}
            >
              <StateTransition stateKey={focusActionSegmentBookmarked}>
                <Bookmark
                  size={14}
                  color={
                    focusActionSegmentBookmarked
                      ? colors.action.primaryBg
                      : colors.text.secondary
                  }
                  fill={
                    focusActionSegmentBookmarked
                      ? colors.action.primaryBg
                      : "none"
                  }
                />
              </StateTransition>
              <Text
                className={`text-[10px] font-bold uppercase ${
                  focusActionSegmentBookmarked
                    ? "text-action-primary-bg"
                    : "text-text-secondary"
                }`}
              >
                {t("player:actions.save")}
              </Text>
            </Pressable>
            {podcastClipAvailable ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t(
                  focusActionSegmentClipped
                    ? "player:actions.removeClip"
                    : "player:actions.clipMoment",
                )}
                accessibilityState={{ selected: focusActionSegmentClipped }}
                onPress={() => togglePodcastClip()}
                className="h-9 flex-1 rounded-lg border border-border-default flex-row items-center justify-center gap-1.5"
                style={
                  focusActionSegmentClipped
                    ? nativeWindFallbacks.primarySoft
                    : nativeWindFallbacks.borderDefault
                }
              >
                <Scissors
                  size={14}
                  color={
                    focusActionSegmentClipped
                      ? colors.action.primaryBg
                      : colors.text.secondary
                  }
                />
                <Text
                  className={`text-[10px] font-bold uppercase ${
                    focusActionSegmentClipped
                      ? "text-action-primary-bg"
                      : "text-text-secondary"
                  }`}
                >
                  {t("player:actions.clip")}
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("player:actions.backToPlaying")}
              onPress={returnToPlayingTranscript}
              hitSlop={4}
              className="h-9 w-9 rounded-lg items-center justify-center"
            >
              <LocateFixed size={16} color={colors.text.secondary} />
            </Pressable>
          </View>
        ) : null}

        {activeReplayInfo ? (
          <Text
            accessibilityRole="text"
            className="mb-2 text-center text-action-info-bg text-[10px] font-bold uppercase"
          >
            {t("player:notices.replayProgress", {
              current: formatter.formatNumber(
                activeReplayInfo.totalLoops -
                  activeReplayInfo.remainingLoops +
                  1,
              ),
              total: formatter.formatNumber(activeReplayInfo.totalLoops),
            })}
            {activeReplayInfo.remainingLoops === 1 &&
            revealContextOnFinalReplay &&
            transcriptVisibility === "mask"
              ? ` · ${t("player:notices.contextRevealed")}`
              : ""}
          </Text>
        ) : null}

        <PlaybackSeekBar
          accessibilityLabel={t("player:actions.seekAudio")}
          disabled={audioControlsState.seekDisabled}
          durationMillis={totalAudioSeconds * 1000}
          positionMillis={currentAudioSeconds * 1000}
          onSeek={seekFromProgress}
          testIDPrefix="intensive-seek-bar"
        />
        <View className="flex-row justify-between mt-1 mb-2">
          <Text className="text-text-muted text-[10px]">
            {formatSeconds(currentAudioSeconds)}
          </Text>
          <Text className="text-text-muted text-[10px]">
            {formatSeconds(totalAudioSeconds)}
          </Text>
        </View>

        {canShowAudioControls ? (
          <>
            <View className="flex-row items-center justify-center gap-5">
              <TouchableOpacity
                accessibilityLabel={t("player:actions.skipBack")}
                accessibilityRole="button"
                className="w-11 h-11 rounded-full bg-surface-raised border border-border-default items-center justify-center"
                style={nativeWindFallbacks.borderDefault}
                disabled={audioControlsState.seekDisabled}
                onPress={() =>
                  void seekWithActivity(
                    currentAudioSeconds - 15,
                    "skip",
                    "skip_back_15",
                  )
                }
              >
                <SkipBack
                  size={18}
                  color={
                    isAudioReady ? colors.text.secondary : colors.text.muted
                  }
                />
              </TouchableOpacity>
              <UnifiedPlayerPlayButton
                isPlaying={isAudioPlaying}
                isBusy={audioControlsState.showPlayBusyIndicator}
                onPress={() => void toggleAudioPlay()}
                disabled={audioControlsState.playDisabled}
              />
              <TouchableOpacity
                accessibilityLabel={t("player:actions.skipForward")}
                accessibilityRole="button"
                className="w-11 h-11 rounded-full bg-surface-raised border border-border-default items-center justify-center"
                style={nativeWindFallbacks.borderDefault}
                disabled={audioControlsState.seekDisabled}
                onPress={() =>
                  void seekWithActivity(
                    currentAudioSeconds + 15,
                    "skip",
                    "skip_forward_15",
                  )
                }
              >
                <SkipForward
                  size={18}
                  color={
                    isAudioReady ? colors.text.secondary : colors.text.muted
                  }
                />
              </TouchableOpacity>
            </View>

            {mobileLayout.footerControlRows.includes("loopControls") ? (
              <View className="mt-2 flex-row flex-wrap justify-center items-center gap-1.5">
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={t("player:loop.currentSegment")}
                  className="h-7 rounded border border-border-default bg-surface-card px-1.5 flex-row items-center gap-1"
                  style={
                    loopMode === "segment"
                      ? nativeWindFallbacks.primarySoft
                      : nativeWindFallbacks.borderDefault
                  }
                  onPress={toggleSegmentLoop}
                >
                  <Repeat
                    size={12}
                    color={
                      loopMode === "segment"
                        ? colors.action.primaryBg
                        : colors.text.secondary
                    }
                  />
                  <Text
                    className={`text-[10px] font-bold ${
                      loopMode === "segment"
                        ? "text-action-primary-bg"
                        : "text-text-secondary"
                    }`}
                  >
                    {t("player:loop.line")}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={t("player:loop.setA")}
                  className="h-7 rounded border border-border-default bg-surface-card px-1.5 flex-row items-center gap-1"
                  style={
                    loopStart != null
                      ? nativeWindFallbacks.primarySoft
                      : nativeWindFallbacks.borderDefault
                  }
                  onPress={setABStart}
                >
                  <Flag
                    size={12}
                    color={
                      loopStart != null
                        ? colors.action.primaryBg
                        : colors.text.secondary
                    }
                  />
                  <Text
                    className={`text-[10px] font-bold ${
                      loopStart != null
                        ? "text-action-primary-bg"
                        : "text-text-secondary"
                    }`}
                  >
                    A
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={t("player:loop.setB")}
                  className="h-7 rounded border border-border-default bg-surface-card px-1.5 flex-row items-center gap-1"
                  style={
                    loopEnd != null
                      ? nativeWindFallbacks.primarySoft
                      : nativeWindFallbacks.borderDefault
                  }
                  onPress={setABEnd}
                >
                  <Flag
                    size={12}
                    color={
                      loopEnd != null
                        ? colors.action.primaryBg
                        : colors.text.secondary
                    }
                  />
                  <Text
                    className={`text-[10px] font-bold ${
                      loopEnd != null
                        ? "text-action-primary-bg"
                        : "text-text-secondary"
                    }`}
                  >
                    B
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={t("player:loop.toggleAb")}
                  className="h-7 rounded border border-border-default bg-surface-card px-1.5 flex-row items-center gap-1"
                  style={[
                    loopMode === "ab"
                      ? nativeWindFallbacks.primarySoft
                      : nativeWindFallbacks.borderDefault,
                    loopStart == null || loopEnd == null || loopEnd <= loopStart
                      ? { opacity: 0.4 }
                      : null,
                  ]}
                  disabled={
                    loopStart == null || loopEnd == null || loopEnd <= loopStart
                  }
                  onPress={toggleABLoop}
                >
                  <Repeat
                    size={12}
                    color={
                      loopMode === "ab"
                        ? colors.action.primaryBg
                        : colors.text.secondary
                    }
                  />
                  <Text
                    className={`text-[10px] font-bold ${
                      loopMode === "ab"
                        ? "text-action-primary-bg"
                        : "text-text-secondary"
                    }`}
                  >
                    {t("player:loop.ab")}
                  </Text>
                </TouchableOpacity>

                <View
                  className="h-7 rounded-full border border-border-default bg-surface-canvas px-2 flex-row items-center"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <Text className="text-text-muted text-[10px] font-bold">
                    {t("player:loop.label")} {loopModeLabel}
                  </Text>
                  {loopStart != null ? (
                    <Text className="ml-2 text-text-muted text-[10px] font-bold">
                      A {formatSeconds(loopStart)}
                    </Text>
                  ) : null}
                  {loopEnd != null ? (
                    <Text className="ml-2 text-text-muted text-[10px] font-bold">
                      B {formatSeconds(loopEnd)}
                    </Text>
                  ) : null}
                  {loopStart != null || loopEnd != null ? (
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={t("player:loop.clearPoints")}
                      className="ml-1 h-5 w-5 rounded-full items-center justify-center"
                      onPress={clearABLoop}
                    >
                      <X size={12} color={colors.text.muted} />
                    </TouchableOpacity>
                  ) : null}
                </View>
              </View>
            ) : null}
          </>
        ) : (
          <Text className="text-text-muted text-xs text-center py-2">
            {audioFallbackMessage}
          </Text>
        )}
        {canShowAudioControls && audioFallbackMessage ? (
          <View className="items-center pt-2">
            <Text
              accessibilityLiveRegion="polite"
              accessibilityRole={audioLoadFailed ? "alert" : undefined}
              className="text-text-muted text-xs text-center"
            >
              {audioFallbackMessage}
            </Text>
            {audioLoadFailed ? (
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
          onPress={() => setShowStudyBasketDrawer(true)}
          className="rounded-l-2xl border border-r-0 border-border-default bg-surface-card px-2 py-2 shadow-lg"
          style={[
            nativeWindFallbacks.borderDefault,
            {
              position: "absolute",
              right: 0,
              top: "50%",
              transform: [{ translateY: -36 }],
              zIndex: 50,
            },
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
                  hitSlop={6}
                  onPress={togglePodcastClipPlan}
                  className="flex-row items-center justify-center gap-1.5"
                  style={[
                    themedPlayerRouteStyles.studyBasketHeaderButton,
                    podcastClipPlanVisible
                      ? themedPlayerRouteStyles.studyBasketHeaderButtonActive
                      : null,
                  ]}
                >
                  <Scissors
                    size={16}
                    color={
                      podcastClipPlanVisible
                        ? colors.action.primaryBg
                        : colors.text.muted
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
            key={studyBasketDrawerKey}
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
        generatedImage={generatedImage}
        isGeneratingImage={isGeneratingImage}
        imagePrompt={imagePrompt}
        onExplainStyle={changeExplainStyle}
        onGenerateImage={generateImage}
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
