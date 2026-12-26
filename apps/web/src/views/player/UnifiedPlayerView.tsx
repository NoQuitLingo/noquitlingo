/**
 * Unified Audio Player View
 *
 * Renders time-aligned audio content for both Podcast (with transcription)
 * and Audiobook sources using the shared AudioContentRenderer.
 */

import {
  startTransition,
  type ReactNode,
  useState,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
  useRef,
} from "react";
import {
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { Loader2, AlertCircle } from "lucide-react";
import {
  lexicalFields,
  canonicalizeText,
  type LearningLanguage,
} from "@noquitlingo/language-core";
import { authService, podcastReviewApi } from "@noquitlingo/api";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { setLexicalMastery } from "../../api/client";
import {
  getAudiobookScopedContentId,
  normalizeAudiobookContentOrigin,
  type AudiobookContentOrigin,
} from "../../api/audiobook";
import { resolveBackendResourceUrl } from "../../utils/mediaUrl";
import { navigateToAudiobookLibrary } from "../../utils/navigation";
import { resolveLargeCoverImageUrl } from "../../utils/coverResource";
import { usePodcastArtworkPreview } from "../../lib/podcastArtworkPreview";
import { BackIconButton } from "../../components/ui/BackIconButton";
import { RetryIconButton } from "../../components/ui/RetryIconButton";
import { useGlobalState } from "../../context/GlobalContext";
import { usePodcast } from "../../context/PodcastContext";
import { useAudiobookPlayback } from "../../context/AudiobookPlaybackContext";
import {
  buildActiveSegmentLookup,
  ReadingTextContext,
  studyBasketLexicalIdentity,
  subtitleLanguage,
  subtitleLookupSource,
  buildAudiobookStudySourceId,
  findActiveSegmentIndex,
  getPodcastClipPlanScopeKey,
  useAudioPlayer,
  useCollocationLoader,
  usePodcastClipPlan,
  usePodcastClipPractice,
  usePodcastTranscriptAlignment,
} from "@noquitlingo/shared";
import type { AudioLoopReplayEvent, LookupOrigin } from "@noquitlingo/shared";
import {
  mediaActivity,
  type LookupSelectionActivityState,
} from "@noquitlingo/shared/current-activity";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { useAiFeaturePermission } from "../../hooks/useAiPermissions";
import { filterCollocationsByLevel } from "../../components/content/shared/collocationDifficulty";
import {
  COLLOCATION_SEGMENT_VISIBILITY_RADIUS,
  getCollocationVisibilitySegmentRanges,
  snapSegmentRangeToVisibilityBuckets,
  type SegmentRange,
} from "../../components/content/shared/collocationWindow";
import type { Collocation, ContentBlock } from "../../components/content/types";

// Import the component directly (not the class)
import {
  AudioPlayerUI,
  type AudioTranscriptControls,
  type AudioTranscriptRevealTrigger,
} from "../../components/content/renderers/AudioContentRenderer";
import {
  PodcastIntensiveHeader,
  PodcastIntensiveHeaderFrame,
  type PodcastTranscriptVisibility,
} from "../../components/podcast/PodcastIntensiveControls";
import WordInspector from "../../components/reading/WordInspector";
import { useToast } from "../../components/ui/Toast";
import { useStudyBasket } from "./useStudyBasket";
import { studyBasketPresentationKey } from "./studyBasketPresentation";
import { useRecentPodcastAudio } from "./useRecentPodcastAudio";
import {
  formatSubtitleOffset,
  SUBTITLE_OFFSET_STEP_SECONDS,
  useSubtitleOffset,
} from "./useSubtitleOffset";
import { sortUnclearMarks } from "./unclearMarks";
import {
  clampReplayCount,
  createReplayTask,
  isOutsideReplayWindow,
  tickReplayTask,
  type ReplayTask,
} from "./focusReplayController";
import {
  DEFAULT_FOCUS_CUE_DURATION_MS,
  DEFAULT_FOCUS_REPLAY_PAUSE_AFTER_SEEK_MS,
  getFocusReplayLeadInMs,
} from "./focusReplayLeadIn";
import {
  DEFAULT_UNCLEAR_MARK_REWIND_SECONDS,
  getReplayWindowSegmentIndexes,
  resolveUnclearMarkReplaySelection,
} from "./focusMarking";
import { applyTemporaryPageIcons } from "../../utils/pageIcon";
import {
  getNearestStudyBasketItemKey,
  HotkeyHelpModal,
  QuickJumpOverlay,
  runStudyBasketSelection,
  scrollStudyBasketItemIntoView,
  StudyBasketPanel,
} from "./PlayerPanels";
import PlayerToolbar from "./PlayerToolbar";
import { useStudyHighlightSets } from "./useStudyHighlightSets";
import { usePlayerHotkeys } from "./usePlayerHotkeys";
import {
  getAdjacentStudyBasketItemKey,
  type StudyBasketNavigationDirection,
} from "./studyBasketNavigation";
import { useQuickJump } from "./useQuickJump";
import { usePodcastSessionLifecycle } from "./usePodcastSessionLifecycle";
import {
  classifyPodcastSeekAction,
  roundAnalyticsSeconds,
  usePodcastIntensiveBehaviorTracking,
  type PodcastIntensiveControlAction,
  type PodcastIntensiveInputMethod,
} from "./podcastIntensiveBehaviorTracking";
import {
  applyLookupToStudyHighlights,
  mergeLookupItemsIntoStudyHighlights,
} from "./studyHighlightSync";
import { buildUnclearMarkPlaybackRequest } from "./studyBasketPlayback";
import { resolveAdjacentSentenceContext } from "./playerSentenceContext";
import { useUnifiedPlayerBundle } from "./useUnifiedPlayerBundle";
import { useDesktopPodcastAlignmentOffset } from "./useDesktopPodcastAlignmentOffset";
import { AudiobookTranscriptPicker } from "../../components/audiobook/AudiobookTranscriptPicker";
import { buildMediaActivityContribution } from "../../currentActivity/buildMediaActivityContribution";
import { useActivitySource } from "../../utils/currentActivity";
import { useAssistantPlayback } from "@noquitlingo/shared/assistant";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import {
  PodcastClipPlanControllerView,
  PodcastClipPlanTrigger,
} from "../../components/podcast/PodcastReviewClipSurfaces";
import {
  flushPendingPodcastClipUploads,
  materializePodcastClipUploads,
  type PodcastClipUploadProgress,
} from "../../utils/podcastClipUploadQueue";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";
import { useAudiobookIntensiveProgress } from "./useAudiobookIntensiveProgress";
import type { WebAudioOwnershipLease } from "../../services/WebAudioOwnership";
import { claimAudioWithActivity } from "../../telemetry/claimAudioWithActivity";
import { webUsageActivity } from "../../telemetry/invitationActivity";
import { useActiveLearning } from "../../telemetry/useActiveLearning";

interface AudioSegment {
  index: number;
  text: string;
  sentences: string[];
  startTime: number;
  endTime: number;
}

interface PodcastBehaviorTrigger {
  inputMethod?: PodcastIntensiveInputMethod;
  key?: string;
  trigger?: string;
}

const STUDY_BASKET_JUMP_COLLLOCATION_DEFER_MS = 600;
const FOCUS_FORWARD_PREFETCH_BUCKET_SIZE = 5;
const FOCUS_FORWARD_PREFETCH_SEGMENT_COUNT = 5;
const FOCUS_COLLOCATION_SEGMENT_RADIUS = 2;
const FOCUS_COLLOCATION_STABILIZE_MS = 150;
const SENTENCE_NAV_SEEK_TOLERANCE_SECONDS = 0.35;

function formatProgressTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const remainder = safe % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${minutes}:${String(remainder).padStart(2, "0")}`;
}

export function getDeferredCollocationLoadDelayMs(
  deferUntilMs: number,
  nowMs: number,
): number {
  return Math.max(0, deferUntilMs - nowMs);
}

export function getPlayerCollocationDemandRanges({
  activeSegmentIndex,
  transcriptMasked,
  segmentsLength,
  sourceType,
  transcriptVisibleRange,
}: {
  activeSegmentIndex: number;
  transcriptMasked: boolean;
  segmentsLength: number;
  sourceType?: string;
  transcriptVisibleRange?: SegmentRange | null;
}): SegmentRange[] {
  const isPlaybackDrivenPodcast = sourceType === "podcast" && transcriptMasked;
  return getCollocationVisibilitySegmentRanges({
    activeSegmentIndex,
    segmentsLength,
    radius: isPlaybackDrivenPodcast
      ? FOCUS_COLLOCATION_SEGMENT_RADIUS
      : COLLOCATION_SEGMENT_VISIBILITY_RADIUS,
    viewportRange: isPlaybackDrivenPodcast ? null : transcriptVisibleRange,
  });
}

function getFocusForwardPrefetchSentences({
  segments,
  activeSegmentIndex,
}: {
  segments: AudioSegment[];
  activeSegmentIndex: number;
}): string[] {
  if (!segments.length || activeSegmentIndex < 0) return [];

  const start = Math.min(
    segments.length,
    activeSegmentIndex + COLLOCATION_SEGMENT_VISIBILITY_RADIUS + 1,
  );
  const end = Math.min(
    segments.length,
    start + FOCUS_FORWARD_PREFETCH_SEGMENT_COUNT,
  );
  const seen = new Set<string>();
  const sentences: string[] = [];

  segments.slice(start, end).forEach((segment) => {
    const segmentSentences =
      segment.sentences.length > 0 ? segment.sentences : [segment.text];
    segmentSentences.forEach((sentence) => {
      const normalized = sentence?.trim();
      if (!normalized || seen.has(normalized)) return;
      seen.add(normalized);
      sentences.push(normalized);
    });
  });

  return sentences;
}

export function shouldAutoPlayUnifiedPlayer({
  sourceType,
  autoplay,
  resume,
}: {
  sourceType: string | undefined;
  autoplay: string | null;
  resume: string | null;
}): boolean {
  return sourceType === "podcast" && autoplay === "1" && resume === "1";
}

export function normalizePlayerLookupKeyWord(
  keyWord?: string,
): string | undefined {
  const normalized = keyWord?.toLowerCase().trim().replace(/\s+/g, " ");
  return normalized || undefined;
}

export function buildPlayerLookupSourceMeta({
  sourceType,
  sourceId,
  sourceTitle,
  contentLanguage,
  learningLanguage,
  revision,
}: {
  sourceType: string | undefined;
  sourceId: string;
  sourceTitle?: string | null;
  contentLanguage: string;
  learningLanguage: LearningLanguage;
  revision?: string | null;
}) {
  return {
    ...subtitleLookupSource(contentLanguage, learningLanguage, revision),
    sourceType: sourceType === "podcast" ? "podcast" : "audiobook",
    sourceId,
    sourceTitle: sourceTitle?.trim() || null,
  };
}

export function resolveSentenceNavigationAnchorIndex(
  segments: AudioSegment[],
  timeSeconds: number,
  fallbackIndex: number | null,
): number | null {
  if (!segments.length) return null;
  const time = Number.isFinite(timeSeconds) ? timeSeconds : 0;
  let matchingIndex = -1;
  let matchingStart = -Infinity;
  let previousIndex = -1;
  let previousStart = -Infinity;

  segments.forEach((segment, index) => {
    const startTime = Math.max(0, Number(segment.startTime || 0));
    const endTime = Math.max(startTime, Number(segment.endTime || startTime));

    if (
      time >= startTime - SENTENCE_NAV_SEEK_TOLERANCE_SECONDS &&
      time < endTime + SENTENCE_NAV_SEEK_TOLERANCE_SECONDS &&
      startTime >= matchingStart
    ) {
      matchingIndex = index;
      matchingStart = startTime;
    }

    if (startTime <= time && startTime >= previousStart) {
      previousIndex = index;
      previousStart = startTime;
    }
  });

  if (matchingIndex >= 0) return matchingIndex;
  if (previousIndex >= 0) return previousIndex;
  if (fallbackIndex != null && fallbackIndex >= 0) {
    return Math.min(segments.length - 1, fallbackIndex);
  }
  return 0;
}

function AudiobookPlayerHeader({
  backLabel,
  onBack,
  children,
}: {
  backLabel: string;
  onBack: () => void;
  children?: ReactNode;
}) {
  return (
    <header className="relative z-20 shrink-0 border-b border-border-default bg-surface-canvas/90 pt-px backdrop-blur-xl">
      <div className="mx-auto flex max-w-4xl items-center gap-2.5 px-3 py-2.5 sm:gap-4 sm:px-4 sm:py-3">
        <BackIconButton
          label={backLabel}
          title={backLabel}
          onClick={onBack}
          className="border border-border-default bg-surface-canvas [&_svg]:size-4"
        />
        {children}
      </div>
    </header>
  );
}

function PlayerEntryState({
  loading,
  error,
  onRetry,
  sourceType,
}: {
  loading: boolean;
  error: string | null;
  onRetry?: () => void;
  sourceType: string | undefined;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  if (loading) {
    return (
      <div className="flex h-safe-viewport-titlebar items-center justify-center bg-surface-canvas">
        <div className="text-center space-y-4">
          <Loader2 className="w-8 h-8 animate-spin text-action-primary-bg mx-auto" />
          <p className="text-text-muted text-sm">
            {t("player:status.loadingContent")}
          </p>
        </div>
      </div>
    );
  }
  const audiobook = sourceType === "audiobook";
  const Header =
    sourceType === "podcast"
      ? PodcastIntensiveHeaderFrame
      : AudiobookPlayerHeader;
  const title = error
    ? t("player:status.contentUnavailable")
    : t("content:audiobook.noSubtitles");
  return (
    <div className="flex h-safe-viewport-titlebar flex-col bg-surface-canvas">
      <Header
        backLabel={
          audiobook
            ? t("content:audiobook.backToAudiobooks")
            : t("player:actions.goBack")
        }
        onBack={() =>
          audiobook ? navigateToAudiobookLibrary(navigate) : navigate(-1)
        }
      />
      <div className="flex min-h-0 flex-1 overflow-auto">
        <div className="m-auto min-w-0 max-w-md px-6 py-4 text-center">
          {error ? (
            <AlertCircle
              aria-hidden="true"
              className="mx-auto mb-4 size-12 text-status-error-fg"
            />
          ) : null}
          <div className="flex items-center justify-center gap-2">
            <h1 className="min-w-0 break-words text-lg font-semibold text-text-primary">
              {title}
            </h1>
            {onRetry ? (
              <RetryIconButton
                label={t("player:actions.tryAgain")}
                onClick={onRetry}
              />
            ) : null}
          </div>
          {error && error !== title ? (
            <p className="mt-2 text-sm text-text-secondary">{error}</p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

const PRIVATE_PLAYBACK_TEXT = { learningLanguage: null };

export default function UnifiedPlayerView() {
  const { sourceType, contentId } = useParams();
  const [searchParams] = useSearchParams();
  const audiobookOrigin = normalizeAudiobookContentOrigin(
    searchParams.get("origin"),
  );
  const track = Number(searchParams.get("track") || 0);
  const audiobookTrackIndex =
    sourceType === "audiobook" && Number.isFinite(track)
      ? Math.max(0, Math.floor(track))
      : 0;
  const {
    state: { settings },
  } = useGlobalState();
  const desktopRuntime = useOptionalDesktopRuntime();
  const player = useUnifiedPlayerBundle({
    sourceType,
    contentId,
    audiobookTrackIndex,
    audiobookOrigin,
    podcastProxyPlaybackEnabled: settings.podcastProxyPlaybackEnabled,
    desktopLocal: desktopRuntime?.desktopRuntimeMode === "local-only",
    recoverPodcastAudioSeparately:
      sourceType === "podcast" && desktopRuntime?.isDesktop === true,
  });

  // Do not start shared study owners while checking a private download, or
  // hand off audiobook playback until the requested chapter is ready.
  if (
    player.checkingPrivatePodcast ||
    (sourceType === "audiobook" &&
      (player.loading || player.error || !player.audiobookTranscriptReady))
  ) {
    return (
      <PlayerEntryState
        sourceType={sourceType}
        loading={player.loading}
        error={player.error}
        onRetry={player.error && player.retryable ? player.retry : undefined}
      />
    );
  }

  const session = (
    <UnifiedPlayerSession
      sourceType={sourceType}
      contentId={contentId}
      audiobookTrackIndex={audiobookTrackIndex}
      audiobookOrigin={audiobookOrigin}
      player={player}
    />
  );
  // Render private sentences as plain text, not lookup targets. The boundary
  // also retires any open inspector or queued study work on a source switch.
  return player.isPrivatePodcast ? (
    <ReadingTextContext.Provider value={PRIVATE_PLAYBACK_TEXT}>
      {session}
    </ReadingTextContext.Provider>
  ) : (
    session
  );
}

function UnifiedPlayerSession({
  sourceType,
  contentId,
  audiobookTrackIndex,
  audiobookOrigin,
  player,
}: {
  sourceType?: string;
  contentId?: string;
  audiobookTrackIndex: number;
  audiobookOrigin: AudiobookContentOrigin;
  player: ReturnType<typeof useUnifiedPlayerBundle>;
}) {
  const { formatMessage, formatter, t } = useI18n();
  const navigate = useNavigate();
  const { state: navigationState } = useLocation();
  const podcastArtworkPreview = usePodcastArtworkPreview(
    sourceType === "podcast" ? Number(contentId) : 0,
    navigationState?.podcastArtworkPreview,
  );
  const [searchParams] = useSearchParams();
  const scopedContentId = useMemo(
    () =>
      sourceType === "audiobook" && contentId
        ? getAudiobookScopedContentId(contentId, audiobookOrigin)
        : contentId,
    [audiobookOrigin, contentId, sourceType],
  );
  const [sessionKnownWords, setSessionKnownWords] = useState<Set<string>>(
    new Set(),
  );
  const [activitySelectedLookup, setActivitySelectedLookup] = useState<
    LookupSelectionActivityState | undefined
  >(undefined);
  const {
    state: { settings },
    actions: { updateSetting },
  } = useGlobalState();
  const desktopRuntime = useOptionalDesktopRuntime();
  const localOnlyMode = desktopRuntime?.desktopRuntimeMode === "local-only";
  const recoverPodcastAudioSeparately =
    sourceType === "podcast" && desktopRuntime?.isDesktop === true;
  const {
    isPlaying: normalPodcastIsPlaying,
    isLoading: normalPodcastIsLoading,
    pause: pauseNormalPodcast,
  } = usePodcast();
  const { pause: pauseNormalAudiobook } = useAudiobookPlayback();

  useEffect(() => {
    if (sourceType === "podcast") pauseNormalPodcast();
    if (sourceType === "audiobook") pauseNormalAudiobook();
  }, [
    contentId,
    normalPodcastIsLoading,
    normalPodcastIsPlaying,
    pauseNormalAudiobook,
    pauseNormalPodcast,
    sourceType,
  ]);

  // Audio Player State Tracking
  const wasPlayingRef = useRef(false);
  const pendingInspectorPlaybackIntentRef = useRef<boolean | null>(null);
  const prevSelectedWordRef = useRef<string | null>(null);
  const lastCollocationRangeKeyRef = useRef<string | null>(null);
  const lastFocusPrefetchBucketRef = useRef<number | null>(null);
  const takeAudiobookTransportIntent = useRef<
    ((intent: "play" | "seek") => void) | null
  >(null);

  // Private text belongs only to playback. Keep the regular cloud learning
  // paths available even on Desktop when the selected transcript is shared.
  const allowSharedStudy = !player.isPrivatePodcast;
  const { contentLanguage, learningLanguage } = useMemo(
    () =>
      allowSharedStudy
        ? subtitleLanguage(
            player.bundle?.metadata,
            player.bundle?.blocks,
            settings.learningLanguage,
          )
        : { contentLanguage: "und", learningLanguage: null },
    [allowSharedStudy, player.bundle, settings.learningLanguage],
  );
  const phrasePermission = useAiFeaturePermission("phrase");
  const { getCollocations, loadCollocations, prefetchCollocations } =
    useCollocationLoader({
      learningLanguage,
      enabled: Boolean(learningLanguage),
      generationPermission: phrasePermission,
      prefetchAhead: 5,
      publishLoading: false,
    });

  const podcastTranscriptRevision =
    typeof player.bundle?.metadata?.transcript_revision === "string"
      ? player.bundle.metadata.transcript_revision
      : null;
  const transcriptRevision = player.bundle?.metadata?.subtitle_revision;
  const selectedRevision =
    sourceType === "audiobook"
      ? typeof transcriptRevision === "string"
        ? transcriptRevision
        : undefined
      : (podcastTranscriptRevision ?? undefined);
  const trackKey = JSON.stringify([
    sourceType,
    contentId,
    player.bundle?.metadata?.track_id,
    contentLanguage,
    selectedRevision,
  ]);
  const latestTrack = useRef(trackKey);
  useLayoutEffect(() => {
    latestTrack.current = trackKey;
  }, [trackKey]);

  // Word explanation
  const {
    selectedWord,
    automaticLookupAudioAllowed,
    inspectorData,
    isInspecting,
    retryDictionary,
    contextExplanation,
    isExplaining,
    explainStyle,
    currentSentenceContext,
    contextualLookupSession,
    conversation,
    openLookup: hookOpenLookup,
    closeInspector,
    changeExplainStyle,
    setExtraContext,
    recordLookupInteraction,
    addToReview,
  } = useWordExplainer({
    contentLanguage,
    learningLanguage: learningLanguage ?? undefined,
    contentRevision: selectedRevision,
  });
  const { addToast, dismissToast } = useToast();
  const {
    bundle,
    loading,
    error,
    restrictionError,
    audioUrl,
    audioRecoveryMessage: sourceAudioRecoveryMessage,
    retryPodcastAudio,
    audioSourcePending,
    podcastAudioSource,
    podcastDesktopDownload,
    transcriptChoices,
    retry: retryBundleLoad,
    retryable: bundleRetryable,
  } = player;
  const chapterId = bundle?.metadata?.track_id;
  const mediaRevision = bundle?.metadata?.media_revision;
  const audiobookStudyIdentity = useMemo(() => {
    if (sourceType !== "audiobook" || !contentId) return null;
    if (typeof chapterId !== "string" || !chapterId) return null;
    return {
      bookId: contentId,
      origin:
        audiobookOrigin === "local" ? ("local" as const) : ("remote" as const),
      chapterId,
      mediaRevision:
        typeof mediaRevision === "string" && mediaRevision
          ? mediaRevision
          : null,
      transcriptRevision:
        typeof transcriptRevision === "string" && transcriptRevision
          ? transcriptRevision
          : null,
    };
  }, [
    audiobookOrigin,
    chapterId,
    contentId,
    mediaRevision,
    sourceType,
    transcriptRevision,
  ]);
  const studyHighlightScope =
    sourceType === "audiobook" && audiobookStudyIdentity
      ? audiobookStudyIdentity.chapterId
      : scopedContentId;
  const activityResourceId =
    sourceType === "audiobook" && audiobookStudyIdentity
      ? audiobookStudyIdentity.chapterId
      : String(bundle?.metadata?.episode_id || contentId || bundle?.id || "");
  const activityResourceSourceId =
    sourceType === "audiobook" ? contentId : undefined;
  const {
    globalStudyWordSet,
    globalStudyPhraseSet,
    globalWordbookWordSet,
    globalWordbookPhraseSet,
    setGlobalStudyWordSet,
    setGlobalStudyPhraseSet,
  } = useStudyHighlightSets(sourceType, studyHighlightScope, learningLanguage);
  const displayedTrack = useRef(trackKey);
  useEffect(() => {
    if (displayedTrack.current === trackKey) return;
    displayedTrack.current = trackKey;
    closeInspector();
    setActivitySelectedLookup(undefined);
    setSessionKnownWords(new Set());
    setGlobalStudyWordSet(new Set());
    setGlobalStudyPhraseSet(new Set());
  }, [
    trackKey,
    closeInspector,
    setGlobalStudyWordSet,
    setGlobalStudyPhraseSet,
  ]);
  const {
    studyBasketScope,
    studyBasketHydrated,
    lookupItems,
    bookmarkedSentences,
    unclearMarks,
    trackLookup,
    trackUnclearMark,
    toggleSentenceBookmark,
    removeLookupItem,
    removeBookmarkedSentence,
    removeUnclearMark,
    incrementUnclearMarkJump,
  } = useStudyBasket({
    sourceType: allowSharedStudy ? sourceType : undefined,
    contentId: scopedContentId,
    audiobookIdentity: audiobookStudyIdentity,
    transcriptRevision: selectedRevision,
  });
  const studyBasketViewKey = studyBasketPresentationKey(
    desktopRuntime?.isDesktop ? authService.getSessionScope() : null,
    studyBasketScope,
  );
  const [showStudySidebarDesktop, setShowStudySidebarDesktop] = useState(false);
  const [showStudySidebarMobile, setShowStudySidebarMobile] = useState(false);
  const [selectedStudyBasketItemKey, setSelectedStudyBasketItemKey] = useState<
    string | null
  >(null);
  const wasPlayingBeforeBasketRef = useRef(false);
  const [transcriptVisibleRange, setTranscriptVisibleRange] =
    useState<SegmentRange | null>(null);
  const [lastJumpPosition, setLastJumpPosition] = useState<{
    time: number;
    segmentIndex: number;
  } | null>(null);
  const [showHotkeyHelp, setShowHotkeyHelp] = useState(false);
  const [showSessionSettings, setShowSessionSettings] = useState(false);
  const [transcriptVisibility, setTranscriptVisibility] =
    useState<PodcastTranscriptVisibility>(
      sourceType === "podcast" ? "mask" : "show",
    );
  const transcriptVisibilityRef = useRef<PodcastTranscriptVisibility>(
    sourceType === "podcast" ? "mask" : "show",
  );
  const [replayRevealedSegmentIndexes, setReplayRevealedSegmentIndexes] =
    useState<Set<number>>(new Set());
  const [manuallyRevealedSegmentIndexes, setManuallyRevealedSegmentIndexes] =
    useState<ReadonlySet<number>>(new Set());
  const transcriptControlsRef = useRef<AudioTranscriptControls | null>(null);
  const [focusReplayTask, setFocusReplayTask] = useState<ReplayTask | null>(
    null,
  );
  const markerGuard = useRef<() => boolean>(() => false);
  const [manualClipEvidenceBySegment, setManualClipEvidenceBySegment] =
    useState<Map<number, { evidenceKey: string; positionSeconds: number }>>(
      new Map(),
    );
  const [clipPlanOpenEpisodeId, setClipPlanOpenEpisodeId] = useState<
    number | null
  >(null);
  const [podcastClipUploadProgress, setPodcastClipUploadProgress] =
    useState<PodcastClipUploadProgress | null>(null);
  const [revealedUnclearKeys, setRevealedUnclearKeys] = useState<Set<string>>(
    new Set(),
  );
  const {
    subtitleOffsetSeconds: manualSubtitleOffset,
    adjustSubtitleOffset: adjustManualOffset,
    resetSubtitleOffset: resetManualOffset,
  } = useSubtitleOffset({
    sourceType: allowSharedStudy ? sourceType : undefined,
    contentId: scopedContentId,
  });
  const alignmentIdentity =
    sourceType === "podcast" && audioUrl && podcastTranscriptRevision
      ? JSON.stringify([scopedContentId, audioUrl, podcastTranscriptRevision])
      : null;
  const alignedOffset = useDesktopPodcastAlignmentOffset({
    identity: alignmentIdentity,
    manualOffset: manualSubtitleOffset,
    episodeId: Number(contentId),
    download: allowSharedStudy ? podcastDesktopDownload : undefined,
    transcriptRevision: podcastTranscriptRevision,
  });
  const subtitleOffsetSeconds = alignedOffset.seconds;
  const {
    isAutomatic,
    adjust: adjustAutomaticOffset,
    clear: clearAutomaticOffset,
  } = alignedOffset;
  const cancelAlignmentRef = useRef<() => void>(() => undefined);
  const adjustSubtitleOffset = useCallback(
    (delta: number) => {
      cancelAlignmentRef.current();
      if (isAutomatic) adjustAutomaticOffset(delta);
      else adjustManualOffset(delta);
    },
    [isAutomatic, adjustAutomaticOffset, adjustManualOffset],
  );
  const resetSubtitleOffset = useCallback(() => {
    cancelAlignmentRef.current();
    clearAutomaticOffset();
    resetManualOffset();
  }, [clearAutomaticOffset, resetManualOffset]);
  const playerShellRef = useRef<HTMLDivElement | null>(null);
  const focusReplayCueContextRef = useRef<AudioContext | null>(null);
  const focusReplayStartTimerRef = useRef<number | null>(null);
  const focusReplayStartTokenRef = useRef(0);
  const deferredCollocationLoadTimerRef = useRef<number | null>(null);
  const deferredCollocationLoadUntilMsRef = useRef(0);
  const sentenceNavIndexRef = useRef<number | null>(null);
  const lastSentenceNavAtRef = useRef(0);
  const focusReplayGuardUntilMsRef = useRef(0);
  const focusReplayPrevPlayingRef = useRef(false);

  const shouldAutoPlay = shouldAutoPlayUnifiedPlayer({
    sourceType,
    autoplay: searchParams.get("autoplay"),
    resume: searchParams.get("resume"),
  });

  const focusTranscriptRevealOnDemand =
    settings.focusListeningTranscriptRevealOnDemand ?? true;
  const revealContextOnFinalReplay =
    settings.unclearMarkRevealContextOnFinalReplay ?? true;
  const unclearAutoReplayCount = clampReplayCount(
    Number(settings.unclearMarkAutoReplayCount ?? 2),
  );
  const [lastEnabledReplayCount, setLastEnabledReplayCount] = useState(
    unclearAutoReplayCount > 0 ? unclearAutoReplayCount : 2,
  );

  const sortedUnclearMarks = useMemo(
    () => sortUnclearMarks(unclearMarks),
    [unclearMarks],
  );
  useEffect(() => {
    setSelectedStudyBasketItemKey(null);
  }, [sourceType, studyHighlightScope]);
  useEffect(() => {
    if (!selectedStudyBasketItemKey) return;
    const selectionStillExists =
      lookupItems.some(
        (item) => `lookup:${item.key}` === selectedStudyBasketItemKey,
      ) ||
      bookmarkedSentences.some(
        (item) => `sentence:${item.key}` === selectedStudyBasketItemKey,
      ) ||
      sortedUnclearMarks.some(
        (item) => `unclear:${item.key}` === selectedStudyBasketItemKey,
      );
    if (!selectionStillExists) {
      setSelectedStudyBasketItemKey(null);
    }
  }, [
    bookmarkedSentences,
    lookupItems,
    selectedStudyBasketItemKey,
    sortedUnclearMarks,
  ]);
  const mergedStudyHighlights = useMemo(
    () =>
      mergeLookupItemsIntoStudyHighlights(
        lookupItems.filter(
          (item) => item.learningLanguage === learningLanguage,
        ),
        globalStudyWordSet,
        globalStudyPhraseSet,
      ),
    [lookupItems, learningLanguage, globalStudyWordSet, globalStudyPhraseSet],
  );

  const clearPendingFocusReplayStart = useCallback(() => {
    focusReplayStartTokenRef.current += 1;
    if (focusReplayStartTimerRef.current != null) {
      window.clearTimeout(focusReplayStartTimerRef.current);
      focusReplayStartTimerRef.current = null;
    }
  }, []);

  const clearDeferredCollocationLoad = useCallback(() => {
    if (deferredCollocationLoadTimerRef.current != null) {
      window.clearTimeout(deferredCollocationLoadTimerRef.current);
      deferredCollocationLoadTimerRef.current = null;
    }
  }, []);

  const deferCollocationLoadingAfterStudyBasketJump = useCallback(() => {
    deferredCollocationLoadUntilMsRef.current =
      Date.now() + STUDY_BASKET_JUMP_COLLLOCATION_DEFER_MS;
    clearDeferredCollocationLoad();
  }, [clearDeferredCollocationLoad]);

  const cancelFocusReplayFlow = useCallback(() => {
    clearPendingFocusReplayStart();
    setFocusReplayTask(null);
  }, [clearPendingFocusReplayStart]);

  const playFocusReplayCue = useCallback(async () => {
    const AudioCtxCtor =
      (
        window as unknown as {
          AudioContext?: typeof AudioContext;
          webkitAudioContext?: typeof AudioContext;
        }
      ).AudioContext ??
      (
        window as unknown as {
          AudioContext?: typeof AudioContext;
          webkitAudioContext?: typeof AudioContext;
        }
      ).webkitAudioContext;

    if (AudioCtxCtor) {
      try {
        let ctx = focusReplayCueContextRef.current;
        const maybeInterruptedState =
          (
            ctx as
              | (AudioContext & { state: AudioContextState | "interrupted" })
              | null
          )?.state || "suspended";
        if (
          !ctx ||
          maybeInterruptedState === "closed" ||
          maybeInterruptedState === "interrupted"
        ) {
          ctx = new AudioCtxCtor();
          focusReplayCueContextRef.current = ctx;
        }
        if (ctx.state === "suspended") {
          await ctx.resume();
        }

        const now = ctx.currentTime;
        const first = ctx.createOscillator();
        const second = ctx.createOscillator();
        const gainNode = ctx.createGain();
        first.type = "triangle";
        second.type = "sine";
        first.frequency.setValueAtTime(920, now);
        second.frequency.setValueAtTime(620, now + 0.08);
        gainNode.gain.setValueAtTime(0.0001, now);
        gainNode.gain.exponentialRampToValueAtTime(0.2, now + 0.015);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
        first.connect(gainNode);
        second.connect(gainNode);
        gainNode.connect(ctx.destination);
        first.start(now);
        first.stop(now + 0.1);
        second.start(now + 0.08);
        second.stop(now + 0.18);
      } catch (error) {
        reportWebActionFailure(error, {
          operation: "unified_player.focus_replay_cue.play",
          severity: "warning",
        });
      }
    }

    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, DEFAULT_FOCUS_CUE_DURATION_MS);
    });
  }, []);

  // Lock document scroll – prevents mobile browser address bar
  // show/hide gesture from moving the entire page
  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const origHtml = html.style.overflow;
    const origBody = body.style.overflow;
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    return () => {
      html.style.overflow = origHtml;
      body.style.overflow = origBody;
    };
  }, []);

  const handleTranscriptVisibilityChange = useCallback(
    (next: PodcastTranscriptVisibility) => {
      if (transcriptVisibilityRef.current === next) return;
      transcriptVisibilityRef.current = next;
      setTranscriptVisibility(next);
      setReplayRevealedSegmentIndexes(new Set());
      setManuallyRevealedSegmentIndexes(new Set());
    },
    [],
  );

  useEffect(() => {
    setShowStudySidebarMobile(false);
    setShowSessionSettings(false);
    wasPlayingBeforeBasketRef.current = false;
    setLastJumpPosition(null);
    const nextVisibility = sourceType === "podcast" ? "mask" : "show";
    transcriptVisibilityRef.current = nextVisibility;
    setTranscriptVisibility(nextVisibility);
    setReplayRevealedSegmentIndexes(new Set());
    setManuallyRevealedSegmentIndexes(new Set());
    cancelFocusReplayFlow();
    setRevealedUnclearKeys(new Set());
    setClipPlanOpenEpisodeId(null);
  }, [sourceType, contentId, cancelFocusReplayFlow]);

  useEffect(() => {
    return () => {
      clearPendingFocusReplayStart();
      clearDeferredCollocationLoad();
      const ctx = focusReplayCueContextRef.current;
      focusReplayCueContextRef.current = null;
      if (ctx) {
        void ctx.close();
      }
    };
  }, [clearDeferredCollocationLoad, clearPendingFocusReplayStart]);

  useEffect(() => {
    setSessionKnownWords(new Set());
  }, [sourceType, studyHighlightScope]);

  const getSentenceText = useCallback((segment: AudioSegment) => {
    return segment.sentences[0] || segment.text || "";
  }, []);

  const buildSourceId = useCallback(
    (sentenceIndex: number) => {
      if (sourceType === "audiobook" && audiobookStudyIdentity) {
        return buildAudiobookStudySourceId(
          audiobookStudyIdentity,
          sentenceIndex,
        );
      }
      const itemId = String(bundle?.metadata?.episode_id || contentId || "");
      return `podcast:${itemId}:${sentenceIndex}`;
    },
    [
      audiobookStudyIdentity,
      bundle?.metadata?.episode_id,
      contentId,
      sourceType,
    ],
  );

  const getSentenceKey = useCallback(
    (segment: AudioSegment) => {
      return `${segment.index}:${getSentenceText(segment)}`;
    },
    [getSentenceText],
  );

  // Convert ContentBlocks to AudioSegments
  const segments = useMemo(() => {
    if (!bundle?.blocks) return [];
    return bundle.blocks
      .filter((block: ContentBlock) => block.type === "audio_segment")
      .map((block: ContentBlock, idx: number) => ({
        index: idx,
        text: block.text || "",
        sentences: block.sentences || [block.text || ""],
        startTime: block.start_time || 0,
        endTime: block.end_time || 0,
      })) as AudioSegment[];
  }, [bundle?.blocks]);

  const subtitleSyncedSegments = useMemo(() => {
    if (subtitleOffsetSeconds === 0) return segments;
    return segments.map((segment) => {
      const nextStart = Math.max(0, segment.startTime + subtitleOffsetSeconds);
      const rawEnd = segment.endTime + subtitleOffsetSeconds;
      const nextEnd = rawEnd > nextStart ? rawEnd : nextStart + 0.05;
      return {
        ...segment,
        startTime: nextStart,
        endTime: nextEnd,
      };
    });
  }, [segments, subtitleOffsetSeconds]);

  const podcastTrackingContentId =
    sourceType === "podcast"
      ? String(bundle?.metadata?.episode_id || contentId || bundle?.id || "")
      : undefined;
  const numericEpisodeId = Number(podcastTrackingContentId);
  const podcastReviewEpisodeId =
    learningLanguage &&
    Number.isInteger(numericEpisodeId) &&
    numericEpisodeId > 0
      ? numericEpisodeId
      : null;
  const clipPractice = usePodcastClipPractice(
    podcastReviewEpisodeId,
    podcastTranscriptRevision,
    learningLanguage,
  );
  const practiceSegmentLookup = useMemo(
    () => buildActiveSegmentLookup(subtitleSyncedSegments),
    [subtitleSyncedSegments],
  );
  const recordPracticeSeek = useCallback(
    ({ fromTime, toTime }: { fromTime: number; toTime: number }) => {
      takeAudiobookTransportIntent.current?.("seek");
      if (podcastReviewEpisodeId == null || toTime >= fromTime - 0.05) return;
      const index = findActiveSegmentIndex(toTime, practiceSegmentLookup, 0.05);
      const segment = subtitleSyncedSegments[index];
      const canonical = segments[index];
      if (
        segment &&
        canonical &&
        toTime >= segment.startTime - 0.05 &&
        toTime <= segment.endTime + 0.05
      ) {
        clipPractice.returnTo({ ...canonical, sentenceIndex: canonical.index });
      }
    },
    [
      clipPractice,
      podcastReviewEpisodeId,
      practiceSegmentLookup,
      segments,
      subtitleSyncedSegments,
    ],
  );

  const emitMediaSegmentReplay = useCallback(
    (
      segmentIndex: number,
      trigger:
        "button" | "keyboard" | "touch" | "seek" | "loop" | "programmatic",
      triggerDetail?: string,
    ) => {
      const segment = subtitleSyncedSegments.find(
        (entry) => entry.index === segmentIndex,
      );
      const resourceId = activityResourceId.trim();
      if (!allowSharedStudy || !segment || !resourceId) return;
      mediaActivity.segmentReplayed({
        sourceId: "web:unified-player",
        resource: {
          type:
            sourceType === "podcast" ? "podcast_episode" : "audiobook_chapter",
          id: resourceId,
          title: bundle?.title,
          sourceId: activityResourceSourceId,
        },
        segmentIndex,
        startSec: segment.startTime,
        endSec: segment.endTime,
        trigger,
        triggerDetail,
      });
    },
    [
      activityResourceId,
      activityResourceSourceId,
      allowSharedStudy,
      bundle?.title,
      sourceType,
      subtitleSyncedSegments,
    ],
  );

  const handleTranscriptReveal = useCallback(
    (segmentIndex: number, trigger: AudioTranscriptRevealTrigger) => {
      if (
        sourceType !== "podcast" ||
        transcriptVisibility !== "mask" ||
        manuallyRevealedSegmentIndexes.has(segmentIndex) ||
        replayRevealedSegmentIndexes.has(segmentIndex)
      )
        return;
      const segment = subtitleSyncedSegments[segmentIndex];
      if (!segment || !activityResourceId) return;
      setManuallyRevealedSegmentIndexes(
        (previous) => new Set([...previous, segmentIndex]),
      );
      if (!allowSharedStudy) return;
      const canonical = segments[segmentIndex];
      if (canonical)
        clipPractice.reveal({ ...canonical, sentenceIndex: canonical.index });
      mediaActivity.subtitleRevealed({
        sourceId: "web:unified-player",
        resource: {
          type: "podcast_episode",
          id: activityResourceId,
          title: bundle?.title,
        },
        segmentIndex: segment.index,
        startSec: segment.startTime,
        endSec: segment.endTime,
        trigger,
      });
    },
    [
      activityResourceId,
      allowSharedStudy,
      bundle?.title,
      clipPractice,
      manuallyRevealedSegmentIndexes,
      replayRevealedSegmentIndexes,
      segments,
      sourceType,
      subtitleSyncedSegments,
      transcriptVisibility,
    ],
  );

  const handleAudioLoopReplay = useCallback(
    (event: AudioLoopReplayEvent) => {
      if (!allowSharedStudy) return;
      if (event.mode === "ab") clipPractice.loop(event);
      if (event.segmentIndex === undefined) return;
      if (event.mode === "segment") {
        const canonical = segments[event.segmentIndex];
        if (canonical)
          clipPractice.loop({ ...canonical, sentenceIndex: canonical.index });
      }
      emitMediaSegmentReplay(
        event.segmentIndex,
        "loop",
        event.mode === "segment" ? "segment_loop" : "ab_loop",
      );
    },
    [allowSharedStudy, clipPractice, emitMediaSegmentReplay, segments],
  );

  const intensivePauseRef = useRef<() => void>(() => undefined);
  const intensiveOwnershipRef = useRef<WebAudioOwnershipLease | null>(null);
  const intensiveOwnedAudioRef = useRef<HTMLAudioElement | null>(null);
  const learningAttemptRef = useRef<ReturnType<
    typeof webUsageActivity.beginAttempt
  > | null>(null);
  const claimIntensiveOwnership = useCallback(
    (audio: HTMLAudioElement) => {
      takeAudiobookTransportIntent.current?.("play");
      if (
        intensiveOwnershipRef.current?.isCurrent() &&
        intensiveOwnedAudioRef.current === audio
      )
        return;
      const feature = sourceType === "audiobook" ? "audiobook" : "podcast";
      learningAttemptRef.current?.dispose();
      learningAttemptRef.current = webUsageActivity.beginAttempt(
        feature,
        authService.captureLocalAdmissionGuard(),
      );
      intensiveOwnedAudioRef.current = audio;
      intensiveOwnershipRef.current = claimAudioWithActivity({
        audio,
        feature,
        kind: "intensive",
        ownerId: `intensive:${sourceType || "media"}:${activityResourceId || contentId || "unknown"}`,
        stop: () => intensivePauseRef.current(),
      });
    },
    [activityResourceId, contentId, sourceType],
  );

  useEffect(
    () => () => {
      learningAttemptRef.current?.dispose();
      learningAttemptRef.current = null;
      intensiveOwnershipRef.current?.release({ restoreDisplaced: true });
      intensiveOwnershipRef.current = null;
      intensiveOwnedAudioRef.current = null;
    },
    [claimIntensiveOwnership],
  );

  useActiveLearning(
    !loading && !error && subtitleSyncedSegments.length > 0,
    `${sourceType}:${activityResourceId}`,
    sourceType === "audiobook" ? "audiobook" : "podcast",
  );
  const canCapturePodcastAudio =
    allowSharedStudy &&
    sourceType === "podcast" &&
    Boolean(audioUrl) &&
    Boolean(podcastAudioSource) &&
    podcastAudioSource !== "remote";
  const playerAudioUrl = resolveBackendResourceUrl(audioUrl, {
    accessTokenFallback: "never",
  });
  const {
    state: audioState,
    actions: audioActions,
    audioRef,
  } = useAudioPlayer({
    audioUrl: playerAudioUrl,
    segments: subtitleSyncedSegments,
    crossOrigin: canCapturePodcastAudio ? "anonymous" : undefined,
    initialPlaybackRate: settings.podcastSpeed || 1,
    autoPlay: shouldAutoPlay,
    sourcePending: audioSourcePending,
    onBeforePlay: claimIntensiveOwnership,
    onLoopReplay: handleAudioLoopReplay,
    onSeekApplied: recordPracticeSeek,
  });
  const mediaError =
    recoverPodcastAudioSeparately &&
    bundle &&
    playerAudioUrl &&
    !restrictionError
      ? audioState.error
      : null;
  const audioRecoveryMessage =
    sourceAudioRecoveryMessage ??
    (mediaError
      ? t(
          mediaError === "play_blocked"
            ? "content:audio.playBlocked"
            : "content:audio.playFailed",
        )
      : null);
  useEffect(() => {
    if (!audioRecoveryMessage) return;
    const notice = addToast(audioRecoveryMessage, "warning");
    return () => dismissToast(notice);
  }, [addToast, audioRecoveryMessage, contentId, dismissToast]);
  const {
    record: audiobookProgressRecord,
    chooseConflict: chooseAudiobookProgressConflict,
  } = useAudiobookIntensiveProgress({
    bookId: sourceType === "audiobook" ? contentId : undefined,
    origin: audiobookOrigin === "local" ? "local" : "remote",
    trackIndex: audiobookTrackIndex,
    trackId:
      typeof bundle?.metadata?.track_id === "string"
        ? bundle.metadata.track_id
        : null,
    mediaRevision:
      typeof bundle?.metadata?.media_revision === "string"
        ? bundle.metadata.media_revision
        : null,
    fallbackPosition:
      typeof bundle?.metadata?.current_position === "number"
        ? bundle.metadata.current_position
        : undefined,
    audioUrl: playerAudioUrl,
    audioRef,
    duration: audioState.duration,
    loading: audioState.isLoading,
    seekTo: audioActions.seekTo,
    takeTransportIntent: takeAudiobookTransportIntent,
  });

  const alignmentCapture = useRecentPodcastAudio(
    audioRef,
    canCapturePodcastAudio,
  );
  const alignmentPermission = useAiFeaturePermission(
    "podcast_alignment",
    alignmentCapture.available,
  );
  const transcriptAlignment = usePodcastTranscriptAlignment({
    episodeId: alignmentCapture.available ? Number(contentId) : null,
    identity: alignmentIdentity,
    transcriptRevision: podcastTranscriptRevision,
    currentOffset: subtitleOffsetSeconds,
    permission: alignmentPermission,
    snapshot: alignmentCapture.snapshot,
    onAligned: (seconds, window) =>
      alignedOffset.apply(seconds, window.isSameSource),
  });
  const { align: runTranscriptAlignment, cancel: cancelTranscriptAlignment } =
    transcriptAlignment;
  useLayoutEffect(() => {
    cancelAlignmentRef.current = cancelTranscriptAlignment;
  }, [cancelTranscriptAlignment]);
  const alignSubtitles = useCallback(async () => {
    const feedback = await runTranscriptAlignment();
    if (feedback)
      addToast(
        typeof feedback === "string"
          ? t(`player:alignment.${feedback}`)
          : formatMessage(feedback.message),
        feedback === "aligned"
          ? "success"
          : typeof feedback === "string"
            ? "info"
            : "warning",
      );
  }, [runTranscriptAlignment, addToast, t, formatMessage]);

  const { markPodcastInteraction, podcastSessionId } =
    usePodcastSessionLifecycle({
      sourceType,
      bundle,
      audioState,
      audioActions,
      audioRef,
      podcastAudioSource,
      desktopLocal: localOnlyMode,
    });
  const audioActionsRef = useRef(audioActions);
  const audioSnapshotRef = useRef({
    currentTime: 0,
    duration: 0,
    activeSegmentIndex: -1,
    isPlaying: false,
  });
  const markPodcastInteractionRef = useRef(markPodcastInteraction);

  useEffect(() => {
    intensivePauseRef.current = audioActions.pause;
    audioActionsRef.current = audioActions;
    audioSnapshotRef.current = {
      currentTime: audioState.currentTime,
      duration: audioState.duration,
      activeSegmentIndex: audioState.activeSegmentIndex,
      isPlaying: audioState.isPlaying,
    };
    markPodcastInteractionRef.current = markPodcastInteraction;
  }, [
    audioActions,
    audioState.currentTime,
    audioState.duration,
    audioState.activeSegmentIndex,
    audioState.isPlaying,
    markPodcastInteraction,
  ]);

  useEffect(() => {
    setPodcastClipUploadProgress(null);
  }, [podcastReviewEpisodeId]);
  const podcastClipScopeKey = getPodcastClipPlanScopeKey(
    podcastReviewEpisodeId,
  );
  const podcastClipAvailable =
    podcastClipScopeKey != null &&
    (podcastAudioSource === "cache" || podcastAudioSource === "desktop-file");
  const podcastClipPlanEnabled =
    podcastReviewEpisodeId != null &&
    clipPlanOpenEpisodeId === podcastReviewEpisodeId;
  const podcastClipPlanController = usePodcastClipPlan({
    learningLanguage,
    transcriptRevision: podcastTranscriptRevision,
    episodeId: podcastReviewEpisodeId,
    audioDurationSeconds: audioState.duration,
    enabled: podcastClipAvailable,
    getObservations: clipPractice.getObservations,
    onConfirmed: async (result) => {
      const sync = await materializePodcastClipUploads({
        audioUrl,
        clips: result.clips,
        onProgress: setPodcastClipUploadProgress,
      });
      const readyCount =
        result.clips.filter(
          (clip) => clip.status === "ready_new" || clip.status === "scheduled",
        ).length + sync.uploaded;
      const countParams = (count: number) => ({
        count,
        formattedCount: formatter.formatNumber(count),
      });
      if (sync.paused) {
        const summary = formatter.formatList(
          [
            t("podcast:clip.materialization.ready", countParams(readyCount)),
            t(
              "podcast:clip.materialization.waiting",
              countParams(sync.pending),
            ),
          ],
          { style: "short", type: "unit" },
        );
        addToast(
          sync.lastError
            ? t("podcast:clip.materialization.pausedWithSummary", {
                summary,
                reason: formatMessage(sync.lastError),
              })
            : summary,
          "warning",
        );
      } else if (sync.failed > 0) {
        addToast(
          t("podcast:clip.materialization.completeWithFailures", {
            ready: t(
              "podcast:clip.materialization.ready",
              countParams(readyCount),
            ),
            failed: t(
              "podcast:clip.materialization.failed",
              countParams(sync.failed),
            ),
          }),
          "warning",
        );
      } else {
        addToast(
          t(
            "podcast:clip.materialization.completeReady",
            countParams(readyCount),
          ),
          "success",
        );
      }
    },
  });
  const clipCandidateCount =
    podcastClipPlanController.data.plan?.candidate_count ?? 0;
  const loadClipPlan = podcastClipPlanController.actions.load;
  const basketClipTrigger = useMemo(
    () =>
      sourceType === "podcast" && podcastClipAvailable ? (
        <PodcastClipPlanTrigger
          active={podcastClipPlanEnabled}
          candidateCount={clipCandidateCount}
          onClick={() => {
            const nextOpen = !podcastClipPlanEnabled;
            setClipPlanOpenEpisodeId(nextOpen ? podcastReviewEpisodeId : null);
            if (nextOpen) void loadClipPlan();
          }}
        />
      ) : undefined,
    [
      clipCandidateCount,
      loadClipPlan,
      podcastClipAvailable,
      podcastClipPlanEnabled,
      podcastReviewEpisodeId,
      sourceType,
    ],
  );
  const basketClipPlan = useMemo(
    () =>
      sourceType === "podcast" && podcastClipPlanEnabled ? (
        <PodcastClipPlanControllerView
          controller={podcastClipPlanController}
          materializationProgress={podcastClipUploadProgress}
        />
      ) : undefined,
    [
      podcastClipPlanController,
      podcastClipPlanEnabled,
      podcastClipUploadProgress,
      sourceType,
    ],
  );
  useEffect(() => {
    if (!allowSharedStudy) return;
    const flush = () => {
      void flushPendingPodcastClipUploads({
        onProgress: (progress) => {
          if (progress.total > 0) setPodcastClipUploadProgress(progress);
        },
      });
    };
    flush();
    window.addEventListener("online", flush);
    return () => window.removeEventListener("online", flush);
  }, [allowSharedStudy]);
  useEffect(() => {
    setManualClipEvidenceBySegment(new Map());
    if (
      sourceType !== "podcast" ||
      !learningLanguage ||
      podcastReviewEpisodeId == null ||
      podcastClipScopeKey == null
    )
      return;
    const admitted = authService.captureRuntimeGuard();
    let cancelled = false;
    // A callback belongs to this visit, even if we switch A → B → A.
    const current = () =>
      !cancelled && latestTrack.current === trackKey && admitted();
    markerGuard.current = current;
    void podcastReviewApi
      .getEvidence(
        podcastReviewEpisodeId,
        podcastClipScopeKey,
        learningLanguage,
      )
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
          reportWebActionFailure(clipError, {
            operation: "podcast.clip_markers.restore",
            severity: "warning",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    trackKey,
    learningLanguage,
    podcastTranscriptRevision,
    podcastClipScopeKey,
    podcastReviewEpisodeId,
    sourceType,
  ]);
  const clippedSegmentIndexes = useMemo(
    () => new Set(manualClipEvidenceBySegment.keys()),
    [manualClipEvidenceBySegment],
  );
  const isCurrentMomentClipped = manualClipEvidenceBySegment.has(
    audioState.activeSegmentIndex,
  );
  const handleClipCurrentMoment = useCallback(() => {
    const segmentIndex = audioState.activeSegmentIndex;
    const positionSeconds = Math.max(0, audioState.currentTime || 0);
    if (
      sourceType !== "podcast" ||
      !learningLanguage ||
      !podcastClipAvailable ||
      podcastClipScopeKey == null ||
      podcastReviewEpisodeId == null ||
      segmentIndex < 0 ||
      positionSeconds <= 0
    ) {
      return;
    }
    const current = markerGuard.current;
    if (!current()) return;
    const existing = manualClipEvidenceBySegment.get(segmentIndex);
    const evidenceKey =
      existing?.evidenceKey ??
      `manual:${podcastClipScopeKey}:${podcastTranscriptRevision ?? "und"}:segment:${segmentIndex}`;
    setManualClipEvidenceBySegment((current) => {
      const next = new Map(current);
      if (existing) next.delete(segmentIndex);
      else next.set(segmentIndex, { evidenceKey, positionSeconds });
      return next;
    });
    const request = existing
      ? podcastReviewApi.removeEvidence(
          podcastReviewEpisodeId,
          podcastClipScopeKey,
          evidenceKey,
          learningLanguage,
        )
      : podcastReviewApi.putEvidence(podcastReviewEpisodeId, {
          learning_language: learningLanguage,
          transcript_revision: podcastTranscriptRevision,
          session_key: podcastClipScopeKey,
          evidence_key: evidenceKey,
          kind: "manual_clip",
          observed_at: new Date().toISOString(),
          position_seconds: positionSeconds,
          sentence_index: segmentIndex,
          sentence_text:
            subtitleSyncedSegments[segmentIndex]?.sentences?.[0] ||
            subtitleSyncedSegments[segmentIndex]?.text ||
            undefined,
          occurrence_count: 1,
          metadata: { input_mode: "intensive_listening" },
        });
    void request
      .then(() => {
        if (!current()) return;
        addToast(
          t(
            existing
              ? "player:notices.clipRemoved"
              : "player:notices.clipMarked",
          ),
          "success",
        );
        void podcastClipPlanController.actions.load();
      })
      .catch((clipError: unknown) => {
        if (!current()) return;
        setManualClipEvidenceBySegment((current) => {
          const next = new Map(current);
          if (existing) next.set(segmentIndex, existing);
          else next.delete(segmentIndex);
          return next;
        });
        const feedback = resolveWebActionFailure(
          clipError,
          {
            titleDescriptor: describeMessage("player:errors.clipMarkerTitle"),
            messageDescriptor: describeMessage(
              "player:errors.clipMarkerMessage",
            ),
          },
          { operation: "podcast.clip_marker.update" },
        );
        addToast(feedback.message, "error");
      });
  }, [
    addToast,
    audioState.activeSegmentIndex,
    audioState.currentTime,
    manualClipEvidenceBySegment,
    learningLanguage,
    podcastTranscriptRevision,
    podcastClipAvailable,
    podcastClipScopeKey,
    podcastClipPlanController.actions,
    podcastReviewEpisodeId,
    sourceType,
    subtitleSyncedSegments,
    t,
  ]);
  const {
    trackControl: trackPodcastControl,
    trackKeyboardSeek,
    flushPendingSeekBurst,
  } = usePodcastIntensiveBehaviorTracking({
    sourceType: allowSharedStudy ? sourceType : undefined,
    contentId: podcastTrackingContentId,
    sessionId: podcastSessionId,
    source: desktopRuntime ? "desktop" : "web",
    keymapMode: settings.podcastKeymapMode || "vim",
  });

  const getCurrentTrackingPositionSeconds = useCallback(() => {
    const snapshotPosition = audioSnapshotRef.current.currentTime;
    return Number.isFinite(snapshotPosition)
      ? Math.max(0, snapshotPosition || 0)
      : 0;
  }, []);

  const trackPodcastControlNow = useCallback(
    (input: {
      action: PodcastIntensiveControlAction;
      positionSeconds?: number | null;
      attributes?: Record<string, unknown>;
    }) => {
      flushPendingSeekBurst();
      trackPodcastControl(input);
    },
    [flushPendingSeekBurst, trackPodcastControl],
  );

  const trackPodcastPlaybackToggle = useCallback(
    ({
      inputMethod,
      key,
      trigger,
      wasPlaying,
      positionSeconds,
    }: PodcastBehaviorTrigger & {
      wasPlaying: boolean;
      positionSeconds?: number;
    }) => {
      trackPodcastControlNow({
        action: wasPlaying ? "pause" : "resume",
        positionSeconds: positionSeconds ?? getCurrentTrackingPositionSeconds(),
        attributes: {
          input_method: inputMethod || "button",
          key,
          keymap_mode: key ? settings.podcastKeymapMode || "vim" : undefined,
          trigger,
          was_playing: wasPlaying,
        },
      });
    },
    [
      getCurrentTrackingPositionSeconds,
      settings.podcastKeymapMode,
      trackPodcastControlNow,
    ],
  );

  const trackPodcastSegmentNavigation = useCallback(
    ({
      action,
      fromIndex,
      toIndex,
      inputMethod,
      key,
      trigger,
    }: PodcastBehaviorTrigger & {
      action: Extract<
        PodcastIntensiveControlAction,
        "sentence_prev" | "sentence_next" | "replay_start"
      >;
      fromIndex: number;
      toIndex: number;
    }) => {
      if (!allowSharedStudy) return;
      const fromSegment = subtitleSyncedSegments[fromIndex];
      const toSegment = subtitleSyncedSegments[toIndex];
      trackPodcastControlNow({
        action,
        positionSeconds:
          roundAnalyticsSeconds(toSegment?.startTime) ??
          getCurrentTrackingPositionSeconds(),
        attributes: {
          input_method: inputMethod || "keyboard",
          key,
          keymap_mode: key ? settings.podcastKeymapMode || "vim" : undefined,
          trigger,
          from_segment_index: fromSegment?.index ?? fromIndex,
          to_segment_index: toSegment?.index ?? toIndex,
          from_position_seconds: roundAnalyticsSeconds(fromSegment?.startTime),
          to_position_seconds: roundAnalyticsSeconds(toSegment?.startTime),
          sentence_text: toSegment ? getSentenceText(toSegment) : undefined,
          source_id: toSegment ? buildSourceId(toSegment.index) : undefined,
        },
      });
    },
    [
      allowSharedStudy,
      buildSourceId,
      getCurrentTrackingPositionSeconds,
      getSentenceText,
      settings.podcastKeymapMode,
      subtitleSyncedSegments,
      trackPodcastControlNow,
    ],
  );

  const emitReplayForBackwardSeek = useCallback(
    (
      fromPositionSeconds: number,
      toPositionSeconds: number,
      trigger: "button" | "keyboard" | "seek",
      triggerDetail: string,
    ) => {
      if (toPositionSeconds >= fromPositionSeconds - 0.001) return;
      const findSegmentPosition = (positionSeconds: number) =>
        subtitleSyncedSegments.findIndex(
          (segment) =>
            positionSeconds >= segment.startTime - 0.05 &&
            positionSeconds <= segment.endTime + 0.05,
        );
      const fromSegmentPosition = findSegmentPosition(fromPositionSeconds);
      const toSegmentPosition = findSegmentPosition(toPositionSeconds);
      if (
        fromSegmentPosition >= 0 &&
        fromSegmentPosition === toSegmentPosition
      ) {
        emitMediaSegmentReplay(
          subtitleSyncedSegments[toSegmentPosition]?.index ?? toSegmentPosition,
          trigger,
          triggerDetail,
        );
      }
    },
    [emitMediaSegmentReplay, subtitleSyncedSegments],
  );

  const roundedActivityPositionSec = Math.floor(
    Math.max(0, Number(audioState.currentTime || 0)),
  );
  const mediaActivityContribution = useMemo(() => {
    if (!allowSharedStudy) return null;
    return buildMediaActivityContribution({
      sourceType,
      contentId,
      content: bundle,
      playback: {
        isPlaying: audioState.isPlaying,
        positionSec: roundedActivityPositionSec,
        durationSec: Math.max(0, Number(audioState.duration || 0)),
        playbackRate: audioState.playbackRate,
      },
      activeSegmentIndex: audioState.activeSegmentIndex,
      segments: subtitleSyncedSegments,
      transcriptVisibleRange,
      transcriptVisibility:
        sourceType === "podcast" ? transcriptVisibility : undefined,
      manuallyRevealedSegmentIndexes,
      replayRevealedSegmentIndexes,
      subtitleOffsetSeconds,
      intensiveListening: {
        enabled: sourceType === "podcast",
        focusedSegmentIndex:
          audioState.activeSegmentIndex >= 0
            ? audioState.activeSegmentIndex
            : undefined,
        loopMode: audioState.loopMode !== "off",
      },
      selectedLookup: activitySelectedLookup,
      studyBasket: {
        count:
          lookupItems.length + bookmarkedSentences.length + unclearMarks.length,
        recentItems: lookupItems.slice(0, 5).map((item) => ({
          id: item.key,
          term: item.text,
          sentenceIndex: item.sentenceIndex,
        })),
      },
    });
  }, [
    allowSharedStudy,
    audioState.activeSegmentIndex,
    audioState.duration,
    audioState.isPlaying,
    audioState.loopMode,
    audioState.playbackRate,
    bookmarkedSentences.length,
    bundle,
    contentId,
    activitySelectedLookup,
    lookupItems,
    roundedActivityPositionSec,
    sourceType,
    subtitleOffsetSeconds,
    subtitleSyncedSegments,
    transcriptVisibleRange,
    transcriptVisibility,
    manuallyRevealedSegmentIndexes,
    replayRevealedSegmentIndexes,
    unclearMarks.length,
  ]);
  const transcriptPresentationSignature =
    mediaActivityContribution?.state?.type === "media"
      ? `${mediaActivityContribution.state.transcriptVisibility || ""}:${mediaActivityContribution.state.surroundingSegments.map((segment) => `${segment.index}=${segment.textVisible}`).join(",")}`
      : "";
  const mediaActivitySignature = useMemo(
    () =>
      [
        sourceType || "",
        activityResourceId,
        audioState.activeSegmentIndex,
        roundedActivityPositionSec,
        audioState.isPlaying ? "playing" : "paused",
        audioState.playbackRate,
        Math.floor(Math.max(0, Number(audioState.duration || 0))),
        audioState.loopMode,
        subtitleOffsetSeconds,
        transcriptVisibleRange?.start ?? "",
        transcriptVisibleRange?.end ?? "",
        transcriptPresentationSignature,
        activitySelectedLookup?.term || "",
        lookupItems.length,
        bookmarkedSentences.length,
        unclearMarks.length,
      ].join(":"),
    [
      audioState.activeSegmentIndex,
      audioState.duration,
      audioState.isPlaying,
      audioState.loopMode,
      audioState.playbackRate,
      activityResourceId,
      bookmarkedSentences.length,
      activitySelectedLookup?.term,
      lookupItems.length,
      roundedActivityPositionSec,
      sourceType,
      subtitleOffsetSeconds,
      transcriptVisibleRange,
      transcriptPresentationSignature,
      unclearMarks.length,
    ],
  );

  useActivitySource(
    "web:unified-player",
    mediaActivityContribution
      ? {
          contribution: mediaActivityContribution,
          role: "primary",
          attention: "focused",
          signature: mediaActivitySignature,
        }
      : null,
  );

  useEffect(() => {
    setActivitySelectedLookup(undefined);
  }, [sourceType, contentId]);

  const handleToggleSentenceBookmark = useCallback(
    (segment: AudioSegment, trigger?: PodcastBehaviorTrigger) => {
      markPodcastInteraction();
      const sentence = getSentenceText(segment).trim();
      if (!sentence) return;
      const sentenceKey = getSentenceKey(segment);
      const existed = bookmarkedSentences.some(
        (item) => item.key === sentenceKey,
      );

      toggleSentenceBookmark({
        key: sentenceKey,
        sentence,
        sentenceIndex: segment.index,
        sourceId: buildSourceId(segment.index),
        startTime: segment.startTime,
        endTime: segment.endTime,
      });
      trackPodcastControlNow({
        action: "save_sentence",
        positionSeconds: segment.startTime,
        attributes: {
          input_method: trigger?.inputMethod || "button",
          key: trigger?.key,
          keymap_mode: trigger?.key
            ? settings.podcastKeymapMode || "vim"
            : undefined,
          trigger: trigger?.trigger,
          sentence_index: segment.index,
          source_id: buildSourceId(segment.index),
          sentence_text: sentence,
          bookmark_action: existed ? "remove" : "add",
        },
      });
      mediaActivity.sentenceBookmarked({
        sourceId: "web:unified-player",
        resource: {
          type:
            sourceType === "podcast" ? "podcast_episode" : "audiobook_chapter",
          id: activityResourceId,
          title: bundle?.title,
          sourceId: activityResourceSourceId,
        },
        sentenceIndex: segment.index,
        sentence,
        startSec: segment.startTime,
        endSec: segment.endTime,
        sourceRef: buildSourceId(segment.index),
      });
    },
    [
      activityResourceId,
      activityResourceSourceId,
      bundle?.title,
      buildSourceId,
      bookmarkedSentences,
      getSentenceKey,
      getSentenceText,
      markPodcastInteraction,
      settings.podcastKeymapMode,
      sourceType,
      toggleSentenceBookmark,
      trackPodcastControlNow,
    ],
  );

  const handleSaveCurrentSentence = useCallback(
    (trigger?: PodcastBehaviorTrigger) => {
      markPodcastInteraction();
      const activeIndex = audioState.activeSegmentIndex;
      if (activeIndex < 0) return;
      const segment = segments[activeIndex];
      if (!segment) return;
      handleToggleSentenceBookmark(segment, trigger);
    },
    [
      audioState.activeSegmentIndex,
      handleToggleSentenceBookmark,
      markPodcastInteraction,
      segments,
    ],
  );

  useEffect(() => {
    const imageUrl =
      sourceType === "podcast"
        ? typeof bundle?.metadata?.image_url === "string"
          ? bundle.metadata.image_url.trim()
          : ""
        : "";

    if (!audioState.isPlaying || !imageUrl) {
      return;
    }

    return applyTemporaryPageIcons(imageUrl);
  }, [
    sourceType,
    bundle?.id,
    bundle?.metadata?.image_url,
    audioState.isPlaying,
  ]);

  // Handle word click
  const handleWordClick = useCallback(
    (
      word: string,
      sentence: string,
      keyWord?: string,
      directSegmentIndex?: number,
      lookupOrigin?: LookupOrigin,
    ) => {
      markPodcastInteraction();
      if (!learningLanguage) return;
      const cleanWord = canonicalizeText(word, learningLanguage);
      if (!cleanWord) return;

      const nextHighlights = applyLookupToStudyHighlights(
        cleanWord,
        globalStudyWordSet,
        globalStudyPhraseSet,
      );
      if (nextHighlights.wordSet !== globalStudyWordSet) {
        setGlobalStudyWordSet(nextHighlights.wordSet);
      }
      if (nextHighlights.phraseSet !== globalStudyPhraseSet) {
        setGlobalStudyPhraseSet(nextHighlights.phraseSet);
      }

      const audioSnapshot = audioSnapshotRef.current;
      const activeSegment =
        (typeof directSegmentIndex === "number"
          ? segments.find((segment) => segment.index === directSegmentIndex)
          : null) ||
        segments[Math.max(0, audioSnapshot.activeSegmentIndex)] ||
        null;
      const sentenceIndex = activeSegment?.index ?? 0;
      const sourceId = buildSourceId(sentenceIndex);
      const adjacentContext = resolveAdjacentSentenceContext(
        segments,
        sentenceIndex,
        sentence,
      );
      const lookupContext: LookupSelectionActivityState = {
        term: cleanWord,
        keyWord: normalizePlayerLookupKeyWord(keyWord),
        sentenceIndex,
        sentenceText: sentence,
        sourceId,
        createdAt: new Date().toISOString(),
      };

      setExtraContext(adjacentContext);
      setActivitySelectedLookup(lookupContext);
      mediaActivity.lookupOpened({
        sourceId: "web:unified-player",
        resource: {
          type:
            sourceType === "podcast" ? "podcast_episode" : "audiobook_chapter",
          id: activityResourceId,
          title: bundle?.title,
          sourceId: activityResourceSourceId,
        },
        term: cleanWord,
        keyWord: normalizePlayerLookupKeyWord(keyWord),
        sentence,
        sentenceIndex,
        startSec: activeSegment?.startTime ?? audioSnapshot.currentTime,
        endSec: activeSegment?.endTime ?? audioSnapshot.currentTime,
      });
      trackLookup({
        word,
        learningLanguage,
        transcriptRevision: selectedRevision,
        sentence,
        sentenceIndex,
        sourceId,
        positionSeconds: activeSegment?.startTime ?? audioSnapshot.currentTime,
        startTime: activeSegment?.startTime ?? audioSnapshot.currentTime,
        endTime: activeSegment?.endTime ?? audioSnapshot.currentTime,
      });
      trackPodcastControlNow({
        action: "lookup",
        positionSeconds: activeSegment?.startTime ?? audioSnapshot.currentTime,
        attributes: {
          input_method: lookupOrigin ? "programmatic" : "pointer",
          trigger: lookupOrigin ? "related_lookup" : "transcript_word_click",
          term: cleanWord,
          key_word: normalizePlayerLookupKeyWord(keyWord),
          source_term: lookupOrigin?.sourceTerm,
          relation: lookupOrigin?.relation,
          sentence_index: sentenceIndex,
          source_id: sourceId,
          sentence_text: sentence,
        },
      });

      const syncedSegmentPosition = subtitleSyncedSegments.findIndex(
        (segment) => segment.index === sentenceIndex,
      );
      const contextWindow = subtitleSyncedSegments
        .slice(
          Math.max(0, syncedSegmentPosition - 3),
          syncedSegmentPosition + 4,
        )
        .map((segment) => ({
          text: segment.text,
          index: segment.index,
          startSeconds: segment.startTime,
          endSeconds: segment.endTime,
        }));
      hookOpenLookup({
        text: cleanWord,
        sentence,
        keyWord: normalizePlayerLookupKeyWord(keyWord),
        sceneKind: sourceType === "podcast" ? "podcast" : "audiobook",
        source: {
          ...buildPlayerLookupSourceMeta({
            sourceType,
            sourceId,
            sourceTitle: bundle?.title,
            contentLanguage,
            learningLanguage,
            revision: selectedRevision,
          }),
          resourceId: activityResourceId,
        },
        location: {
          segmentIndex: sentenceIndex,
          startSeconds: activeSegment?.startTime,
          endSeconds: activeSegment?.endTime,
          positionSeconds: audioSnapshot.currentTime,
        },
        contextWindow,
        lookupOrigin,
      });
    },
    [
      activityResourceId,
      activityResourceSourceId,
      hookOpenLookup,
      contentLanguage,
      learningLanguage,
      selectedRevision,
      sourceType,
      segments,
      subtitleSyncedSegments,
      bundle?.title,
      globalStudyWordSet,
      globalStudyPhraseSet,
      buildSourceId,
      markPodcastInteraction,
      setGlobalStudyWordSet,
      setGlobalStudyPhraseSet,
      setExtraContext,
      trackLookup,
      trackPodcastControlNow,
    ],
  );

  const handleMarkWordAsKnown = useCallback(
    async (word: string) => {
      markPodcastInteraction();
      if (!learningLanguage || !word.trim()) return false;
      const { key, canonicalText: normalizedWord } = studyBasketLexicalIdentity(
        word,
        learningLanguage,
      );
      const current = authService.captureLocalAdmissionGuard();

      try {
        await setLexicalMastery({
          ...lexicalFields(word, learningLanguage),
          text: word,
          mastered: true,
        });
        if (!current() || latestTrack.current !== trackKey) return false;
        recordLookupInteraction({
          type: "vocabulary_mastery_changed",
          mastered: true,
        });
        setSessionKnownWords((prev) => {
          const next = new Set(prev);
          next.add(normalizedWord);
          return next;
        });
        setGlobalStudyWordSet((prev) => {
          if (!prev.has(normalizedWord)) return prev;
          const next = new Set(prev);
          next.delete(normalizedWord);
          return next;
        });
        setGlobalStudyPhraseSet((prev) => {
          if (!prev.has(normalizedWord)) return prev;
          const next = new Set(prev);
          next.delete(normalizedWord);
          return next;
        });
        removeLookupItem(key);
        addToast(t("player:notices.markedKnown", { word }), "success");
        return true;
      } catch (error) {
        if (!current()) return false;
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage("player:errors.knownStatusTitle"),
            messageDescriptor: describeMessage(
              "player:errors.knownStatusMessage",
            ),
          },
          { operation: "unified_player.word.mark_known" },
        );
        addToast(feedback.message, "error");
        return false;
      }
    },
    [
      addToast,
      markPodcastInteraction,
      recordLookupInteraction,
      learningLanguage,
      trackKey,
      removeLookupItem,
      setGlobalStudyPhraseSet,
      setGlobalStudyWordSet,
      t,
    ],
  );

  const addLookupTermToReview = useCallback(
    async (word: string) => {
      const current = authService.captureLocalAdmissionGuard();
      if (!learningLanguage) return false;
      await addToReview(word);
      if (!current() || latestTrack.current !== trackKey) return false;
      setSessionKnownWords((prev) => {
        const next = new Set(prev);
        next.delete(word.trim().toLowerCase());
        return next;
      });
      return true;
    },
    [addToReview, learningLanguage, trackKey],
  );

  const seekPrevSentence = useCallback(
    (trigger?: PodcastBehaviorTrigger) => {
      markPodcastInteraction();
      cancelFocusReplayFlow();
      if (!segments.length) return;

      const baseIndex =
        sentenceNavIndexRef.current != null
          ? sentenceNavIndexRef.current
          : audioState.activeSegmentIndex >= 0
            ? audioState.activeSegmentIndex
            : 0;
      const target = Math.max(0, baseIndex - 1);
      sentenceNavIndexRef.current = target;
      lastSentenceNavAtRef.current = Date.now();
      trackPodcastSegmentNavigation({
        action: "sentence_prev",
        fromIndex: baseIndex,
        toIndex: target,
        inputMethod: trigger?.inputMethod || "keyboard",
        key: trigger?.key,
        trigger: trigger?.trigger,
      });

      const shouldResume = audioState.isPlaying;
      audioActions.seekToSegment(target, "user");
      transcriptControlsRef.current?.followSegment(target);
      if (shouldResume) {
        void audioActions.play();
      }
    },
    [
      audioActions,
      audioState.activeSegmentIndex,
      audioState.isPlaying,
      cancelFocusReplayFlow,
      markPodcastInteraction,
      segments,
      trackPodcastSegmentNavigation,
    ],
  );

  const seekNextSentence = useCallback(
    (trigger?: PodcastBehaviorTrigger) => {
      markPodcastInteraction();
      cancelFocusReplayFlow();
      if (!segments.length) return;

      const baseIndex =
        sentenceNavIndexRef.current != null
          ? sentenceNavIndexRef.current
          : audioState.activeSegmentIndex >= 0
            ? audioState.activeSegmentIndex
            : 0;
      const target = Math.min(segments.length - 1, baseIndex + 1);
      sentenceNavIndexRef.current = target;
      lastSentenceNavAtRef.current = Date.now();
      trackPodcastSegmentNavigation({
        action: "sentence_next",
        fromIndex: baseIndex,
        toIndex: target,
        inputMethod: trigger?.inputMethod || "keyboard",
        key: trigger?.key,
        trigger: trigger?.trigger,
      });

      const shouldResume = audioState.isPlaying;
      audioActions.seekToSegment(target);
      transcriptControlsRef.current?.followSegment(target);
      if (shouldResume) {
        void audioActions.play();
      }
    },
    [
      audioActions,
      audioState.activeSegmentIndex,
      audioState.isPlaying,
      cancelFocusReplayFlow,
      markPodcastInteraction,
      segments,
      trackPodcastSegmentNavigation,
    ],
  );

  const updateSentenceNavigationAnchorForTime = useCallback(
    (timeSeconds: number) => {
      sentenceNavIndexRef.current = resolveSentenceNavigationAnchorIndex(
        subtitleSyncedSegments,
        timeSeconds,
        audioSnapshotRef.current.activeSegmentIndex,
      );
      lastSentenceNavAtRef.current = 0;
    },
    [subtitleSyncedSegments],
  );

  const updateSentenceNavigationAnchorForSegment = useCallback(
    (segmentIndex: number) => {
      if (!subtitleSyncedSegments.length) {
        sentenceNavIndexRef.current = null;
        return;
      }
      sentenceNavIndexRef.current = Math.max(
        0,
        Math.min(subtitleSyncedSegments.length - 1, segmentIndex),
      );
      lastSentenceNavAtRef.current = 0;
    },
    [subtitleSyncedSegments.length],
  );

  const handleExternalSeekTo = useCallback(
    (timeSeconds: number) => {
      const fromPositionSeconds = getCurrentTrackingPositionSeconds();
      const toPositionSeconds = Math.max(0, Number(timeSeconds || 0));
      const deltaSeconds = toPositionSeconds - fromPositionSeconds;
      emitReplayForBackwardSeek(
        fromPositionSeconds,
        toPositionSeconds,
        "seek",
        "progress_bar",
      );
      updateSentenceNavigationAnchorForTime(timeSeconds);
      audioActions.seekTo(timeSeconds, "user");
      if (Math.abs(deltaSeconds) > 0.001) {
        trackPodcastControlNow({
          action: classifyPodcastSeekAction(deltaSeconds),
          positionSeconds: toPositionSeconds,
          attributes: {
            input_method: "pointer",
            trigger: "progress_bar",
            from_position_seconds: roundAnalyticsSeconds(fromPositionSeconds),
            to_position_seconds: roundAnalyticsSeconds(toPositionSeconds),
            delta_seconds: Math.round(deltaSeconds * 1000) / 1000,
          },
        });
      }
    },
    [
      audioActions.seekTo,
      emitReplayForBackwardSeek,
      getCurrentTrackingPositionSeconds,
      trackPodcastControlNow,
      updateSentenceNavigationAnchorForTime,
    ],
  );

  const handleExternalSeekToSegment = useCallback(
    (segmentIndex: number) => {
      const fromIndex = Math.max(
        0,
        audioSnapshotRef.current.activeSegmentIndex,
      );
      const targetIndex = Math.max(
        0,
        Math.min(subtitleSyncedSegments.length - 1, segmentIndex),
      );
      updateSentenceNavigationAnchorForSegment(segmentIndex);
      audioActions.seekToSegment(segmentIndex, "user");
      if (subtitleSyncedSegments.length > 0) {
        if (targetIndex === fromIndex) {
          emitMediaSegmentReplay(
            subtitleSyncedSegments[targetIndex]?.index ?? targetIndex,
            "seek",
            "segment_seek",
          );
        }
        trackPodcastSegmentNavigation({
          action:
            targetIndex === fromIndex
              ? "replay_start"
              : targetIndex < fromIndex
                ? "sentence_prev"
                : "sentence_next",
          fromIndex,
          toIndex: targetIndex,
          inputMethod: "pointer",
          trigger: "segment_seek",
        });
      }
    },
    [
      audioActions.seekToSegment,
      emitMediaSegmentReplay,
      subtitleSyncedSegments.length,
      trackPodcastSegmentNavigation,
      updateSentenceNavigationAnchorForSegment,
    ],
  );

  const handoffQuickJumpPlaybackIntent = useCallback(
    (shouldResumePlayback: boolean) => {
      pendingInspectorPlaybackIntentRef.current = shouldResumePlayback;
    },
    [],
  );

  const {
    quickJumpActive,
    quickJumpTargets,
    quickJumpIndex,
    setQuickJumpIndex,
    quickJumpInput,
    setQuickJumpInput,
    quickJumpInputRef,
    quickJumpBadges,
    enterQuickJump,
    exitQuickJump,
    runQuickJumpLookup,
  } = useQuickJump({
    playerShellRef,
    activeSegmentIndex: audioState.activeSegmentIndex,
    isPlaying: audioState.isPlaying,
    selectedWord,
    onPause: audioActions.pause,
    onPlay: audioActions.play,
    cancelFocusReplayFlow,
    markPodcastInteraction,
    addToast,
    onLookupWord: handleWordClick,
    onLookupPlaybackIntent: handoffQuickJumpPlaybackIntent,
    onQuickJumpLookup: (event) => {
      trackPodcastControlNow({
        action: "quick_jump_lookup",
        positionSeconds: getCurrentTrackingPositionSeconds(),
        attributes: {
          input_method: event.inputMethod,
          key: event.key,
          keymap_mode: event.key
            ? settings.podcastKeymapMode || "vim"
            : undefined,
          label: event.label,
          target_index: event.targetIndex,
          sentence_index: event.activeSegmentIndex,
          term: event.word,
          key_word: normalizePlayerLookupKeyWord(event.keyWord),
          is_collocation: event.isCollocation,
          sentence_text: event.sentence,
        },
      });
    },
  });

  const jumpToSentence = useCallback(
    (sentenceIndex: number) => {
      markPodcastInteractionRef.current();
      cancelFocusReplayFlow();
      deferCollocationLoadingAfterStudyBasketJump();
      const snapshot = audioSnapshotRef.current;
      const targetSentenceIndex = Math.max(0, sentenceIndex);
      setLastJumpPosition({
        time: snapshot.currentTime || 0,
        segmentIndex: Math.max(0, snapshot.activeSegmentIndex),
      });
      updateSentenceNavigationAnchorForSegment(targetSentenceIndex);
      audioActionsRef.current.seekToSegment(targetSentenceIndex);
      setShowStudySidebarMobile(false);
      wasPlayingBeforeBasketRef.current = false;
    },
    [
      cancelFocusReplayFlow,
      deferCollocationLoadingAfterStudyBasketJump,
      updateSentenceNavigationAnchorForSegment,
    ],
  );

  const returnToLastJumpPosition = useCallback(() => {
    markPodcastInteractionRef.current();
    cancelFocusReplayFlow();
    if (!lastJumpPosition) return;
    deferCollocationLoadingAfterStudyBasketJump();
    if (lastJumpPosition.time > 0) {
      updateSentenceNavigationAnchorForTime(lastJumpPosition.time);
      audioActionsRef.current.seekTo(lastJumpPosition.time);
    } else {
      const targetSegmentIndex = Math.max(0, lastJumpPosition.segmentIndex);
      updateSentenceNavigationAnchorForSegment(targetSegmentIndex);
      audioActionsRef.current.seekToSegment(targetSegmentIndex);
    }
    setLastJumpPosition(null);
    setShowStudySidebarMobile(false);
    wasPlayingBeforeBasketRef.current = false;
  }, [
    cancelFocusReplayFlow,
    deferCollocationLoadingAfterStudyBasketJump,
    lastJumpPosition,
    updateSentenceNavigationAnchorForSegment,
    updateSentenceNavigationAnchorForTime,
  ]);

  const handlePlaybackRateChange = useCallback(
    (rate: number) => {
      markPodcastInteraction();
      audioActions.setPlaybackRate(rate);
      if (sourceType === "podcast") {
        updateSetting("podcastSpeed", rate);
        trackPodcastControlNow({
          action: "playback_rate",
          positionSeconds: getCurrentTrackingPositionSeconds(),
          attributes: {
            input_method: "button",
            rate,
          },
        });
      }
    },
    [
      audioActions,
      getCurrentTrackingPositionSeconds,
      markPodcastInteraction,
      sourceType,
      trackPodcastControlNow,
      updateSetting,
    ],
  );

  const handleRendererTogglePlay = useCallback(() => {
    trackPodcastPlaybackToggle({
      inputMethod: "button",
      trigger: "play_pause_button",
      wasPlaying: audioSnapshotRef.current.isPlaying,
      positionSeconds: getCurrentTrackingPositionSeconds(),
    });
    audioActions.togglePlay();
  }, [
    audioActions,
    getCurrentTrackingPositionSeconds,
    trackPodcastPlaybackToggle,
  ]);

  const handleRendererSkip = useCallback(
    (seconds: number) => {
      const fromPositionSeconds = getCurrentTrackingPositionSeconds();
      const rawToPositionSeconds = fromPositionSeconds + seconds;
      const duration = Math.max(0, audioSnapshotRef.current.duration || 0);
      const toPositionSeconds =
        duration > 0
          ? Math.max(0, Math.min(rawToPositionSeconds, duration))
          : Math.max(0, rawToPositionSeconds);
      const deltaSeconds = toPositionSeconds - fromPositionSeconds;
      emitReplayForBackwardSeek(
        fromPositionSeconds,
        toPositionSeconds,
        "button",
        "skip_button",
      );
      if (Math.abs(deltaSeconds) > 0.001) {
        trackPodcastControlNow({
          action: classifyPodcastSeekAction(deltaSeconds),
          positionSeconds: toPositionSeconds,
          attributes: {
            input_method: "button",
            trigger: "skip_button",
            from_position_seconds: roundAnalyticsSeconds(fromPositionSeconds),
            to_position_seconds: roundAnalyticsSeconds(toPositionSeconds),
            delta_seconds: Math.round(deltaSeconds * 1000) / 1000,
          },
        });
      }
      audioActions.skip(seconds, "user");
    },
    [
      audioActions,
      emitReplayForBackwardSeek,
      getCurrentTrackingPositionSeconds,
      trackPodcastControlNow,
    ],
  );

  const rendererAudioActions = useMemo(
    () => ({
      ...audioActions,
      togglePlay: handleRendererTogglePlay,
      skip: handleRendererSkip,
      seekTo: handleExternalSeekTo,
      seekToSegment: handleExternalSeekToSegment,
      setPlaybackRate: handlePlaybackRateChange,
    }),
    [
      audioActions,
      handleExternalSeekTo,
      handleExternalSeekToSegment,
      handlePlaybackRateChange,
      handleRendererSkip,
      handleRendererTogglePlay,
    ],
  );

  useAssistantPlayback(
    "web:unified-player",
    allowSharedStudy && !loading && !error && playerAudioUrl
      ? JSON.stringify([activityResourceId, playerAudioUrl, trackKey])
      : null,
    {
      observe: () => {
        const audio = audioRef.current;
        return {
          ready: !!audio?.readyState && Number.isFinite(audio.duration),
          playing: !!audio && !audio.paused && !audio.ended,
          position: audio?.currentTime ?? 0,
          duration: audio?.duration ?? 0,
          speed: audio?.playbackRate ?? 1,
        };
      },
      play: audioActions.play,
      pause: audioActions.pause,
      seek: handleExternalSeekTo,
      rate: handlePlaybackRateChange,
      learningLanguage,
      saveWord:
        sourceType === "podcast" && learningLanguage && studyBasketHydrated
          ? (word, segment) => {
              trackLookup({
                word,
                learningLanguage,
                transcriptRevision: selectedRevision,
                sentence: segment.text,
                sentenceIndex: segment.index,
                sourceId: `${segment.source_id}:${segment.index}`,
                startTime: segment.start_sec,
                endTime: segment.end_sec,
                onlyIfMissing: true,
              });
              return true;
            }
          : undefined,
    },
  );

  const toggleRevealUnclearSentence = useCallback((key: string) => {
    setRevealedUnclearKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const playUnclearMark = useCallback(
    (mark: {
      startTime: number;
      markedAtTime?: number;
      sentenceIndex: number;
      sentence?: string;
      playbackRate?: number;
    }) => {
      markPodcastInteractionRef.current();
      cancelFocusReplayFlow();
      deferCollocationLoadingAfterStudyBasketJump();
      const playbackRequest = buildUnclearMarkPlaybackRequest({
        ...mark,
        segments: subtitleSyncedSegments,
      });
      const actions = audioActionsRef.current;
      const snapshot = audioSnapshotRef.current;
      actions.setPlaybackRate(playbackRequest.playbackRate);
      actions.seekTo(playbackRequest.startTime);
      sentenceNavIndexRef.current = playbackRequest.sentenceIndex;
      lastSentenceNavAtRef.current = Date.now();
      if (!snapshot.isPlaying) {
        void actions.play();
      }
      setShowStudySidebarMobile(false);
      wasPlayingBeforeBasketRef.current = false;
    },
    [
      cancelFocusReplayFlow,
      deferCollocationLoadingAfterStudyBasketJump,
      subtitleSyncedSegments,
    ],
  );

  const closeStudySidebarMobile = useCallback((resumePlayback = true) => {
    setShowStudySidebarMobile(false);
    if (resumePlayback && wasPlayingBeforeBasketRef.current) {
      wasPlayingBeforeBasketRef.current = false;
      void audioActionsRef.current.play();
      return;
    }
    wasPlayingBeforeBasketRef.current = false;
  }, []);

  const setStudySidebarDesktopVisible = useCallback((visible: boolean) => {
    setShowStudySidebarDesktop(visible);
    if (visible) {
      setShowStudySidebarMobile(false);
    }
  }, []);

  const openStudySidebarMobile = useCallback(() => {
    cancelFocusReplayFlow();
    setShowStudySidebarDesktop(false);
    setShowStudySidebarMobile((prev) => {
      if (prev) return prev;
      if (audioSnapshotRef.current.isPlaying) {
        wasPlayingBeforeBasketRef.current = true;
        audioActionsRef.current.pause();
      }
      return true;
    });
  }, [cancelFocusReplayFlow]);

  const navigateStudyBasketItem = useCallback(
    (direction: StudyBasketNavigationDirection) => {
      const anchorStudyBasketItemKey = getNearestStudyBasketItemKey({
        activeSegmentIndex: audioState.activeSegmentIndex,
        currentTime: audioState.currentTime,
        lookupItems,
        bookmarkedSentences,
        sortedUnclearMarks,
      });
      const targetKey = getAdjacentStudyBasketItemKey({
        direction,
        selectedStudyBasketItemKey,
        anchorStudyBasketItemKey,
        lookupItems,
        bookmarkedSentences,
        sortedUnclearMarks,
      });
      if (!targetKey) return;

      setStudySidebarDesktopVisible(window.innerWidth >= 1024);
      runStudyBasketSelection(setSelectedStudyBasketItemKey, targetKey, () => {
        const scrollRoot = document.querySelector<HTMLElement>(
          '[data-study-basket-scroll="desktop"]',
        );
        scrollStudyBasketItemIntoView(scrollRoot, targetKey);

        const lookupItem = lookupItems.find(
          (item) => `lookup:${item.key}` === targetKey,
        );
        if (lookupItem) {
          jumpToSentence(lookupItem.sentenceIndex);
          return;
        }

        const bookmarkedSentence = bookmarkedSentences.find(
          (item) => `sentence:${item.key}` === targetKey,
        );
        if (bookmarkedSentence) {
          jumpToSentence(bookmarkedSentence.sentenceIndex);
          return;
        }

        const unclearMark = sortedUnclearMarks.find(
          (item) => `unclear:${item.key}` === targetKey,
        );
        if (!unclearMark) return;
        incrementUnclearMarkJump(unclearMark.key);
        playUnclearMark({
          startTime: unclearMark.startTime,
          markedAtTime: unclearMark.markedAtTime,
          sentenceIndex: unclearMark.sentenceIndex,
          sentence: unclearMark.sentence,
        });
      });
    },
    [
      audioState.activeSegmentIndex,
      audioState.currentTime,
      bookmarkedSentences,
      incrementUnclearMarkJump,
      jumpToSentence,
      lookupItems,
      playUnclearMark,
      selectedStudyBasketItemKey,
      setStudySidebarDesktopVisible,
      sortedUnclearMarks,
    ],
  );

  const revealReplayWindow = useCallback(
    (startTime: number, endTime: number) => {
      if (
        !revealContextOnFinalReplay ||
        transcriptVisibilityRef.current !== "mask"
      ) {
        return;
      }
      const indexes = getReplayWindowSegmentIndexes(subtitleSyncedSegments, {
        startTime,
        endTime,
      });
      setReplayRevealedSegmentIndexes((current) => {
        const next = new Set(current);
        indexes.forEach((index) => next.add(index));
        return next;
      });
    },
    [revealContextOnFinalReplay, subtitleSyncedSegments],
  );

  const handleMarkUnclearAtCurrentSentence = useCallback(
    (trigger?: PodcastBehaviorTrigger) => {
      if (sourceType !== "podcast") return;

      cancelFocusReplayFlow();

      const currentTime = Number(audioState.currentTime || 0);
      const {
        targetSegment: segment,
        anchorTime: markAnchorTime,
        replayWindow,
      } = resolveUnclearMarkReplaySelection(
        subtitleSyncedSegments,
        currentTime,
        DEFAULT_UNCLEAR_MARK_REWIND_SECONDS,
      );

      if (!segment || !replayWindow) {
        addToast("No active subtitle sentence to mark.", "warning");
        return;
      }

      const sentence = getSentenceText(segment).trim() || segment.text || "";
      trackUnclearMark({
        sentence,
        sentenceIndex: segment.index,
        sourceId: buildSourceId(segment.index),
        markedAtTime: markAnchorTime,
        startTime: replayWindow.startTime,
        endTime: replayWindow.endTime,
        autoReplayCountUsed: unclearAutoReplayCount,
      });
      trackPodcastControlNow({
        action: "mark_unclear",
        positionSeconds: markAnchorTime,
        attributes: {
          input_method: trigger?.inputMethod || "button",
          key: trigger?.key,
          keymap_mode: trigger?.key
            ? settings.podcastKeymapMode || "vim"
            : undefined,
          trigger: trigger?.trigger,
          sentence_index: segment.index,
          source_id: buildSourceId(segment.index),
          sentence_text: sentence,
          marked_at_time: roundAnalyticsSeconds(markAnchorTime),
          start_time: roundAnalyticsSeconds(replayWindow.startTime),
          end_time: roundAnalyticsSeconds(replayWindow.endTime),
          auto_replay_count: unclearAutoReplayCount,
        },
      });
      mediaActivity.unclearMarked({
        sourceId: "web:unified-player",
        resource: {
          type: "podcast_episode",
          id: String(contentId || bundle?.id || ""),
          title: bundle?.title,
        },
        sentenceIndex: segment.index,
        sentence,
        startSec: replayWindow.startTime,
        endSec: replayWindow.endTime,
        sourceRef: buildSourceId(segment.index),
        details: {
          markedAtTime: markAnchorTime,
          autoReplayCountUsed: unclearAutoReplayCount,
        },
      });

      if (unclearAutoReplayCount <= 0) {
        cancelFocusReplayFlow();
        return;
      }

      const nextTask = createReplayTask({
        sentenceIndex: segment.index,
        startTime: replayWindow.startTime,
        endTime: replayWindow.endTime,
        loops: unclearAutoReplayCount,
      });
      if (!nextTask) {
        cancelFocusReplayFlow();
        return;
      }

      audioActions.pause();
      clearPendingFocusReplayStart();
      const replayToken = focusReplayStartTokenRef.current + 1;
      focusReplayStartTokenRef.current = replayToken;

      void playFocusReplayCue().then(() => {
        if (focusReplayStartTokenRef.current !== replayToken) return;

        audioActions.seekTo(nextTask.startTime);
        emitMediaSegmentReplay(
          segment.index,
          "programmatic",
          "unclear_mark_start",
        );

        const leadInMs = getFocusReplayLeadInMs(
          0,
          DEFAULT_FOCUS_REPLAY_PAUSE_AFTER_SEEK_MS,
        );
        focusReplayStartTimerRef.current = window.setTimeout(() => {
          focusReplayStartTimerRef.current = null;
          if (focusReplayStartTokenRef.current !== replayToken) return;
          if (nextTask.remainingLoops === 1) {
            revealReplayWindow(nextTask.startTime, nextTask.endTime);
          }
          setFocusReplayTask(nextTask);
          focusReplayGuardUntilMsRef.current = Date.now() + 150;
          void audioActions.play();
        }, leadInMs);
      });
    },
    [
      sourceType,
      subtitleSyncedSegments,
      audioState.currentTime,
      addToast,
      bundle?.id,
      bundle?.title,
      contentId,
      getSentenceText,
      trackUnclearMark,
      buildSourceId,
      unclearAutoReplayCount,
      audioActions,
      cancelFocusReplayFlow,
      clearPendingFocusReplayStart,
      playFocusReplayCue,
      emitMediaSegmentReplay,
      revealReplayWindow,
      trackPodcastControlNow,
      settings.podcastKeymapMode,
    ],
  );

  useEffect(() => {
    if (sourceType !== "podcast") {
      if (focusReplayTask || focusReplayStartTimerRef.current != null) {
        cancelFocusReplayFlow();
      }
      return;
    }
    if (!focusReplayTask) return;

    const current = Number(audioState.currentTime || 0);
    if (isOutsideReplayWindow(focusReplayTask, current)) {
      cancelFocusReplayFlow();
      return;
    }

    const result = tickReplayTask({
      task: focusReplayTask,
      currentTime: current,
      nowMs: Date.now(),
      guardUntilMs: focusReplayGuardUntilMsRef.current,
    });
    focusReplayGuardUntilMsRef.current = result.guardUntilMs;

    if (result.seekTo != null) {
      void playFocusReplayCue();
      audioActions.seekTo(result.seekTo);
      if (result.task?.remainingLoops === 1) {
        revealReplayWindow(focusReplayTask.startTime, focusReplayTask.endTime);
      }
      emitMediaSegmentReplay(
        Math.max(0, focusReplayTask.sentenceIndex),
        "loop",
        "unclear_mark_loop",
      );
      void audioActions.play();
      setFocusReplayTask(result.task);
      return;
    }

    if (result.task !== focusReplayTask) {
      setFocusReplayTask(result.task);
    }
  }, [
    sourceType,
    focusReplayTask,
    audioState.currentTime,
    audioActions,
    audioState.isPlaying,
    cancelFocusReplayFlow,
    playFocusReplayCue,
    emitMediaSegmentReplay,
    revealReplayWindow,
  ]);

  useEffect(() => {
    if (!focusReplayTask) {
      focusReplayPrevPlayingRef.current = audioState.isPlaying;
      return;
    }
    const justPaused =
      focusReplayPrevPlayingRef.current && !audioState.isPlaying;
    focusReplayPrevPlayingRef.current = audioState.isPlaying;
    if (justPaused) {
      cancelFocusReplayFlow();
    }
  }, [focusReplayTask, audioState.isPlaying, cancelFocusReplayFlow]);

  useEffect(() => {
    sentenceNavIndexRef.current = null;
  }, [sourceType, bundle?.id, audiobookOrigin]);

  useEffect(() => {
    if (audioState.activeSegmentIndex < 0) return;
    if (quickJumpActive) return;

    const now = Date.now();
    if (now - lastSentenceNavAtRef.current < 320) return;

    sentenceNavIndexRef.current = audioState.activeSegmentIndex;
  }, [audioState.activeSegmentIndex, quickJumpActive]);

  useEffect(() => {
    lastCollocationRangeKeyRef.current = null;
    lastFocusPrefetchBucketRef.current = null;
  }, [bundle?.id]);

  useEffect(() => {
    if (
      !allowSharedStudy ||
      sourceType !== "podcast" ||
      transcriptVisibility !== "mask" ||
      !audioState.isPlaying
    ) {
      return;
    }
    if (!segments.length || audioState.activeSegmentIndex < 0) return;

    const currentBucket = Math.floor(
      audioState.activeSegmentIndex / FOCUS_FORWARD_PREFETCH_BUCKET_SIZE,
    );
    if (lastFocusPrefetchBucketRef.current === currentBucket) return;
    lastFocusPrefetchBucketRef.current = currentBucket;

    const sentences = getFocusForwardPrefetchSentences({
      segments,
      activeSegmentIndex: audioState.activeSegmentIndex,
    });
    if (!sentences.length) return;

    prefetchCollocations(sentences);
  }, [
    allowSharedStudy,
    sourceType,
    transcriptVisibility,
    audioState.isPlaying,
    audioState.activeSegmentIndex,
    segments,
    prefetchCollocations,
  ]);

  const handleVisibleSegmentRangeChange = useCallback(
    (range: SegmentRange | null) => {
      const nextRange =
        range != null
          ? snapSegmentRangeToVisibilityBuckets(range, segments.length)
          : null;

      startTransition(() => {
        setTranscriptVisibleRange((prev) => {
          if (
            prev?.start === nextRange?.start &&
            prev?.end === nextRange?.end
          ) {
            return prev;
          }
          return nextRange;
        });
      });
    },
    [segments.length],
  );

  // Intensive Podcast demand follows playback only. Reading-style surfaces may
  // still use their viewport because visibility is the actual reading position.
  useEffect(() => {
    if (!allowSharedStudy || !segments.length) return;

    const activeIndex = Math.max(0, audioState.activeSegmentIndex);
    const transcriptMasked =
      sourceType === "podcast" && transcriptVisibility === "mask";
    const ranges = getPlayerCollocationDemandRanges({
      activeSegmentIndex: activeIndex,
      transcriptMasked,
      segmentsLength: segments.length,
      sourceType,
      transcriptVisibleRange,
    });
    const nextRangeKey = `${transcriptMasked ? "playback" : "viewport"}:${ranges
      .map((range) => `${range.start}:${range.end}`)
      .join("|")}`;

    if (lastCollocationRangeKeyRef.current === nextRangeKey) return;
    lastCollocationRangeKeyRef.current = nextRangeKey;

    const sentences = ranges
      .flatMap((range) => segments.slice(range.start, range.end))
      .flatMap((segment) =>
        segment.sentences.length > 0 ? segment.sentences : [segment.text],
      )
      .filter((sentence) => Boolean(sentence && sentence.trim()));

    const uniqueSentences = Array.from(new Set(sentences));

    if (!uniqueSentences.length) return;

    const remainingDelayMs = Math.max(
      getDeferredCollocationLoadDelayMs(
        deferredCollocationLoadUntilMsRef.current,
        Date.now(),
      ),
      transcriptMasked ? FOCUS_COLLOCATION_STABILIZE_MS : 0,
    );

    // A study-basket jump already forces transcript/window updates.
    // Delay collocation refresh briefly so the sidebar can stay responsive right after the jump.
    if (remainingDelayMs > 0) {
      clearDeferredCollocationLoad();
      deferredCollocationLoadTimerRef.current = window.setTimeout(() => {
        deferredCollocationLoadTimerRef.current = null;
        void loadCollocations(uniqueSentences);
      }, remainingDelayMs);
      return;
    }

    clearDeferredCollocationLoad();
    void loadCollocations(uniqueSentences);
  }, [
    allowSharedStudy,
    segments,
    sourceType,
    transcriptVisibility,
    audioState.activeSegmentIndex,
    transcriptVisibleRange,
    clearDeferredCollocationLoad,
    loadCollocations,
  ]);

  // Handle auto-pause/resume on word lookup
  useEffect(() => {
    const prevSelectedWord = prevSelectedWordRef.current;

    if (selectedWord && !prevSelectedWord) {
      // Opening Inspector. Quick Jump already paused playback, so prefer its
      // transferred pre-jump intent over the current audio snapshot.
      wasPlayingRef.current =
        pendingInspectorPlaybackIntentRef.current ?? audioState.isPlaying;
      pendingInspectorPlaybackIntentRef.current = null;
      if (audioState.isPlaying) {
        audioActions.pause();
      }
    } else if (!selectedWord && prevSelectedWord) {
      // Closing Inspector
      if (wasPlayingRef.current) {
        audioActions.play();
      }
      wasPlayingRef.current = false;
      pendingInspectorPlaybackIntentRef.current = null;
    }

    prevSelectedWordRef.current = selectedWord;
  }, [selectedWord, audioState.isPlaying, audioActions]);

  const collocationDisplayLevel = settings.collocationDisplayLevel || "core";
  const getFilteredCollocations = useCallback(
    (sentence: string): Collocation[] =>
      filterCollocationsByLevel(
        (getCollocations(sentence) ?? []).map((item) => ({
          reasoning: item.reasoning,
          text: item.text,
          key_word: item.key_word ?? "",
          start_word_idx: item.start_word_idx,
          end_word_idx: item.end_word_idx,
          difficulty: item.difficulty,
          confidence: item.confidence,
        })),
        collocationDisplayLevel,
      ),
    [collocationDisplayLevel, getCollocations],
  );
  const bookmarkedSentenceKeys = useMemo(
    () => new Set(bookmarkedSentences.map((sentence) => sentence.key)),
    [bookmarkedSentences],
  );

  const handleRendererPodcastMark = useCallback(() => {
    markPodcastInteraction();
    handleMarkUnclearAtCurrentSentence({
      inputMethod: "button",
      trigger: "mark_button",
    });
  }, [handleMarkUnclearAtCurrentSentence, markPodcastInteraction]);

  usePlayerHotkeys({
    sourceType,
    studyActionsEnabled: allowSharedStudy,
    showHotkeyHelp,
    setShowHotkeyHelp,
    selectedWord,
    closeInspector,
    quickJumpActive,
    quickJumpTargets,
    quickJumpIndex,
    setQuickJumpIndex,
    quickJumpInputRef,
    setQuickJumpInput,
    runQuickJumpLookup,
    exitQuickJump,
    enterQuickJump,
    keymapMode: settings.podcastKeymapMode || "vim",
    handleMarkUnclearAtCurrentSentence,
    handleSaveCurrentSentence,
    handleClipCurrentMoment,
    markPodcastInteraction,
    adjustSubtitleOffset,
    subtitleOffsetStepSeconds: SUBTITLE_OFFSET_STEP_SECONDS,
    resetSubtitleOffset,
    cancelFocusReplayFlow,
    currentTime: audioState.currentTime,
    isPlaying: audioState.isPlaying,
    playbackRate: audioState.playbackRate,
    onPlaybackRateChange: handlePlaybackRateChange,
    onToggleSegmentLoop: audioActions.toggleSegmentLoop,
    onReturnToPlaying: () => transcriptControlsRef.current?.returnToPlaying(),
    onKeyboardSeek: (event) => {
      updateSentenceNavigationAnchorForTime(event.toPositionSeconds);
      if (sentenceNavIndexRef.current != null) {
        transcriptControlsRef.current?.followSegment(
          sentenceNavIndexRef.current,
        );
      }
      emitReplayForBackwardSeek(
        event.fromPositionSeconds,
        event.toPositionSeconds,
        "keyboard",
        event.key,
      );
      trackKeyboardSeek({
        action: classifyPodcastSeekAction(event.deltaSeconds),
        key: event.key,
        fromPositionSeconds: event.fromPositionSeconds,
        toPositionSeconds: event.toPositionSeconds,
        deltaSeconds: event.deltaSeconds,
      });
    },
    onPlaybackToggleHotkey: (event) => {
      trackPodcastPlaybackToggle({
        inputMethod: "keyboard",
        key: event.key,
        wasPlaying: event.wasPlaying,
        positionSeconds: event.positionSeconds,
      });
    },
    onSubtitleOffsetHotkey: (event) => {
      trackPodcastControlNow({
        action: "subtitle_offset",
        positionSeconds: event.positionSeconds,
        attributes: {
          input_method: "keyboard",
          key: event.key,
          keymap_mode: settings.podcastKeymapMode || "vim",
          delta_seconds: event.deltaSeconds,
        },
      });
    },
    audioActions,
    navigateStudyBasketItem,
    seekNextSentence,
    seekPrevSentence,
  });

  if (loading || error) {
    return (
      <PlayerEntryState
        sourceType={sourceType}
        loading={loading}
        error={error}
        onRetry={error && bundleRetryable ? retryBundleLoad : undefined}
      />
    );
  }

  const feedTitle =
    typeof bundle?.metadata?.feed_title === "string"
      ? bundle.metadata.feed_title
      : null;
  const podcastArtworkEpisodeId = Number(
    bundle?.metadata?.episode_id || contentId || bundle?.id || 0,
  );
  const podcastArtworkUrl =
    sourceType === "podcast"
      ? (podcastArtworkPreview ??
        resolveLargeCoverImageUrl({
          image_url:
            Number.isFinite(podcastArtworkEpisodeId) &&
            podcastArtworkEpisodeId > 0
              ? `/api/podcast/episode/${podcastArtworkEpisodeId}/artwork?variant=thumb`
              : typeof bundle?.metadata?.image_url === "string"
                ? bundle.metadata.image_url
                : undefined,
          artwork_url:
            typeof bundle?.metadata?.artwork_url === "string"
              ? bundle.metadata.artwork_url
              : undefined,
          cover_url:
            typeof bundle?.metadata?.cover_url === "string"
              ? bundle.metadata.cover_url
              : undefined,
          thumbnail_url: bundle?.thumbnail_url,
        }))
      : undefined;

  return (
    <div className="relative h-safe-viewport-titlebar flex flex-col overflow-hidden overscroll-none bg-surface-canvas">
      {sourceType === "audiobook" && audiobookProgressRecord?.conflict ? (
        <div
          role="alert"
          className="shrink-0 border-b border-status-warning-fg/40 bg-status-warning-fg/10 px-4 py-3"
        >
          <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">
                {t("content:audiobook.progressConflictTitle")}
              </p>
              <p className="text-xs text-text-secondary">
                {t("content:audiobook.progressConflictDescription")}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void chooseAudiobookProgressConflict("device")}
              className="min-h-11 rounded-xl bg-action-primary-bg px-3 text-sm font-semibold text-text-inverse"
            >
              {t("content:audiobook.useDevicePosition", {
                position: formatProgressTime(
                  audiobookProgressRecord.positionSeconds,
                ),
              })}
            </button>
            <button
              type="button"
              onClick={() => void chooseAudiobookProgressConflict("server")}
              className="min-h-11 rounded-xl border border-border-default px-3 text-sm font-semibold"
            >
              {t("content:audiobook.useSyncedPosition", {
                position: formatProgressTime(
                  audiobookProgressRecord.conflict.server.positionSeconds,
                ),
              })}
            </button>
          </div>
        </div>
      ) : null}
      {sourceType === "podcast" ? (
        <PodcastIntensiveHeader
          title={bundle?.title || t("player:status.audioPlayer")}
          feedTitle={feedTitle || t("podcast:title")}
          artworkUrl={podcastArtworkUrl}
          menuOpen={showSessionSettings}
          transcriptVisibility={transcriptVisibility}
          onBack={() => navigate(-1)}
          onToggleMenu={() => setShowSessionSettings((prev) => !prev)}
          onCloseMenu={() => setShowSessionSettings(false)}
          onOpenShortcutMap={() => setShowHotkeyHelp(true)}
          onTranscriptVisibilityChange={handleTranscriptVisibilityChange}
          replayEnabled={unclearAutoReplayCount > 0}
          replayCount={unclearAutoReplayCount || lastEnabledReplayCount}
          revealContextOnFinalReplay={revealContextOnFinalReplay}
          subtitleOffsetLabel={formatSubtitleOffset(subtitleOffsetSeconds)}
          onAlignSubtitles={
            transcriptAlignment.available ? alignSubtitles : undefined
          }
          alignmentBusy={transcriptAlignment.busy}
          keymapMode={settings.podcastKeymapMode || "vim"}
          onSetReplayEnabled={(enabled) => {
            cancelFocusReplayFlow();
            if (!enabled && unclearAutoReplayCount > 0) {
              setLastEnabledReplayCount(unclearAutoReplayCount);
            }
            updateSetting(
              "unclearMarkAutoReplayCount",
              enabled ? lastEnabledReplayCount : 0,
            );
          }}
          onSetReplayCount={(count) => {
            cancelFocusReplayFlow();
            setLastEnabledReplayCount(count);
            updateSetting("unclearMarkAutoReplayCount", count);
          }}
          onSetRevealContextOnFinalReplay={(enabled) =>
            updateSetting("unclearMarkRevealContextOnFinalReplay", enabled)
          }
          onAdjustSubtitleOffset={adjustSubtitleOffset}
          onResetSubtitleOffset={resetSubtitleOffset}
          onSetKeymapMode={(mode) => updateSetting("podcastKeymapMode", mode)}
        />
      ) : (
        <AudiobookPlayerHeader
          backLabel={t("player:actions.goBack")}
          onBack={() => navigate(-1)}
        >
          <div className="flex-1 min-w-0">
            <h1 className="text-base sm:text-lg font-medium text-text-primary truncate">
              {bundle?.title || t("player:status.audioPlayer")}
            </h1>
          </div>
          {transcriptChoices ? (
            <AudiobookTranscriptPicker model={transcriptChoices} />
          ) : null}
          <div className="hidden sm:block text-xs font-mono text-text-muted uppercase tracking-wider px-2 py-1 bg-surface-card rounded border border-border">
            {t("player:status.audiobook")}
          </div>
        </AudiobookPlayerHeader>
      )}
      {restrictionError ? (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-border-default px-4 py-2 text-sm text-text-muted"
        >
          <span>{restrictionError}</span>
          {bundleRetryable ? (
            <RetryIconButton
              label={t("player:actions.tryAgain")}
              onClick={retryBundleLoad}
            />
          ) : null}
        </div>
      ) : null}

      {sourceType !== "podcast" && subtitleSyncedSegments.length > 0 ? (
        <PlayerToolbar
          sourceType={sourceType}
          focusListening={false}
          onSetFocusListening={() => undefined}
          subtitleOffsetLabel={formatSubtitleOffset(subtitleOffsetSeconds)}
          subtitleOffsetStepSeconds={SUBTITLE_OFFSET_STEP_SECONDS}
          onAdjustSubtitleOffset={adjustSubtitleOffset}
          onResetSubtitleOffset={resetSubtitleOffset}
          showSessionSettings={showSessionSettings}
          onToggleSessionSettings={() =>
            setShowSessionSettings((prev) => !prev)
          }
          showHotkeyHelp={showHotkeyHelp}
          onToggleHotkeyHelp={() => setShowHotkeyHelp((prev) => !prev)}
          keymapMode={settings.podcastKeymapMode || "vim"}
          onSetKeymapMode={(mode) => updateSetting("podcastKeymapMode", mode)}
        />
      ) : null}

      {/* Content with optional sidebar */}
      <div ref={playerShellRef} className="flex-1 flex min-h-0 relative">
        {/* Main content */}
        <main className="flex-1 flex flex-col min-h-0">
          {bundle && (
            <AudioPlayerUI
              bundle={bundle}
              highlightSet={globalWordbookWordSet}
              studyWordSet={mergedStudyHighlights.wordSet}
              studyPhraseSet={mergedStudyHighlights.phraseSet}
              wordbookPhraseSet={globalWordbookPhraseSet}
              knownWords={sessionKnownWords}
              showHighlights={Boolean(learningLanguage)}
              getCollocations={
                allowSharedStudy ? getFilteredCollocations : undefined
              }
              onWordClick={learningLanguage ? handleWordClick : undefined}
              transcriptVisibility={
                sourceType === "podcast" ? transcriptVisibility : "show"
              }
              replayRevealedSegmentIndexes={replayRevealedSegmentIndexes}
              manuallyRevealedSegmentIndexes={manuallyRevealedSegmentIndexes}
              onMaskedPeek={
                sourceType === "podcast" ? handleTranscriptReveal : undefined
              }
              transcriptControlsRef={transcriptControlsRef}
              showPodcastIntensiveControls={sourceType === "podcast"}
              podcastKeymapMode={settings.podcastKeymapMode || "vim"}
              podcastUnclearCount={sortedUnclearMarks.length}
              onPodcastMark={
                allowSharedStudy && sourceType === "podcast"
                  ? handleRendererPodcastMark
                  : undefined
              }
              onVisibleSegmentRangeChange={handleVisibleSegmentRangeChange}
              segments={subtitleSyncedSegments}
              subtitleOffsetSeconds={subtitleOffsetSeconds}
              bookmarkedSentenceKeys={bookmarkedSentenceKeys}
              getSentenceKey={getSentenceKey}
              onToggleSentenceBookmark={
                allowSharedStudy ? handleToggleSentenceBookmark : undefined
              }
              state={audioState}
              actions={rendererAudioActions}
              audioRecovery={
                recoverPodcastAudioSeparately
                  ? {
                      onRetry:
                        sourceAudioRecoveryMessage ||
                        mediaError === "source_unavailable"
                          ? retryPodcastAudio
                          : mediaError
                            ? audioActions.retry
                            : undefined,
                    }
                  : undefined
              }
              isCurrentMomentClipped={isCurrentMomentClipped}
              clippedSegmentIndexes={clippedSegmentIndexes}
              onClipCurrentMoment={
                sourceType === "podcast" && podcastClipAvailable
                  ? handleClipCurrentMoment
                  : undefined
              }
            />
          )}
        </main>

        {allowSharedStudy && (
          <StudyBasketPanel
            key={studyBasketViewKey}
            presentationKey={studyBasketViewKey}
            presentationReady={studyBasketHydrated}
            showStudySidebarDesktop={showStudySidebarDesktop}
            showStudySidebarMobile={showStudySidebarMobile}
            openStudySidebarMobile={openStudySidebarMobile}
            setShowStudySidebarDesktop={setStudySidebarDesktopVisible}
            closeStudySidebarMobile={closeStudySidebarMobile}
            lastJumpPosition={lastJumpPosition}
            returnToLastJumpPosition={returnToLastJumpPosition}
            lookupItems={lookupItems}
            removeLookupItem={removeLookupItem}
            bookmarkedSentences={bookmarkedSentences}
            removeBookmarkedSentence={removeBookmarkedSentence}
            sortedUnclearMarks={sortedUnclearMarks}
            focusTranscriptRevealOnDemand={focusTranscriptRevealOnDemand}
            revealedUnclearKeys={revealedUnclearKeys}
            playUnclearMark={playUnclearMark}
            incrementUnclearMarkJump={incrementUnclearMarkJump}
            removeUnclearMark={removeUnclearMark}
            toggleRevealUnclearSentence={toggleRevealUnclearSentence}
            jumpToSentence={jumpToSentence}
            defaultUnclearMarkRewindSeconds={
              DEFAULT_UNCLEAR_MARK_REWIND_SECONDS
            }
            showPodcastReviewAction={false}
            podcastReviewActionSlot={basketClipPlan}
            podcastClipTrigger={basketClipTrigger}
            selectedStudyBasketItemKey={selectedStudyBasketItemKey}
            selectStudyBasketItem={setSelectedStudyBasketItemKey}
            activeSegmentIndex={audioState.activeSegmentIndex}
            currentTime={audioState.currentTime}
          />
        )}

        <QuickJumpOverlay
          quickJumpActive={quickJumpActive}
          quickJumpBadges={quickJumpBadges}
          quickJumpInput={quickJumpInput}
          selectedWord={selectedWord}
        />

        {/* Word Inspector */}
        {selectedWord && (
          <WordInspector
            selectedWord={selectedWord}
            isInspecting={isInspecting}
            onRetryDictionary={retryDictionary}
            inspectorData={inspectorData}
            autoPronounce={
              settings.autoPronounce && automaticLookupAudioAllowed
            }
            onPronunciationStarted={markPodcastInteraction}
            onLookupInteraction={recordLookupInteraction}
            onMarkAsKnown={handleMarkWordAsKnown}
            onAddToReview={addLookupTermToReview}
            onLookupTerm={(term, origin) =>
              handleWordClick(
                term,
                currentSentenceContext || "",
                term,
                activitySelectedLookup?.sentenceIndex,
                origin,
              )
            }
            currentSentenceContext={currentSentenceContext}
            contextExplanation={contextExplanation}
            isExplaining={isExplaining}
            currentStyle={explainStyle}
            onExplainStyle={changeExplainStyle}
            onClose={closeInspector}
            onUserActivity={markPodcastInteraction}
            contextualLookupSessionKey={contextualLookupSession?.key}
            conversation={contextualLookupSession ? conversation : undefined}
          />
        )}

        <HotkeyHelpModal
          studyActionsEnabled={allowSharedStudy}
          showHotkeyHelp={showHotkeyHelp}
          setShowHotkeyHelp={setShowHotkeyHelp}
          keymapMode={
            (settings.podcastKeymapMode || "vim") as "vim" | "standard"
          }
        />
      </div>
    </div>
  );
}
