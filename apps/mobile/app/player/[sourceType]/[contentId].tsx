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
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  type ViewToken,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMutation } from "@tanstack/react-query";
import {
  lexicalMasteryApi,
  podcastReviewApi,
  reviewApi,
} from "@lumoralingo/api";
import { usePodcastStore, useSettingsStore } from "@lumoralingo/store";
import {
  type CollocationDisplayLevel,
  type CollocationStore,
  filterCollocationsByLevel,
  buildEffectiveHighlightSets,
  getPodcastClipPlanScopeKey,
  mergeLookupItemsIntoStudyHighlights,
  useCollocationLoader,
  WordbookMatcher,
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
  ChevronLeft,
  CircleAlert,
  Flag,
  ListChecks,
  Repeat,
  Scissors,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  X,
  Pause,
  Play,
} from "lucide-react-native";
import { nativeWindFallbacks } from "../../../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../../../src/styles/surfaces";
import { colorTokens, rgbaToken } from "../../../src/styles/tokens";
import { showNativeAlert } from "../../../src/components/ui/nativeDialog";
import { showNativeNotice } from "../../../src/components/ui/nativeNotice";
import { NativeBottomSheet } from "../../../src/components/ui/NativeBottomSheet";
import { audioService } from "../../../src/services/AudioService";
import { useWordExplainer } from "../../../src/hooks/useWordExplainer";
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
import { useInlineExpoAudioPlayer } from "../../../src/features/player/useInlineExpoAudioPlayer";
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
  renderHighlightedText,
} from "../../../src/features/player/unifiedPlayerUtils";
import {
  FocusListeningPanel,
  StudyBasketDrawerContent,
  UnifiedPlayerSegmentRow,
} from "../../../src/features/player/UnifiedPlayerPanels";
import {
  getMobileUnifiedAudioControlsState,
  getMobileUnifiedAudioFallbackMessage,
  getMobileUnifiedCollocationLoaderOptions,
  getMobileUnifiedCollocationWindowTexts,
  getMobileUnifiedModeSwitchPresentation,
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
  shouldHideMobileUnifiedPlayerTranscript,
  shouldShowMobileUnifiedFocusPanel,
} from "../../../src/features/player/mobileUnifiedPlayerLayout";
import { buildNativeSentenceTokenSpans } from "../../../src/features/reading/native/renderSentenceTokens";
import { getNativeSentenceTokenStyle } from "../../../src/features/reading/native/NativeSentence";
import { mobileRoutes } from "../../../src/navigation/routes";
import {
  getHighlightStateSnapshot,
  refreshActiveWordbookSnapshot,
  subscribeHighlightState,
} from "../../../src/lib/activeWordbookSnapshot";
import { useActiveMobilePersistenceScopeKey } from "../../../src/lib/useActiveMobilePersistenceScopeKey";
import { usePodcastSubtitleOffsetSession } from "../../../src/features/player/podcastSubtitleOffsetSessionStore";
import { useFocusedActivitySource } from "../../../src/currentActivity/useFocusedActivitySource";
import { PodcastClipPlanCard } from "../../../src/features/player/PodcastClipPlanCard";
import {
  flushPendingPodcastClipUploads,
  materializePodcastClipUploads,
} from "../../../src/features/podcast/podcastClipUploadQueue";

const EMPTY_WORD_HIGHLIGHTS = new Set<string>();
const TRANSCRIPT_USER_SCROLL_SUPPRESS_MS = 2500;
const TRANSCRIPT_COLLOCATION_PREVIEW_RADIUS = 2;

function InteractiveSegmentText({
  segment,
  selected,
  playbackActive,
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
  const subscribeCollocations = useCallback(
    (listener: () => void) =>
      collocationStore.subscribeSentences([segment.text], listener),
    [collocationStore, segment.text],
  );
  const getCollocationSnapshot = useCallback(
    () => collocationStore.getSentencesSnapshot([segment.text]),
    [collocationStore, segment.text],
  );
  useSyncExternalStore(
    subscribeCollocations,
    getCollocationSnapshot,
    getCollocationSnapshot,
  );

  const rawCollocations = collocationStore.getCollocations(segment.text) || [];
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
    preserveWordBoundaries: false,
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
      transcriptTextHidden: false,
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
        style={getNativeSentenceTokenStyle(span.variant)}
      >
        <Text className={tokenTextClass}>{span.text}</Text>
      </Pressable>
    );
  });
}

export default function UnifiedPlayerRoute() {
  const router = useRouter();
  const { sourceType, contentId } = useLocalSearchParams<{
    sourceType: string;
    contentId: string;
  }>();

  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(
    null,
  );
  const [activeReplayInfo, setActiveReplayInfo] = useState<{
    targetId: string;
    remainingLoops: number;
    startSeconds: number;
    endSeconds: number;
  } | null>(null);
  const [showSessionTools, setShowSessionTools] = useState(false);
  const [showStudyBasketDrawer, setShowStudyBasketDrawer] = useState(false);
  const [focusListeningActive, setFocusListeningActive] = useState(false);
  const [loopMode, setLoopMode] = useState<"off" | "segment" | "ab">("off");
  const [loopStart, setLoopStart] = useState<number | null>(null);
  const [loopEnd, setLoopEnd] = useState<number | null>(null);
  const [loopSegmentId, setLoopSegmentId] = useState<string | null>(null);
  const [manualClipEvidenceBySegment, setManualClipEvidenceBySegment] =
    useState<Map<number, { evidenceKey: string; positionSeconds: number }>>(
      new Map(),
    );
  const [clipPlanReadyContentKey, setClipPlanReadyContentKey] = useState<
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
  const pendingTranscriptCollocationWindowRef = useRef<{
    visibleStartIndex: number;
    visibleEndIndex: number;
  } | null>(null);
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
  const unclearMarkAutoReplayCount = useSettingsStore(
    (state) => state.unclearMarkAutoReplayCount,
  );
  const collocationDisplayLevel = useSettingsStore(
    (state) => state.collocationDisplayLevel,
  );
  const focusListeningTranscriptRevealOnDemand = useSettingsStore(
    (state) => state.focusListeningTranscriptRevealOnDemand,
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
    isExplaining,
    contextExplanation,
    explanationStore,
    currentSentenceContext,
    explainStyle,
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    contextualLookupSession,
    conversation,
    openLookup,
    setExtraContext,
    closeInspector,
    changeExplainStyle,
    generateImage,
    recordLookupInteraction,
  } = useWordExplainer();

  const subtitleOffsetSeconds =
    sourceType === "podcast"
      ? podcastSubtitleOffsetSeconds
      : audiobookSubtitleOffsetSeconds;

  const {
    normalizedSourceType,
    loading,
    error,
    title,
    adjustedSegments,
    playbackUrl,
    downloadedPodcastAudioPath,
    artworkUrl,
  } = useUnifiedPlayerContent({
    sourceType,
    contentId,
    subtitleOffsetSeconds,
    podcastScopeKey: podcastAccountScopeKey,
  });
  const transcriptDurationSeconds = useMemo(
    () =>
      adjustedSegments.reduce(
        (duration, segment) => Math.max(duration, segment.endTime || 0),
        0,
      ),
    [adjustedSegments],
  );
  const showFocusListeningPanel = normalizedSourceType
    ? shouldShowMobileUnifiedFocusPanel({
        sourceType: normalizedSourceType,
        focusListeningActive,
      })
    : false;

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
    setLookupItems([]);
    setSessionKnownWords(new Set());
    setShowSessionTools(false);
    setShowStudyBasketDrawer(false);
    setFocusListeningActive(normalizedSourceType === "podcast");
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
    previousActiveSegmentsRef.current = null;
    previousActiveSegmentIndexRef.current = null;
    stickyTranscriptActiveSegmentIndexRef.current = null;
    stickyTranscriptContentKeyRef.current = null;
    setClipPlanReadyContentKey(null);
  }, [contentId, normalizedSourceType, setLookupItems]);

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
    audioPositionSecondsRef,
    isAudioPlayingRef,
    isAudioReady,
    audioLoadFailed,
    isAudioPlaying,
    isAudioBuffering,
    currentAudioSeconds,
    totalAudioSeconds,
    playbackProgressPercent,
    hasAudioPlayer,
    pauseAudio,
    resumeAudio,
    seekAudio,
    toggleAudioPlay,
  } = useInlineExpoAudioPlayer({
    sourceType: normalizedSourceType,
    contentId,
    playbackUrl,
    fallbackDurationSeconds: transcriptDurationSeconds,
    onResetReplay: resetReplay,
  });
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
          console.warn("Could not restore Podcast Clip markers:", clipError);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [podcastClipAvailable, podcastClipScopeKey, podcastEpisodeId]);

  const openPodcastClipPlan = useCallback(() => {
    if (!podcastClipAvailable || !contentId) return;
    setClipPlanReadyContentKey(`podcast:${contentId}`);
    setShowStudyBasketDrawer(true);
  }, [contentId, podcastClipAvailable]);
  const podcastClipPlanReady =
    podcastClipAvailable &&
    totalAudioSeconds > 0 &&
    currentAudioSeconds >= Math.max(totalAudioSeconds - 1, 0);

  useEffect(() => {
    if (!podcastClipPlanReady || !contentId) return;
    const key = `podcast:${contentId}`;
    if (clipPlanReadyContentKey === key) return;
    openPodcastClipPlan();
  }, [
    clipPlanReadyContentKey,
    contentId,
    openPodcastClipPlan,
    podcastClipPlanReady,
  ]);
  const podcastClipPlanVisible =
    podcastClipAvailable &&
    Boolean(contentId) &&
    clipPlanReadyContentKey === `podcast:${contentId}`;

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
            id: contentId,
            title: title || undefined,
          }
        : null,
    [contentId, normalizedSourceType, title],
  );
  const playerActivityContribution = useMemo(
    () =>
      normalizedSourceType && contentId
        ? createMediaActivityContribution({
            id: "mobile:unified-player",
            platform: "mobile",
            title: title || "Player",
            priority: 50,
            resource: {
              type:
                normalizedSourceType === "podcast"
                  ? "podcast_episode"
                  : "audiobook_chapter",
              id: contentId,
              title: title || undefined,
            },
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
            segments: adjustedSegments.map((segment) => ({
              index: segment.segmentIndex,
              text: segment.text,
              startSeconds: segment.startTime,
              endSeconds: segment.endTime,
            })),
            selectedLookup: selectedWord
              ? {
                  term: selectedWord,
                  sentenceIndex:
                    selectedSegment?.segmentIndex ??
                    activeSegment?.segmentIndex ??
                    undefined,
                  sentenceText: currentSentenceContext,
                  sourceId: `${normalizedSourceType}:${contentId}`,
                }
              : undefined,
          })
        : null,
    [
      activeSegment?.segmentIndex,
      adjustedSegments,
      contentId,
      currentSentenceContext,
      isAudioPlaying,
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
          signature: `${normalizedSourceType || ""}:${contentId || ""}:${selectedSegment?.segmentIndex ?? activeSegment?.segmentIndex ?? ""}:${roundedActivityPositionSeconds}:${isAudioPlaying ? "playing" : "paused"}:${selectedWord || ""}`,
        }
      : null,
  );

  const loopModeLabel =
    loopMode === "segment" ? "Line" : loopMode === "ab" ? "A-B" : "Off";
  const loopSegment = loopSegmentId
    ? (adjustedSegments.find((segment) => segment.id === loopSegmentId) ?? null)
    : null;
  const toggleSegmentLoop = useCallback(() => {
    resetReplay();
    if (loopMode === "segment") {
      setLoopSegmentId(null);
      setLoopMode("off");
      return;
    }

    const target = actionSegment ?? activeSegment;
    if (!target) {
      showNativeNotice({
        message: "Select a transcript line first.",
        tone: "warning",
      });
      return;
    }

    setLoopSegmentId(target.id);
    setLoopMode("segment");
  }, [actionSegment, activeSegment, loopMode, resetReplay]);
  const setABStart = useCallback(() => {
    resetReplay();
    setLoopStart(currentAudioSeconds);
    setLoopEnd((previousEnd) =>
      previousEnd != null && previousEnd <= currentAudioSeconds
        ? null
        : previousEnd,
    );
    setLoopMode("ab");
  }, [currentAudioSeconds, resetReplay]);
  const setABEnd = useCallback(() => {
    resetReplay();
    setLoopEnd(
      loopStart != null && currentAudioSeconds <= loopStart
        ? loopStart + 0.1
        : currentAudioSeconds,
    );
    setLoopMode("ab");
  }, [currentAudioSeconds, loopStart, resetReplay]);
  const clearABLoop = useCallback(() => {
    setLoopStart(null);
    setLoopEnd(null);
    setLoopMode((previousMode) =>
      previousMode === "ab" ? "off" : previousMode,
    );
  }, []);
  const toggleABLoop = useCallback(() => {
    resetReplay();
    setLoopMode((previousMode) => {
      if (previousMode === "ab") return "off";
      if (loopStart != null && loopEnd != null && loopEnd > loopStart) {
        return "ab";
      }
      return previousMode;
    });
  }, [loopEnd, loopStart, resetReplay]);

  useEffect(() => {
    if (!isAudioPlaying || activeReplayInfo || replayTransitionActive) return;

    const now = Date.now();
    if (now - lastLoopJumpAtRef.current < 120) return;

    if (loopMode === "segment") {
      const target = loopSegment ?? activeSegment;
      if (!target || currentAudioSeconds < target.endTime - 0.03) return;
      lastLoopJumpAtRef.current = now;
      void seekAudio(Math.max(0, target.startTime), "replay");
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
      void seekAudio(Math.max(0, loopStart), "replay");
    }
  }, [
    activeReplayInfo,
    activeSegment,
    currentAudioSeconds,
    isAudioPlaying,
    loopEnd,
    loopMode,
    loopSegment,
    loopStart,
    replayTransitionActive,
    seekAudio,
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

  const clearPendingTranscriptCollocationWindow = useCallback(() => {
    pendingTranscriptCollocationWindowRef.current = null;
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
    transcriptUserScrollSuppressUntilRef.current =
      Date.now() + TRANSCRIPT_USER_SCROLL_SUPPRESS_MS;
    clearPendingTranscriptAutoScroll();
  }, [clearPendingTranscriptAutoScroll]);

  const beginTranscriptBrowse = useCallback(() => {
    suppressTranscriptAutoScrollForUserBrowse();
    transcriptBrowsingActiveRef.current = true;
    if (transcriptBrowseIdleTimeoutRef.current) {
      clearTimeout(transcriptBrowseIdleTimeoutRef.current);
      transcriptBrowseIdleTimeoutRef.current = null;
    }
    clearPendingTranscriptCollocationWindow();
  }, [
    clearPendingTranscriptCollocationWindow,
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

      transcriptCollocationWindowTimeoutRef.current = setTimeout(() => {
        transcriptCollocationWindowTimeoutRef.current = null;
        const pendingWindow = pendingTranscriptCollocationWindowRef.current;
        pendingTranscriptCollocationWindowRef.current = null;
        if (!pendingWindow) return;
        loadTranscriptCollocationWindowNow(
          pendingWindow.visibleStartIndex,
          pendingWindow.visibleEndIndex,
        );
      }, collocationLoaderOptions.windowLoadDebounceMs);
    },
    [
      collocationLoaderOptions.windowLoadDebounceMs,
      loadTranscriptCollocationWindowNow,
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
    loadTranscriptCollocationWindowNow(
      pendingWindow.visibleStartIndex,
      pendingWindow.visibleEndIndex,
    );
  }, [loadTranscriptCollocationWindowNow]);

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

  useEffect(() => {
    if (showFocusListeningPanel || !adjustedSegments.length) return;
    loadTranscriptCollocationWindowNow(
      0,
      Math.min(23, adjustedSegments.length - 1),
    );
  }, [
    adjustedSegments.length,
    loadTranscriptCollocationWindowNow,
    showFocusListeningPanel,
  ]);

  useEffect(() => {
    if (showFocusListeningPanel || activeTranscriptSegmentIndex === null)
      return;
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
  }, [
    activeTranscriptSegmentIndex,
    adjustedSegments,
    loadCollocations,
    showFocusListeningPanel,
  ]);

  const activeWordbookMatcher = useMemo(
    () =>
      new WordbookMatcher({
        words: [...activeWordbookSet],
        phrases: [...activeWordbookPhraseSet],
      }),
    [activeWordbookPhraseSet, activeWordbookSet],
  );
  const getVisibleWordbookHighlights = useCallback(
    (text: string) => {
      const matches = activeWordbookMatcher.match(text).words;
      sessionKnownWords.forEach((word) => matches.delete(word));
      return matches;
    },
    [activeWordbookMatcher, sessionKnownWords],
  );

  const trackLookupItem = useCallback(
    (lookupText: string, segment: SegmentItem) => {
      if (!normalizedSourceType || !contentId) return;
      const normalized = lookupText.toLowerCase().trim();
      if (!normalized) return;

      const kind: LookupItem["kind"] = normalized.includes(" ")
        ? "phrase"
        : "word";
      const key = `${kind}:${normalized}`;
      const sourceId = `${normalizedSourceType}:${contentId}:${Math.max(0, segment.segmentIndex)}`;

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
    [contentId, normalizedSourceType],
  );

  const handleContextualWordClick = useCallback(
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
          sourceId: `${normalizedSourceType}:${contentId}:${segmentIndex}`,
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
    [
      activeSegment,
      adjustedSegments,
      contentId,
      currentAudioSeconds,
      mediaActivityResource,
      normalizedSourceType,
      openLookup,
      selectedSegment,
      setExtraContext,
      title,
    ],
  );

  const renderInteractiveSegmentText = useCallback(
    (
      segment: SegmentItem,
      selected: boolean,
      _rowIndex: number,
      state: { playbackActive: boolean; collocationPreviewActive: boolean },
    ) => {
      const showCollocationPreview = state.collocationPreviewActive;
      if (!showCollocationPreview) {
        return (
          <Text className="text-text-secondary text-base leading-6">
            {renderHighlightedText(
              segment.text,
              getVisibleWordbookHighlights(segment.text),
            )}
          </Text>
        );
      }

      return (
        <InteractiveSegmentText
          segment={segment}
          selected={selected}
          playbackActive={state.playbackActive}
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
      getVisibleWordbookHighlights,
      mergedStudyHighlights,
      sessionKnownWords,
      trackLookupItem,
    ],
  );

  const buildReviewPayload = useCallback(
    (item: { text: string; segmentIndex: number }) => ({
      source_id: `${normalizedSourceType}:${contentId}:${Math.max(0, item.segmentIndex)}`,
      sentence_index: Math.max(0, item.segmentIndex),
      sentence_text: item.text.trim(),
      difficulty_type: "vocabulary",
      enrollment_reason: "explicit_sentence" as const,
    }),
    [contentId, normalizedSourceType],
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
        message: "Added selection to review queue.",
        tone: "success",
      });
    },
    onError: (mutationError) => {
      void showNativeAlert({
        title: "Review update failed",
        message:
          mutationError instanceof Error
            ? mutationError.message
            : "Failed to add to review queue.",
      });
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

      for (const item of bucket.values()) {
        await reviewApi.create(buildReviewPayload(item));
      }

      return bucket.size;
    },
    onSuccess: (count) => {
      setStudyBasket([]);
      setBookmarkedSentences([]);
      trackEvent({
        event_name: "unified_player_batch_add_review",
        module: "player",
        action: "batch_add_review",
        source_type: normalizedSourceType || undefined,
        content_id: contentId,
        count,
      });
      showNativeNotice({
        message: `Added ${count} collected item(s) to review.`,
        tone: "success",
      });
    },
    onError: (mutationError) => {
      if (
        mutationError instanceof Error &&
        mutationError.message === "No collected items"
      ) {
        showNativeNotice({
          message: "Collect a sentence or bookmark first.",
          tone: "warning",
        });
        return;
      }
      void showNativeAlert({
        title: "Review update failed",
        message:
          mutationError instanceof Error
            ? mutationError.message
            : "Failed to add collected items to review.",
      });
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

  const markUnclear = () => {
    const targetSegment = focusActionSegment;
    if (!targetSegment) {
      showNativeNotice({
        message: "Select a sentence first.",
        tone: "warning",
      });
      return;
    }

    const duplicate = unclearMarks.some(
      (mark) =>
        mark.text === targetSegment.text &&
        Math.abs(mark.markTime - targetSegment.startTime) < 0.1,
    );
    if (duplicate) return;

    const markId = `${targetSegment.id}-${Date.now()}`;
    setUnclearMarks((prev) =>
      [
        ...prev,
        {
          id: markId,
          text: targetSegment.text,
          markTime: targetSegment.startTime,
          sentenceIndex: targetSegment.segmentIndex,
          sourceId: `${normalizedSourceType}:${contentId}:${targetSegment.segmentIndex}`,
          startTime: targetSegment.startTime,
          endTime: targetSegment.endTime,
          markCount: 1,
          jumpCount: 0,
          lastMarkedAt: new Date().toISOString(),
          autoReplayCountUsed: Math.max(0, unclearMarkAutoReplayCount),
        },
      ].sort((a, b) => a.markTime - b.markTime),
    );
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
            title: "Audio unavailable",
            message: "Reload Intensive Listening and try again.",
            tone: "warning",
          });
        }
        return;
      }

      const totalLoops = Math.max(1, unclearMarkAutoReplayCount + 1);
      setSelectedSegmentId(segment.id);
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
          total_loops: totalLoops,
        },
      });
    },
    [
      contentId,
      normalizedSourceType,
      hasAudioPlayer,
      mediaActivityResource,
      openAudiobookPlayer,
      podcastAnalyticsSessionId,
      resumeAudio,
      seekAudio,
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
    seekAudio,
  ]);

  const seekWithActivity = useCallback(
    async (
      targetSeconds: number,
      trigger: "seek" | "skip" | "keyboard" | "touch" | "programmatic",
      triggerDetail?: string,
    ) => {
      const fromSec = Math.max(0, currentAudioSeconds);
      const boundedTarget = Math.max(
        0,
        totalAudioSeconds > 0
          ? Math.min(targetSeconds, totalAudioSeconds)
          : targetSeconds,
      );
      const applied = await seekAudio(boundedTarget);
      if (applied && mediaActivityResource && boundedTarget < fromSec - 0.05) {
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
    [currentAudioSeconds, mediaActivityResource, seekAudio, totalAudioSeconds],
  );

  const removeUnclearMark = (markId: string) => {
    setUnclearMarks((prev) => prev.filter((mark) => mark.id !== markId));
    trackEvent({
      event_name: "unified_player_remove_unclear",
      module: "player",
      action: "remove_unclear",
      source_type: normalizedSourceType || undefined,
      content_id: contentId,
      attributes: { mark_id: markId },
    });
  };

  const addSelectionToBasket = () => {
    const targetSegment = actionSegment;
    if (!targetSegment) {
      showNativeNotice({
        message: "Select a sentence first.",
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
        message: "Select a sentence first.",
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
          showNativeNotice({
            message: existing ? "Clip marker removed." : "Clip marked.",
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
          console.warn("Could not update Podcast Clip:", clipError);
          showNativeNotice({
            message: "Could not mark Clip.",
            tone: "warning",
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
      try {
        const mastery = await lexicalMasteryApi.set({
          text: word,
          mastered: true,
        });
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
        void refreshActiveWordbookSnapshot().catch(() => undefined);
        closeInspector();
      } catch {
        void showNativeAlert({
          title: "Word update failed",
          message: "Failed to mark word as known.",
        });
      }
    },
    [closeInspector, recordLookupInteraction],
  );

  const onAddWordToReview = useCallback(
    async (word: string) => {
      try {
        const mastery = await lexicalMasteryApi.set({
          text: word,
          mastered: false,
        });
        recordLookupInteraction({ type: "vocabulary_review_enrolled" });
        setSessionKnownWords((prev) => {
          const next = new Set(prev);
          next.delete(mastery.canonical_text);
          return next;
        });
        void refreshActiveWordbookSnapshot().catch(() => undefined);
        closeInspector();
      } catch {
        void showNativeAlert({
          title: "Review update failed",
          message: "Failed to add word to review.",
        });
      }
    },
    [closeInspector, recordLookupInteraction],
  );

  const selectedSegmentBookmarked = actionSegment
    ? bookmarkedSentences.some((item) => item.id === actionSegment.id)
    : false;
  const bookmarkedSegmentIds = useMemo(
    () => new Set(bookmarkedSentences.map((item) => item.id)),
    [bookmarkedSentences],
  );
  const shouldHideTranscriptUntilSelected =
    shouldHideMobileUnifiedPlayerTranscript({
      focusListeningActive,
      focusListeningTranscriptRevealOnDemand,
      hasSelectedSegment: Boolean(selectedSegmentId),
      revealSelectionActive: focusListeningActive,
    });
  const mobileLayout = normalizedSourceType
    ? getMobileUnifiedPlayerLayout({
        sourceType: normalizedSourceType,
        focusListeningActive,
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
  const modeSwitchPresentation = getMobileUnifiedModeSwitchPresentation();
  const fallbackTitle =
    normalizedSourceType === "podcast" ? "Intensive Listening" : "Audiobook";
  const hasPlaybackUrl = Boolean(playbackUrl);
  const canShowAudioControls = hasPlaybackUrl;
  const audioFallbackMessage = getMobileUnifiedAudioFallbackMessage({
    audioLoadFailed,
    contentLoading: loading,
    hasPlaybackUrl,
  });
  const audioControlsState = getMobileUnifiedAudioControlsState({
    hasAudioPlayer: hasAudioPlayer(),
    isAudioBuffering,
    isAudioReady,
    replayTransitionActive,
  });
  const transcriptListPerformanceProps =
    getMobileUnifiedTranscriptListPerformanceProps();
  const handleTranscriptSegmentPress = useCallback(
    (segment: SegmentItem) => {
      clearPendingTranscriptAutoScroll();
      clearPendingTranscriptCollocationWindow();
      transcriptBrowsingActiveRef.current = false;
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
      clearPendingTranscriptAutoScroll,
      clearPendingTranscriptCollocationWindow,
      seekWithActivity,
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
    ({ item: segment }: { item: SegmentItem }) => (
      <UnifiedPlayerSegmentRow
        segment={segment}
        selected={segment.id === visualActiveSegmentId}
        playbackActive={segment.id === activeSegment?.id}
        collocationPreviewActive={isMobileUnifiedTranscriptCollocationPreviewRow(
          {
            rowIndex: segment.segmentIndex,
            activeIndex: activeTranscriptSegmentIndex,
            previewRadius: TRANSCRIPT_COLLOCATION_PREVIEW_RADIUS,
          },
        )}
        isBookmarked={bookmarkedSegmentIds.has(segment.id)}
        isClipped={manualClipEvidenceBySegment.has(segment.segmentIndex)}
        wordbookHighlights={EMPTY_WORD_HIGHLIGHTS}
        focusListeningTranscriptRevealOnDemand={
          shouldHideTranscriptUntilSelected
        }
        onPress={handleTranscriptSegmentPress}
        onToggleBookmark={toggleSegmentBookmark}
        onToggleClip={podcastClipAvailable ? togglePodcastClip : undefined}
        renderText={renderInteractiveSegmentText}
      />
    ),
    [
      activeSegment?.id,
      activeTranscriptSegmentIndex,
      bookmarkedSegmentIds,
      handleTranscriptSegmentPress,
      manualClipEvidenceBySegment,
      normalizedSourceType,
      podcastClipAvailable,
      renderInteractiveSegmentText,
      shouldHideTranscriptUntilSelected,
      toggleSegmentBookmark,
      togglePodcastClip,
      visualActiveSegmentId,
    ],
  );

  if (!normalizedSourceType || !contentId) {
    return (
      <SafeAreaView
        className="flex-1 bg-surface-canvas items-center justify-center px-6"
        style={surfaceStyles.page}
      >
        <Text className="text-action-destructive-bg font-bold mb-3">
          Unsupported source
        </Text>
        <TouchableOpacity
          onPress={() => router.dismissTo(mobileRoutes.tabHome() as never)}
          className="px-4 py-2 rounded-lg bg-surface-card border border-border-default"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-text-primary">Back to Nav</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  if (loading) {
    return (
      <View
        className="flex-1 items-center justify-center bg-surface-canvas"
        style={surfaceStyles.page}
      >
        <ActivityIndicator size="large" color={colorTokens.text.primary} />
      </View>
    );
  }

  if (error) {
    return (
      <SafeAreaView
        className="flex-1 bg-surface-canvas items-center justify-center px-6"
        style={surfaceStyles.page}
      >
        <CircleAlert size={28} color={colorTokens.status.error} />
        <Text className="text-action-destructive-bg font-bold mt-3 mb-2">
          Failed to load player
        </Text>
        <Text className="text-text-muted text-center">
          {error instanceof Error ? error.message : "Please retry."}
        </Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      style={surfaceStyles.page}
    >
      <View
        className="flex-row items-center px-4 py-3 border-b border-border-default bg-surface-canvas"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity
          onPress={() => router.back()}
          className="w-10 h-10 rounded-full bg-surface-card border border-border-default items-center justify-center -ml-1"
          style={nativeWindFallbacks.borderDefault}
        >
          <ChevronLeft size={24} color={colorTokens.text.secondary} />
        </TouchableOpacity>
        <View className="ml-3 flex-1">
          <Text className="text-text-muted text-[10px] uppercase">
            {normalizedSourceType === "podcast" ? "Podcast" : "Audiobook"}
          </Text>
          <Text
            className="text-text-primary font-bold text-base"
            numberOfLines={1}
          >
            {title || fallbackTitle}
          </Text>
        </View>
        {podcastClipAvailable ? (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Open Clip Plan"
            onPress={openPodcastClipPlan}
            className="relative h-10 w-10 rounded-full items-center justify-center"
          >
            <Scissors size={18} color={colorTokens.text.secondary} />
            {manualClipEvidenceBySegment.size > 0 ? (
              <View
                pointerEvents="none"
                className="absolute right-0 top-0 min-w-4 h-4 rounded-full bg-action-primary-bg items-center justify-center px-1"
              >
                <Text className="text-[9px] font-bold text-text-inverse">
                  {manualClipEvidenceBySegment.size}
                </Text>
              </View>
            ) : null}
          </TouchableOpacity>
        ) : null}
      </View>

      {showFocusListeningPanel ? (
        <View
          className="px-3 py-2 border-b border-border-default bg-surface-canvas"
          style={nativeWindFallbacks.borderBottomDefault}
        >
          <View className="py-1">
            <View className="flex-row items-center gap-1.5">
              <View
                className={`flex-1 min-w-0 flex-row rounded-md border border-border-default overflow-hidden p-0.5 ${
                  modeSwitchPresentation.containerSurface === "canvas"
                    ? "bg-surface-canvas"
                    : "bg-surface-raised"
                }`}
                style={nativeWindFallbacks.borderDefault}
              >
                <TouchableOpacity
                  onPress={() => {
                    setSelectedSegmentId(null);
                    setShowSessionTools(false);
                    setFocusListeningActive(true);
                  }}
                  className="h-8 min-w-0 flex-1 px-2 items-center justify-center rounded"
                  style={nativeWindFallbacks.primarySoft}
                >
                  <Text className="text-action-primary-bg text-[10px] uppercase font-bold">
                    Focus
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => {
                    setSelectedSegmentId(null);
                    setShowSessionTools(false);
                    setFocusListeningActive(false);
                  }}
                  className="h-8 min-w-0 flex-1 px-2 items-center justify-center rounded"
                >
                  <Text className="text-text-secondary text-[10px] uppercase font-bold">
                    Intensive
                  </Text>
                </TouchableOpacity>
              </View>

              <TouchableOpacity
                onPress={() => setShowSessionTools((value) => !value)}
                accessibilityRole="button"
                accessibilityLabel="Session controls"
                accessibilityState={{ expanded: showSessionTools }}
                className="h-8 w-8 rounded-md border bg-surface-raised border-border-default items-center justify-center"
                style={
                  showSessionTools
                    ? nativeWindFallbacks.primarySoft
                    : nativeWindFallbacks.borderDefault
                }
              >
                <SlidersHorizontal
                  size={14}
                  color={
                    showSessionTools
                      ? colorTokens.action.primaryBg
                      : colorTokens.text.secondary
                  }
                />
              </TouchableOpacity>
            </View>

            {showSessionTools ? (
              <View
                className="mt-2 border-t border-border-default pt-2"
                style={nativeWindFallbacks.borderTopDefault}
              >
                <View className="flex-row items-center justify-between">
                  <Text className="text-text-muted text-[10px] uppercase font-bold">
                    Offset
                  </Text>
                  <View className="flex-row items-center">
                    <TouchableOpacity
                      className="h-8 w-8 rounded-md bg-surface-raised border border-border-default items-center justify-center"
                      style={nativeWindFallbacks.borderDefault}
                      onPress={() =>
                        setSubtitleOffsetSeconds(
                          clamp(subtitleOffsetSeconds - 0.1, -5, 5),
                        )
                      }
                    >
                      <Text className="text-text-secondary text-sm font-bold">
                        -
                      </Text>
                    </TouchableOpacity>
                    <View
                      className="mx-1 h-8 min-w-[52px] rounded-md bg-surface-raised border border-border-default items-center justify-center px-2"
                      style={nativeWindFallbacks.borderDefault}
                    >
                      <Text className="text-text-secondary text-[10px] font-bold uppercase">
                        {subtitleOffsetSeconds >= 0 ? "+" : ""}
                        {subtitleOffsetSeconds.toFixed(1)}s
                      </Text>
                    </View>
                    <TouchableOpacity
                      className="h-8 w-8 rounded-md bg-surface-raised border border-border-default items-center justify-center"
                      style={nativeWindFallbacks.borderDefault}
                      onPress={() =>
                        setSubtitleOffsetSeconds(
                          clamp(subtitleOffsetSeconds + 0.1, -5, 5),
                        )
                      }
                    >
                      <Text className="text-text-secondary text-sm font-bold">
                        +
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            ) : null}
          </View>
        </View>
      ) : (
        <View
          className="px-3 py-2 border-b border-border-default bg-surface-canvas"
          style={nativeWindFallbacks.borderBottomDefault}
        >
          <View className="py-1">
            <View
              className={`flex-row items-center gap-1.5 ${
                mobileLayout.headerControlRows.includes("modeSwitch")
                  ? ""
                  : "justify-end"
              }`}
            >
              {mobileLayout.headerControlRows.includes("modeSwitch") ? (
                <View
                  className={`flex-1 min-w-0 flex-row rounded-md border border-border-default overflow-hidden p-0.5 ${
                    modeSwitchPresentation.containerSurface === "canvas"
                      ? "bg-surface-canvas"
                      : "bg-surface-raised"
                  }`}
                  style={nativeWindFallbacks.borderDefault}
                >
                  <TouchableOpacity
                    onPress={() => {
                      setSelectedSegmentId(null);
                      setShowSessionTools(false);
                      setFocusListeningActive(true);
                    }}
                    className="h-8 min-w-0 flex-1 px-2 items-center justify-center rounded"
                    style={
                      focusListeningActive
                        ? nativeWindFallbacks.primarySoft
                        : null
                    }
                  >
                    <Text
                      className={`text-[10px] uppercase font-bold ${
                        focusListeningActive
                          ? "text-action-primary-bg"
                          : "text-text-secondary"
                      }`}
                    >
                      Focus
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => {
                      setSelectedSegmentId(null);
                      setShowSessionTools(false);
                      setFocusListeningActive(false);
                    }}
                    className="h-8 min-w-0 flex-1 px-2 items-center justify-center rounded"
                    style={
                      !focusListeningActive
                        ? nativeWindFallbacks.primarySoft
                        : null
                    }
                  >
                    <Text
                      className={`text-[10px] uppercase font-bold ${
                        !focusListeningActive
                          ? "text-action-primary-bg"
                          : "text-text-secondary"
                      }`}
                    >
                      Intensive
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : null}

              {mobileLayout.headerControlRows.includes("sessionControls") ? (
                <TouchableOpacity
                  onPress={() => setShowSessionTools((value) => !value)}
                  accessibilityRole="button"
                  accessibilityLabel="Session controls"
                  accessibilityState={{ expanded: showSessionTools }}
                  className="h-8 w-8 rounded-md border bg-surface-raised border-border-default items-center justify-center"
                  style={
                    showSessionTools
                      ? nativeWindFallbacks.primarySoft
                      : nativeWindFallbacks.borderDefault
                  }
                >
                  <SlidersHorizontal
                    size={14}
                    color={
                      showSessionTools
                        ? colorTokens.action.primaryBg
                        : colorTokens.text.secondary
                    }
                  />
                </TouchableOpacity>
              ) : null}
            </View>

            {showSessionTools ? (
              <View
                className="mt-2 border-t border-border-default pt-2"
                style={nativeWindFallbacks.borderTopDefault}
              >
                <View className="flex-row items-end justify-between gap-3">
                  <View>
                    <Text className="mb-1 text-text-muted text-[10px] uppercase font-bold">
                      Offset
                    </Text>
                    <View className="flex-row items-center">
                      <TouchableOpacity
                        className="h-8 w-8 rounded-md bg-surface-raised border border-border-default items-center justify-center"
                        style={nativeWindFallbacks.borderDefault}
                        onPress={() =>
                          setSubtitleOffsetSeconds(
                            clamp(subtitleOffsetSeconds - 0.1, -5, 5),
                          )
                        }
                      >
                        <Text className="text-text-secondary text-sm font-bold">
                          -
                        </Text>
                      </TouchableOpacity>
                      <View
                        className="mx-1 h-8 min-w-[52px] rounded-md bg-surface-raised border border-border-default items-center justify-center px-2"
                        style={nativeWindFallbacks.borderDefault}
                      >
                        <Text className="text-text-secondary text-[10px] font-bold uppercase">
                          {subtitleOffsetSeconds >= 0 ? "+" : ""}
                          {subtitleOffsetSeconds.toFixed(1)}s
                        </Text>
                      </View>
                      <TouchableOpacity
                        className="h-8 w-8 rounded-md bg-surface-raised border border-border-default items-center justify-center"
                        style={nativeWindFallbacks.borderDefault}
                        onPress={() =>
                          setSubtitleOffsetSeconds(
                            clamp(subtitleOffsetSeconds + 0.1, -5, 5),
                          )
                        }
                      >
                        <Text className="text-text-secondary text-sm font-bold">
                          +
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                </View>
              </View>
            ) : null}

            {activeReplayInfo ? (
              <Text className="mt-2 text-action-info-bg text-[10px] uppercase font-bold">
                Replay x{Math.max(1, activeReplayInfo.remainingLoops)}
              </Text>
            ) : null}
          </View>
        </View>
      )}

      {showFocusListeningPanel ? (
        <FocusListeningPanel
          artworkUrl={artworkUrl}
          currentTimeLabel={formatSeconds(currentAudioSeconds)}
          activeSentenceLabel={
            focusActionSegment ? `#${focusActionSegment.segmentIndex}` : "--"
          }
          unclearCount={unclearMarks.length}
          replayLeadSeconds={DEFAULT_UNCLEAR_REWIND_SECONDS}
          replayCount={unclearMarkAutoReplayCount}
          canUseActions={Boolean(focusActionSegment)}
          canClip={Boolean(focusActionSegment && podcastClipAvailable)}
          sentenceSaved={Boolean(
            focusActionSegment &&
            bookmarkedSegmentIds.has(focusActionSegment.id),
          )}
          clipSaved={Boolean(
            focusActionSegment &&
            manualClipEvidenceBySegment.has(focusActionSegment.segmentIndex),
          )}
          onMarkUnclear={markUnclear}
          onSaveSentence={saveFocusActionSegment}
          onClip={togglePodcastClip}
        />
      ) : (
        <>
          <View className="px-4 pt-4 pb-2 flex-row items-end justify-between">
            <View className="flex-1 pr-3">
              <Text className="text-text-primary text-lg font-bold">
                Transcript
              </Text>
              <Text className="text-text-muted text-xs">
                {adjustedSegments.length} segment
                {adjustedSegments.length === 1 ? "" : "s"} · tap a line to seek
              </Text>
            </View>
            <Text className="text-text-muted text-[10px] uppercase font-bold">
              {bookmarkedSentences.length} saved · {unclearMarks.length} unclear
            </Text>
          </View>

          <FlatList
            ref={transcriptListRef}
            data={adjustedSegments}
            keyExtractor={(segment) => segment.id}
            className="flex-1"
            contentContainerStyle={{
              paddingHorizontal: 16,
              paddingTop: 8,
              paddingBottom: 24,
            }}
            onScrollToIndexFailed={({ index, highestMeasuredFrameIndex }) => {
              if (Date.now() < transcriptUserScrollSuppressUntilRef.current) {
                pendingTranscriptAutoScrollRef.current = null;
                return;
              }
              const fallbackIndex = getMobileUnifiedTranscriptFallbackIndex({
                highestMeasuredFrameIndex,
                targetIndex: index,
              });
              if (fallbackIndex === null) {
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
                lastTranscriptAutoScrolledSegmentIdRef.current =
                  pending.segmentId;
              }, 250);
            }}
            ListEmptyComponent={
              <View
                className="rounded-2xl border border-border-default bg-surface-card px-5 py-8 items-center"
                style={nativeWindFallbacks.borderDefault}
              >
                <Text className="text-text-primary font-semibold">
                  No transcript segments available
                </Text>
                <Text className="text-text-muted text-sm text-center mt-2">
                  Audio can still play from the controls below.
                </Text>
              </View>
            }
            renderItem={renderTranscriptSegment}
            onScrollBeginDrag={beginTranscriptBrowse}
            onScrollEndDrag={endTranscriptBrowse}
            onMomentumScrollBegin={beginTranscriptBrowse}
            onMomentumScrollEnd={endTranscriptBrowse}
            onViewableItemsChanged={handleTranscriptViewableItemsChanged}
            viewabilityConfig={transcriptViewabilityConfigRef.current}
            {...transcriptListPerformanceProps}
          />
        </>
      )}

      <View
        className="border-t border-border-default bg-surface-card px-4 pt-2 pb-3"
        style={nativeWindFallbacks.borderTopDefault}
      >
        {mobileLayout.footerStatusKind !== "playbackOnly" ? (
          <View className="mb-2">
            <Text className="text-text-muted text-[10px] uppercase font-bold">
              {showFocusListeningPanel ? "Focus Status" : "Now Playing"}
            </Text>
            <Text
              className="text-text-primary text-sm font-semibold"
              numberOfLines={1}
            >
              {showFocusListeningPanel
                ? "Transcript hidden. Listen first, mark unclear moments."
                : actionSegment?.text ||
                  activeSegment?.text ||
                  "Select a transcript line to focus."}
            </Text>
          </View>
        ) : null}

        <View className="h-1.5 bg-surface-raised rounded-full overflow-hidden">
          <View
            className="h-full bg-action-primary-bg"
            style={{ width: `${playbackProgressPercent}%` }}
          />
        </View>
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
                    isAudioReady
                      ? colorTokens.text.secondary
                      : colorTokens.text.muted
                  }
                />
              </TouchableOpacity>
              <TouchableOpacity
                className="w-14 h-14 rounded-full bg-action-primary-bg items-center justify-center"
                onPress={() => void toggleAudioPlay()}
                disabled={audioControlsState.playDisabled}
              >
                {audioControlsState.showPlayBusyIndicator ? (
                  <ActivityIndicator
                    size="small"
                    color={colorTokens.overlay.white}
                  />
                ) : isAudioPlaying ? (
                  <Pause size={22} color={colorTokens.overlay.white} />
                ) : (
                  <Play size={22} color={colorTokens.overlay.white} />
                )}
              </TouchableOpacity>
              <TouchableOpacity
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
                    isAudioReady
                      ? colorTokens.text.secondary
                      : colorTokens.text.muted
                  }
                />
              </TouchableOpacity>
            </View>

            {mobileLayout.footerControlRows.includes("loopControls") ? (
              <View className="mt-2 flex-row flex-wrap justify-center items-center gap-1.5">
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Loop current subtitle segment"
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
                        ? colorTokens.action.primaryBg
                        : colorTokens.text.secondary
                    }
                  />
                  <Text
                    className={`text-[10px] font-bold ${
                      loopMode === "segment"
                        ? "text-action-primary-bg"
                        : "text-text-secondary"
                    }`}
                  >
                    Line
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Set A point"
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
                        ? colorTokens.action.primaryBg
                        : colorTokens.text.secondary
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
                  accessibilityLabel="Set B point"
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
                        ? colorTokens.action.primaryBg
                        : colorTokens.text.secondary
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
                  accessibilityLabel="Toggle A-B loop"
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
                        ? colorTokens.action.primaryBg
                        : colorTokens.text.secondary
                    }
                  />
                  <Text
                    className={`text-[10px] font-bold ${
                      loopMode === "ab"
                        ? "text-action-primary-bg"
                        : "text-text-secondary"
                    }`}
                  >
                    A-B
                  </Text>
                </TouchableOpacity>

                <View
                  className="h-7 rounded-full border border-border-default bg-surface-canvas px-2 flex-row items-center"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <Text className="text-text-muted text-[10px] font-bold">
                    Loop: {loopModeLabel}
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
                      accessibilityLabel="Clear A-B points"
                      className="ml-1 h-5 w-5 rounded-full items-center justify-center"
                      onPress={clearABLoop}
                    >
                      <X size={12} color={colorTokens.text.muted} />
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
          <Text className="text-text-muted text-xs text-center pt-2">
            {audioFallbackMessage}
          </Text>
        ) : null}
      </View>

      {!showStudyBasketDrawer && !showFocusListeningPanel ? (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Open basket drawer"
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
            <ListChecks size={16} color={colorTokens.text.secondary} />
            <ArrowLeft size={16} color={colorTokens.text.secondary} />
          </View>
        </TouchableOpacity>
      ) : null}

      <NativeBottomSheet
        visible={showStudyBasketDrawer}
        onDismiss={() => setShowStudyBasketDrawer(false)}
        snapPoints={["65%", "100%"]}
        backdropTestID="study-basket-backdrop"
        testID="study-basket-sheet"
      >
        <View
          className="flex-1 bg-surface-canvas overflow-hidden"
          style={{ backgroundColor: colorTokens.surface.canvas }}
        >
          <View
            className="flex-row items-center justify-between px-3 py-3 border-b border-border-default"
            style={nativeWindFallbacks.borderBottomDefault}
          >
            <View className="flex-1 pr-3">
              <Text className="text-text-primary font-bold">Study Basket</Text>
              <Text className="text-text-muted text-xs" numberOfLines={1}>
                Lookups, saved lines, and unclear marks
              </Text>
            </View>
            <View className="flex-row items-center gap-1">
              {podcastClipAvailable ? (
                <TouchableOpacity
                  accessibilityLabel="Open Clip Plan"
                  accessibilityRole="button"
                  onPress={openPodcastClipPlan}
                  className="relative h-9 w-9 rounded-full items-center justify-center"
                >
                  <Scissors size={16} color={colorTokens.text.secondary} />
                  {manualClipEvidenceBySegment.size > 0 ? (
                    <View
                      pointerEvents="none"
                      className="absolute right-0 top-0 min-w-4 h-4 rounded-full bg-action-primary-bg items-center justify-center px-1"
                    >
                      <Text className="text-[9px] font-bold text-text-inverse">
                        {manualClipEvidenceBySegment.size}
                      </Text>
                    </View>
                  ) : null}
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity
                accessibilityLabel="Close study basket"
                accessibilityRole="button"
                onPress={() => setShowStudyBasketDrawer(false)}
                className="h-9 w-9 rounded-full bg-surface-card border border-border-default items-center justify-center"
                style={nativeWindFallbacks.borderDefault}
              >
                <ArrowLeft size={16} color={colorTokens.text.secondary} />
              </TouchableOpacity>
            </View>
          </View>

          <ScrollView
            contentContainerStyle={{
              paddingHorizontal: 12,
              paddingTop: 12,
              paddingBottom: 20,
            }}
          >
            <StudyBasketDrawerContent
              lookupItems={lookupItems}
              bookmarkedSentences={bookmarkedSentences}
              unclearMarks={unclearMarks}
              onFocusLookup={(item) => {
                const target = adjustedSegments.find(
                  (segment) => segment.segmentIndex === item.sentenceIndex,
                );
                if (!target) return;
                setSelectedSegmentId(target.id);
                void seekWithActivity(
                  target.startTime,
                  "touch",
                  "study_basket_lookup",
                );
              }}
              onRemoveLookup={(key) =>
                setLookupItems((prev) =>
                  prev.filter((item) => item.key !== key),
                )
              }
              onFocusBookmark={(item) => {
                setSelectedSegmentId(item.id);
                void seekWithActivity(
                  item.startTime,
                  "touch",
                  "study_basket_bookmark",
                );
              }}
              onRemoveBookmark={(id) =>
                setBookmarkedSentences((prev) =>
                  prev.filter((entry) => entry.id !== id),
                )
              }
              onPlayUnclearMark={(mark) => {
                const target = findSegmentForMark(mark);
                if (!target) {
                  showNativeNotice({
                    message: "Select a transcript segment to replay.",
                    tone: "warning",
                  });
                  return;
                }
                void startSegmentReplay(
                  target,
                  target.id,
                  "button",
                  "unclear_mark_replay",
                );
              }}
              onRemoveUnclearMark={removeUnclearMark}
            />
            {podcastClipPlanVisible ? (
              <PodcastClipPlanCard
                episodeId={podcastEpisodeId}
                audioDurationSeconds={totalAudioSeconds}
                onConfirmed={async (result) => {
                  if (!downloadedPodcastAudioPath || !podcastAccountScopeKey) {
                    throw new Error("Downloaded Podcast audio is unavailable.");
                  }
                  const sync = await materializePodcastClipUploads({
                    result,
                    scopeKey: podcastAccountScopeKey,
                    sourceUri: downloadedPodcastAudioPath,
                  });
                  showNativeNotice({
                    message:
                      sync.pending > 0
                        ? `${sync.created} Clips created · ${sync.pending} pending sync`
                        : `${sync.uploaded} Clips ready to review`,
                    tone: "success",
                  });
                }}
                onSaved={(confirmed) =>
                  setClipPlanReadyContentKey(
                    confirmed.status === "confirmed"
                      ? `podcast:${contentId}`
                      : null,
                  )
                }
              />
            ) : null}
          </ScrollView>
        </View>
      </NativeBottomSheet>

      <DictionaryModal
        visible={!!selectedWord}
        onClose={closeInspector}
        inspectorData={inspectorData}
        contextExplanation={contextExplanation}
        explanationStore={explanationStore}
        isInspecting={isInspecting}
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
        onPlayAudio={() => {}}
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
        conversation={contextualLookupSession ? conversation : undefined}
      />
    </SafeAreaView>
  );
}
