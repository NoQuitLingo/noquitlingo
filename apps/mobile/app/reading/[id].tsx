import {
  ActivityIndicator,
  View,
  Text,
  TouchableOpacity,
  InteractionManager,
} from "react-native";
import {
  useFocusEffect,
  useLocalSearchParams,
  Stack,
  useRouter,
} from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  useArticleReader,
  useCollocationLoader,
  createCollocationLevelFilter,
  buildEnrichedEpubToc,
  buildReadingTocProgressBySourceId,
  countNavigableEpubTocItems,
  getAdjacentNavigableEpubTocItems,
  type Collocation,
  type EpubTocItem,
  type LookupOrigin,
  type ReviewActivityItem,
} from "@lumoralingo/shared";
import {
  createReadingActivityContribution,
  reviewActivity,
  selectLatestReadingLookupHistory,
} from "@lumoralingo/shared/current-activity";
import {
  recordMobileReadingAssistanceActivity,
  recordMobileReadingLookupActivity,
} from "../../src/currentActivity/mobileReadingActivity";
import useWordExplainer from "../../src/hooks/useWordExplainer";
import type { LookupLoggedPayload } from "../../src/hooks/useWordExplainer";
import {
  lexicalMasteryApi,
  apiDelete,
  apiGet,
  apiPost,
  authService,
  readingReviewApi,
  readingApi,
  type ReadingReviewTarget,
} from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import { extractCustomWordbookHighlights } from "../../src/utils/customWordbook";
import { DictionaryModal } from "../../src/components/DictionaryModal";
import { SentenceInspectorModal } from "../../src/components/SentenceInspectorModal";
import ImageLightbox from "../../src/components/ImageLightbox";
import { showNativeAlert } from "../../src/components/ui/nativeDialog";
import { trackEvent, trackScreenView } from "../../src/utils/analyticsTracker";
import { getApiBaseUrl } from "../../src/lib/platform-init";
import { mobileStorage } from "../../src/lib/mmkvStorage";
import { primeAuthenticatedSseHeaderFromToken } from "../../src/lib/sseAuthCache";
import { useEffectiveHighlightSets } from "../../src/lib/activeWordbookSnapshot";
import { TtsPlaybackSession } from "../../src/utils/ttsAudio";
import {
  useRef,
  useState,
  useEffect,
  useCallback,
  useMemo,
  startTransition,
} from "react";
import { ChevronLeft, ListChecks } from "lucide-react-native";
import {
  attachLookupId,
  createReadingSentenceIndexResolver,
  filterOutMasteredLookupItems,
  getMasteredLookupTexts,
  getReadingLookupLogScope,
  mapReadingLookupLogsToItems,
  removeKnownLookupItems,
  shouldFetchNextLookupLogPage,
  type ReadingLookupItem,
  type ReadingLookupLogItem,
  upsertLookupItem,
} from "../../src/features/reading/lookupItems";
import {
  addReadingReviewSignal,
  removeReadingReviewSignal,
  replaceReadingReviewSignal,
  reviewSignalsToLookupItems,
  type ReadingReviewSignalMap,
} from "../../src/features/reading/readingReviewSignals";
import {
  buildInitialReadingCollocationEntries,
  getReadingArticleSentences,
  getReadingCollocationCacheScopeKey,
  isReadingCollocationBootstrapEligible,
  READING_COLLOCATION_BOOTSTRAP_PREVIEW_KEY,
  resolveReadingCollocationBootstrapEnabled,
} from "../../src/features/reading/collocationBootstrap";
import {
  getReadingReviewHighlightNavigationTarget,
  getReadingReviewHighlightSentenceIndexes,
  getReadingReviewResumeSentenceIndex,
  getReadingReviewTargetAgenda,
  getReadingReviewTargetStudySets,
  jumpToReadingReviewSentence,
} from "../../src/features/reading/readingReviewNavigation";
import { buildReadingRenderArticle } from "../../src/features/reading/renderArticle";
import {
  addSuppressedReadingHighlight,
  buildVisibleReadingHighlightSet,
} from "../../src/features/reading/readingHighlights";
import {
  buildMarkerModeLookupInput,
  getNextReadingMarkerTapMode,
  openReadingDictionaryTap,
  resolveMarkerModeSentenceIndex,
  shouldOpenDictionaryForReadingTap,
} from "../../src/features/reading/markerMode";
import {
  buildReadingArticleRoute,
  getNextReadingContentReviewRoute,
  shouldUsePinnedReadingRendererForRoute,
} from "../../src/features/reading/readingEntryRoute";
import {
  formatLookupButtonLabel,
  getReadingDisplayFilename,
  getReadingLookupTriggerStyle,
} from "../../src/features/reading/readingHeader";
import { resolveReadingSentenceStudySourceId } from "../../src/features/reading/readingSentenceStudy";
import {
  canStartReaderCollocationLoading,
  getInitialReaderCollocationSentences,
  getReaderCollocationPrefetchSentences,
  getReaderInitialRestoreDecision,
  getReaderLoadRestorePlan,
  getReaderRichSentenceWindow,
  getResumeAnchor,
  scheduleReaderRestoreSettled,
  shouldSuppressAnchorReportForRestore,
  shouldSuppressReaderProgressReport,
  type ReaderRestorePhase,
} from "../../src/features/reading/resume";
import { normalizeArticleNodes } from "../../src/features/reading/native/normalizeArticleNodes";
import {
  NativeReadingRenderer,
  type NativeReadingRendererHandle,
} from "../../src/features/reading/native/NativeReadingRenderer";
import { NativePinnedReadingRenderer } from "../../src/features/reading/native/NativePinnedReadingRenderer";
import { broadcastReadingMarkerHighlightRemoval } from "../../src/features/reading/native/NativeSentence";
import type {
  NativeReadingNode,
  ReadingScrollDirection,
  SentenceIndexRange,
} from "../../src/features/reading/native/types";
import { MobileReadingToolbar } from "../../src/features/reading/native/MobileReadingToolbar";
import { MobileReadingLoadState } from "../../src/features/reading/native/MobileReadingLoadState";
import {
  NativePageReadingRenderer,
  type NativePageReadingRendererHandle,
  type VisiblePageProgressEvent,
} from "../../src/features/reading/native/NativePageReadingRenderer";
import {
  flushReadingOnBlur,
  reportReadingAnchor,
  settleReadingRestore,
} from "../../src/features/reading/readingProgressReporting";
import { getMobileReaderChromeState } from "../../src/features/reading/native/readerMode";
import { ReadingLookupSheet } from "../../src/features/reading/native/ReadingLookupSheet";
import { ReadingReviewSheet } from "../../src/features/reading/native/ReadingReviewSheet";
import { ReadingReviewHighlightNavigation } from "../../src/features/reading/native/ReadingReviewHighlightNavigation";
import { ReadingCollocationDiagnostics } from "../../src/features/reading/native/ReadingCollocationDiagnostics";
import {
  ReadingTocSheet,
  type ReadingTocProgress,
} from "../../src/features/reading/native/ReadingTocSheet";
import { mobileRoutes } from "../../src/navigation/routes";
import { nativeWindFallbacks } from "../../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../../src/styles/surfaces";
import { colorTokens } from "../../src/styles/tokens";
import { useFocusedActivitySource } from "../../src/currentActivity/useFocusedActivitySource";
import { useMobileReviewActivityTracker } from "../../src/features/review/hooks/useMobileReviewActivityTracker";
import { buildArticleReviewActivityItem } from "../../src/features/reading/articleReviewActivity";

type InteractionHandle = {
  cancel?: () => void;
};

const RICH_WINDOW_SETTLE_DELAY_MS = 220;
const CRITICAL_COLLOCATION_BEFORE = 16;
const CRITICAL_COLLOCATION_AFTER = 32;
const LOOKAHEAD_BEFORE_DOWN = 3;
const LOOKAHEAD_AFTER_DOWN = 12;
const LOOKAHEAD_BEFORE_UP = 12;
const LOOKAHEAD_AFTER_UP = 3;
const PRIMARY_COLLOCATION_BEFORE_DOWN = 3;
const PRIMARY_COLLOCATION_AFTER_DOWN = 6;
const PRIMARY_COLLOCATION_BEFORE_UP = 6;
const PRIMARY_COLLOCATION_AFTER_UP = 3;
const ANCHOR_COLLOCATION_BEFORE = 8;
const ANCHOR_COLLOCATION_AFTER = 15;
const NEAR_ANCHOR_COLLOCATION_BEFORE = 2;
const NEAR_ANCHOR_COLLOCATION_AFTER = 8;
const READER_COLLOCATION_WINDOW_FLUSH_DELAY_MS = 180;
const READING_TOC_UNITS_LIMIT = 500;
const READING_COLLOCATION_DIAGNOSTICS_ENABLED =
  process.env.EXPO_PUBLIC_READING_COLLOCATION_DIAGNOSTICS === "true";
// Freeze the A/B choice for this JS process. Saving the opposite value below
// cannot alter an already-running reader; a full app restart is intentional.
const READING_COLLOCATION_BOOTSTRAP_PREVIEW_MODE =
  READING_COLLOCATION_DIAGNOSTICS_ENABLED
    ? mobileStorage.getItem(READING_COLLOCATION_BOOTSTRAP_PREVIEW_KEY)
    : null;

type PendingReaderCollocationWindow = {
  articleSourceId: string;
  direction: ReadingScrollDirection;
  firstIndex: number;
  lastIndex: number;
};

type ReadingUnitProgressItem = {
  index?: number | null;
  title?: string | null;
  source_id?: string | null;
  status?: "not_started" | "in_progress" | "completed" | null;
  sentence_count?: number | null;
  progress_total?: number | null;
  content_progress?: {
    current_index?: number | null;
    total?: number | null;
  } | null;
  reading_progress?: {
    current_index?: number | null;
    total?: number | null;
  } | null;
};

type ReadingTocUnitItem = ReadingUnitProgressItem & {
  title: string;
};

const buildSentenceRangeAroundIndex = (
  sentenceIndex: number | null | undefined,
  sentenceCount: number,
  before: number,
  after: number,
): SentenceIndexRange | null => {
  if (
    typeof sentenceIndex !== "number" ||
    !Number.isFinite(sentenceIndex) ||
    sentenceCount <= 0
  ) {
    return null;
  }

  const anchor = Math.min(
    Math.max(Math.floor(sentenceIndex), 0),
    sentenceCount - 1,
  );
  return {
    startIndex: Math.max(0, anchor - before),
    endIndex: Math.min(sentenceCount - 1, anchor + after),
  };
};

const getSentencesForNodeRange = (
  nodes: NativeReadingNode[],
  startIndex: number,
  endIndex: number,
): string[] => {
  if (!nodes.length) {
    return [];
  }

  const start = Math.max(0, Math.floor(startIndex));
  const end = Math.min(nodes.length - 1, Math.floor(endIndex));
  if (start > end) {
    return [];
  }

  const sentences: string[] = [];
  for (let index = start; index <= end; index += 1) {
    const node = nodes[index];
    if (node?.kind === "paragraph") {
      sentences.push(...node.sentences);
    }
  }
  return sentences;
};

const getPrioritizedSentencesAroundIndex = (
  sentences: string[],
  sentenceIndex: number | null | undefined,
  before: number,
  after: number,
): string[] => {
  if (
    !sentences.length ||
    typeof sentenceIndex !== "number" ||
    !Number.isFinite(sentenceIndex)
  ) {
    return [];
  }

  const anchor = Math.min(
    Math.max(Math.floor(sentenceIndex), 0),
    sentences.length - 1,
  );
  const forward = sentences.slice(
    anchor,
    Math.min(sentences.length, anchor + after + 1),
  );
  const backward = sentences.slice(Math.max(0, anchor - before), anchor);
  return [...forward, ...backward];
};

const areLookupItemsEqual = (
  left: ReadingLookupItem[],
  right: ReadingLookupItem[],
): boolean => {
  if (left.length !== right.length) {
    return false;
  }

  return left.every((item, index) => {
    const next = right[index];
    return (
      item.key === next.key &&
      item.id === next.id &&
      item.text === next.text &&
      item.sentenceIndex === next.sentenceIndex &&
      item.sourceId === next.sourceId &&
      item.createdAt === next.createdAt &&
      item.lastLookedUpAt === next.lastLookedUpAt &&
      item.count === next.count &&
      item.isMastered === next.isMastered
    );
  });
};

const areStringSetsEqual = (left: Set<string>, right: Set<string>): boolean => {
  if (left.size !== right.size) {
    return false;
  }
  for (const value of left) {
    if (!right.has(value)) {
      return false;
    }
  }
  return true;
};

function ReadingScreen() {
  const {
    id,
    review_item_id,
    review_mode,
    resume,
    resume_nonce,
    renderer,
    source_title,
  } = useLocalSearchParams<{
    id: string;
    review_item_id?: string;
    review_mode?: string;
    resume?: string;
    resume_nonce?: string;
    renderer?: string;
    source_title?: string;
  }>();
  const router = useRouter();
  const isContentReviewMode =
    review_mode === "content_review" && Boolean(review_item_id);
  const reviewItemId = review_item_id ? Number(review_item_id) : null;

  useEffect(() => {
    if (!id) return;
    trackScreenView("reading_detail", { content_id: id });
  }, [id]);

  const readingCollocationBootstrapEligible =
    isReadingCollocationBootstrapEligible(id || "");
  const readingCollocationBootstrapEnabled =
    readingCollocationBootstrapEligible &&
    resolveReadingCollocationBootstrapEnabled({
      isReviewMode: isContentReviewMode,
      previewDiagnosticsEnabled: READING_COLLOCATION_DIAGNOSTICS_ENABLED,
      storedPreviewMode: READING_COLLOCATION_BOOTSTRAP_PREVIEW_MODE,
    });

  // Hooks
  const { article, isLoading, isFetching, error, errorCode, tracker, refetch } =
    useArticleReader(id, {
      trackingOwner: isContentReviewMode ? "review" : "reading",
      includeCollocationBootstrap: readingCollocationBootstrapEnabled,
    });
  const allSentences = useMemo(
    () => getReadingArticleSentences(article),
    [article],
  );
  const initialCollocationEntries = useMemo(
    () => buildInitialReadingCollocationEntries(article, allSentences),
    [allSentences, article],
  );
  const articleSourceId = useMemo(() => {
    if (article?.source_id) {
      return article.source_id;
    }
    return id || "";
  }, [article?.source_id, id]);
  const collocationCacheScopeKey = useMemo(
    () =>
      getReadingCollocationCacheScopeKey(
        article,
        readingCollocationBootstrapEnabled,
      ),
    [article, readingCollocationBootstrapEnabled],
  );
  const {
    onPageView: trackPageView,
    onSentenceView: trackSentenceView,
    setProgressSuppressed: setTrackerProgressSuppressed,
    onWordClick: trackWordClick,
    onInteraction: trackDictionaryInteraction,
    setContentSource: setTrackerContentSource,
    flushProgress,
    flushActivity,
  } = tracker;

  const autoPronounce = useSettingsStore((state) => state.autoPronounce);
  const markerModePrefetchExplanation = useSettingsStore(
    (state) => state.markerModePrefetchExplanation,
  );
  const collocationDisplayLevel = useSettingsStore(
    (state) => state.collocationDisplayLevel || "core",
  );
  const highlightState = useEffectiveHighlightSets();
  const activeWordbookPhraseSet = highlightState.wordbookPhraseSet;
  const {
    collocationStore,
    loadCollocations,
    prefetchCollocations,
    diagnostics: collocationLoaderDiagnostics,
  } = useCollocationLoader({
    enabled: !!article,
    prefetchAhead: 24,
    publishBatchSize: 5,
    publishCacheVersion: false,
    publishLoading: false,
    initialEntries: initialCollocationEntries,
    cacheScopeKey: collocationCacheScopeKey,
    publishDiagnostics: READING_COLLOCATION_DIAGNOSTICS_ENABLED,
  });
  const readingSentenceStudySourceId = useMemo(
    () => resolveReadingSentenceStudySourceId(article, id),
    [article, id],
  );

  // State
  const [showHighlights, setShowHighlights] = useState(true);
  const [markerModeEnabled, setMarkerModeEnabled] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [lookupVisible, setLookupVisible] = useState(false);
  const [tocVisible, setTocVisible] = useState(false);
  const [lookupItems, setLookupItems] = useState<ReadingLookupItem[]>([]);
  const [renderLookupItems, setRenderLookupItems] = useState<
    ReadingLookupItem[]
  >([]);
  const [masteredLookupTexts, setMasteredLookupTexts] = useState<Set<string>>(
    () => new Set(),
  );
  const [lookupLoadFailed, setLookupLoadFailed] = useState(false);
  const [lookupLoadedSourceId, setLookupLoadedSourceId] = useState("");
  const [reviewSessionId, setReviewSessionId] = useState<number | null>(null);
  const [reviewActivityItem, setReviewActivityItem] =
    useState<ReviewActivityItem | null>(null);
  const [isReviewSessionLoading, setIsReviewSessionLoading] = useState(false);
  const [isReviewSubmitting, setIsReviewSubmitting] = useState(false);
  const [pendingReviewSignalWrites, setPendingReviewSignalWrites] = useState(0);
  const [reviewSignals, setReviewSignals] = useState<ReadingReviewSignalMap>(
    {},
  );
  const [reviewResumeSentenceIndex, setReviewResumeSentenceIndex] = useState<
    number | null
  >(null);
  const [reviewHighlightCursor, setReviewHighlightCursor] = useState<
    number | null
  >(null);
  const [reviewEvidenceSentenceIndexes, setReviewEvidenceSentenceIndexes] =
    useState<number[] | null>(null);
  const [reviewTargets, setReviewTargets] = useState<ReadingReviewTarget[]>([]);
  const [reviewSheetVisible, setReviewSheetVisible] = useState(false);
  const [suppressedLookupTexts, setSuppressedLookupTexts] = useState<string[]>(
    [],
  );
  const [tocProgressBySourceId, setTocProgressBySourceId] = useState<
    Record<string, ReadingTocProgress>
  >({});
  const [tocUnits, setTocUnits] = useState<ReadingTocUnitItem[]>([]);
  const [accessToken, setAccessToken] = useState("");
  const [visibleSentenceIndex, setVisibleSentenceIndex] = useState<
    number | null
  >(null);
  const visibleSentenceIndexRef = useRef<number | null>(null);
  const readingReviewContextSequenceRef = useRef(0);
  const readingReviewExitedSessionRef = useRef<string | null>(null);
  visibleSentenceIndexRef.current = visibleSentenceIndex;
  const [richWindowAnchorIndex, setRichWindowAnchorIndex] = useState<
    number | null
  >(null);
  const [interactiveSentenceAnchorIndex, setInteractiveSentenceAnchorIndex] =
    useState<number | null>(null);
  const [criticalSentenceRange, setCriticalSentenceRange] =
    useState<SentenceIndexRange | null>(null);
  const [isRichWindowExpanded, setIsRichWindowExpanded] = useState(false);
  const [isReaderScrolling, setIsReaderScrolling] = useState(false);
  const [isReaderFocused, setIsReaderFocused] = useState(false);
  const {
    recordInteraction: recordArticleReviewInteraction,
    stop: stopArticleReviewActivity,
  } = useMobileReviewActivityTracker({
    item: reviewActivityItem,
    enabled:
      isReaderFocused &&
      isContentReviewMode &&
      reviewActivityItem?.reviewItemId === String(reviewItemId),
  });
  const [restorePhase, setRestorePhaseState] =
    useState<ReaderRestorePhase>("idle");
  const [articleFetchSettledSourceId, setArticleFetchSettledSourceId] =
    useState("");
  const effectiveMarkerModeEnabled = !isContentReviewMode && markerModeEnabled;

  const returnToReadingReview = useCallback(async () => {
    if (isContentReviewMode) {
      const contextSessionId =
        reviewSessionId === null ? null : String(reviewSessionId);
      await stopArticleReviewActivity("route_exit");
      if (
        contextSessionId &&
        readingReviewExitedSessionRef.current !== contextSessionId
      ) {
        readingReviewExitedSessionRef.current = contextSessionId;
        reviewActivity.sessionExited({
          sourceId: "mobile:reading-review",
          reviewSessionId: contextSessionId,
          reviewMode: "reading",
          sequence: ++readingReviewContextSequenceRef.current,
          reviewedItemCount: 0,
          reason: "route_exit",
        });
      }
      setReviewActivityItem(null);
      router.replace(mobileRoutes.tabReview({ tab: "reading" }) as never);
      return;
    }
    router.back();
  }, [isContentReviewMode, reviewSessionId, router, stopArticleReviewActivity]);

  const reviewSignalsList = useMemo(
    () => Object.values(reviewSignals),
    [reviewSignals],
  );
  const reviewTargetStudySets = useMemo(
    () =>
      getReadingReviewTargetStudySets(
        isContentReviewMode ? [...reviewTargets, ...reviewSignalsList] : [],
      ),
    [isContentReviewMode, reviewSignalsList, reviewTargets],
  );
  const reviewAgendaItems = useMemo(
    () =>
      isContentReviewMode
        ? getReadingReviewTargetAgenda(reviewTargets, reviewSignalsList)
        : [],
    [isContentReviewMode, reviewSignalsList, reviewTargets],
  );

  useEffect(() => {
    setReviewSessionId(null);
    setReviewActivityItem(null);
    setReviewSignals({});
    setReviewTargets([]);
    setReviewResumeSentenceIndex(null);
    setReviewHighlightCursor(null);
    setReviewEvidenceSentenceIndexes(null);
    setReviewSheetVisible(false);
  }, [id, reviewItemId]);

  useEffect(() => {
    if (
      !isContentReviewMode ||
      reviewItemId === null ||
      !Number.isFinite(reviewItemId) ||
      reviewSessionId !== null ||
      !article
    ) {
      return;
    }

    let cancelled = false;
    setIsReviewSessionLoading(true);
    void readingReviewApi
      .startSession(reviewItemId)
      .then((response) => {
        if (cancelled) return;
        const nextActivityItem = buildArticleReviewActivityItem(
          response,
          reviewItemId,
        );
        if (!nextActivityItem) {
          throw new Error("Incomplete Reading Review session authority");
        }
        const nextSessionId = Number(nextActivityItem.reviewSessionId);
        const contextSessionId = String(nextSessionId);
        readingReviewContextSequenceRef.current = 0;
        readingReviewExitedSessionRef.current = null;
        reviewActivity.sessionStarted({
          sourceId: "mobile:reading-review",
          reviewSessionId: contextSessionId,
          reviewMode: "reading",
          sequence: ++readingReviewContextSequenceRef.current,
          initialItemCount: 1,
        });
        setReviewSessionId(nextSessionId);
        setReviewActivityItem(nextActivityItem);
        setReviewSignals(
          Object.fromEntries(
            (response.signals || []).map((signal) => [
              signal.signal_key,
              signal,
            ]),
          ),
        );
        setReviewTargets(response.review_targets || []);
        const progressSentenceIndex =
          typeof response.progress?.sentence_index === "number"
            ? response.progress.sentence_index
            : null;
        const evidenceSentenceIndexes = Array.isArray(
          response.highlight_sentence_indexes,
        )
          ? response.highlight_sentence_indexes
          : null;
        const initialSentenceIndex = getReadingReviewResumeSentenceIndex({
          sentenceIndexes: evidenceSentenceIndexes || [],
          progressSentenceIndex,
        });
        setReviewResumeSentenceIndex(initialSentenceIndex);
        setReviewHighlightCursor(
          initialSentenceIndex !== null &&
            (evidenceSentenceIndexes?.includes(initialSentenceIndex) ||
              (evidenceSentenceIndexes === null && !response.resumed))
            ? initialSentenceIndex
            : null,
        );
        setReviewEvidenceSentenceIndexes(evidenceSentenceIndexes);
      })
      .catch((error) => {
        console.error("Failed to start mobile reading review session", error);
        if (!cancelled) {
          setReviewActivityItem(null);
          setReviewTargets([]);
          setReviewEvidenceSentenceIndexes([]);
          setReviewHighlightCursor(null);
          setReviewResumeSentenceIndex(null);
          void showNativeAlert({
            title: "Review unavailable",
            message: "Could not start reading review.",
          });
        }
      })
      .finally(() => {
        if (!cancelled) setIsReviewSessionLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [article, isContentReviewMode, reviewItemId, reviewSessionId]);

  const completeContentReview = useCallback(async () => {
    if (
      !isContentReviewMode ||
      reviewItemId === null ||
      reviewSessionId === null
    ) {
      return;
    }
    if (pendingReviewSignalWrites > 0) {
      void showNativeAlert({
        title: "Review signal is saving",
        message: "Wait a moment, then complete the review.",
      });
      return;
    }
    setIsReviewSubmitting(true);
    try {
      await readingReviewApi.completeSession(reviewSessionId);
      const contextSessionId = String(reviewSessionId);
      readingReviewExitedSessionRef.current = contextSessionId;
      reviewActivity.sessionCompleted({
        sourceId: "mobile:reading-review",
        reviewSessionId: contextSessionId,
        reviewMode: "reading",
        sequence: ++readingReviewContextSequenceRef.current,
        reviewedItemCount: 1,
      });
      await stopArticleReviewActivity("route_exit");
      setReviewActivityItem(null);
      const fallbackRoute = mobileRoutes.tabReview({ tab: "reading" });
      let nextRoute = fallbackRoute;
      try {
        const queue = await readingReviewApi.getQueue(2);
        nextRoute = getNextReadingContentReviewRoute(
          queue.items || [],
          reviewItemId,
          fallbackRoute,
        );
      } catch (queueError) {
        console.warn(
          "Failed to load next mobile reading review item",
          queueError,
        );
      }
      router.replace(nextRoute as never);
    } catch (error) {
      console.error("Failed to complete mobile reading review", error);
      void showNativeAlert({
        title: "Review failed",
        message: "Could not complete reading review.",
      });
    } finally {
      setIsReviewSubmitting(false);
    }
  }, [
    isContentReviewMode,
    pendingReviewSignalWrites,
    router,
    reviewItemId,
    reviewSessionId,
    stopArticleReviewActivity,
  ]);

  // Sentence Inspector State
  const [inspectorVisible, setInspectorVisible] = useState(false);
  const [selectedSentence, setSelectedSentence] = useState<string | null>(null);
  const [selectedUnclearInfo, setSelectedUnclearInfo] = useState<any | null>(
    null,
  );

  // Image Lightbox State
  const [lightboxVisible, setLightboxVisible] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [lightboxAltText, setLightboxAltText] = useState<string | null>(null);
  const [lightboxCaption, setLightboxCaption] = useState<string | null>(null);

  // Audio Ref
  const ttsSessionRef = useRef<TtsPlaybackSession | null>(null);
  if (!ttsSessionRef.current) {
    ttsSessionRef.current = new TtsPlaybackSession();
  }

  const rendererRef = useRef<NativeReadingRendererHandle | null>(null);
  const pageRendererRef = useRef<NativePageReadingRendererHandle | null>(null);
  const isMountedRef = useRef(true);
  const markerTapModeRef = useRef({
    markerModeEnabled: effectiveMarkerModeEnabled,
    isContentReviewMode,
  });
  const lastKnownSentenceIndexRef = useRef<number | null>(null);
  const pendingInitialResumeRef = useRef<InteractionHandle | null>(null);
  const deferredMarkerHandlesRef = useRef<Set<InteractionHandle>>(new Set());
  const resumedSourceRef = useRef<string | null>(null);
  const provisionalRestoreRef = useRef<{
    requestKey: string;
    sentenceIndex: number;
  } | null>(null);
  const interruptedRestoreKeyRef = useRef<string | null>(null);
  const readerProgressOwnerKeyRef = useRef<string | null>(null);
  const restoreAttemptRef = useRef(0);
  const restorePhaseRef = useRef<ReaderRestorePhase>("idle");
  const restoreSettleCancelRef = useRef<(() => void) | null>(null);
  const didInitialCollocationLoadRef = useRef(false);
  const lastViewportCollocationAnchorRef = useRef<number | null>(null);
  const lastReaderCollocationLoadKeyRef = useRef("");
  const lastViewableCollocationRangeKeyRef = useRef("");
  const isReaderScrollingRef = useRef(false);
  const pendingViewableCollocationRangeRef =
    useRef<PendingReaderCollocationWindow | null>(null);
  const viewableCollocationFlushTimeoutRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  // Words currently in-flight to an explicit mastery PUT.
  // Why: avoid a race where a server-side log refresh runs before the mastery
  // write commits and overwrites the optimistic mastered set with stale data.
  const pendingMasteredRef = useRef<Set<string>>(new Set());

  // List cells can keep older callback props; read marker mode from a ref so
  // toolbar toggles apply immediately without forcing a full list re-render.
  markerTapModeRef.current.markerModeEnabled = effectiveMarkerModeEnabled;
  markerTapModeRef.current.isContentReviewMode = isContentReviewMode;

  const setRestorePhase = useCallback((phase: ReaderRestorePhase) => {
    restorePhaseRef.current = phase;
    setRestorePhaseState((previous) => (previous === phase ? previous : phase));
  }, []);

  const clearPendingReaderCollocationWindow = useCallback(() => {
    pendingViewableCollocationRangeRef.current = null;
    if (viewableCollocationFlushTimeoutRef.current) {
      clearTimeout(viewableCollocationFlushTimeoutRef.current);
      viewableCollocationFlushTimeoutRef.current = null;
    }
  }, []);

  const scheduleDeferredMarkerWork = useCallback((work: () => void) => {
    const handle = InteractionManager.runAfterInteractions(() => {
      deferredMarkerHandlesRef.current.delete(handle);
      const run = () => {
        if (!isMountedRef.current) {
          return;
        }
        work();
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(run);
        return;
      }
      setTimeout(run, 0);
    });
    deferredMarkerHandlesRef.current.add(handle);
    return handle;
  }, []);

  // Cleanup audio on unmount
  useEffect(() => {
    return () => {
      isMountedRef.current = false;
      void ttsSessionRef.current?.stop();
      deferredMarkerHandlesRef.current.forEach((handle) => handle.cancel?.());
      deferredMarkerHandlesRef.current.clear();
      clearPendingReaderCollocationWindow();
      restoreSettleCancelRef.current?.();
      restoreSettleCancelRef.current = null;
    };
  }, [clearPendingReaderCollocationWindow]);

  const lookupSourceTitle = useMemo(() => {
    const routeTitle = source_title?.trim();
    if (routeTitle) return routeTitle;
    const metadataTitle = article?.metadata?.source_title;
    if (typeof metadataTitle === "string" && metadataTitle.trim()) {
      return metadataTitle.trim();
    }
    const filename = article?.metadata?.filename;
    return typeof filename === "string"
      ? getReadingDisplayFilename(filename)
      : null;
  }, [
    article?.metadata?.filename,
    article?.metadata?.source_title,
    source_title,
  ]);

  const rawTocItems = useMemo<EpubTocItem[]>(
    () => (Array.isArray(article?.metadata?.toc) ? article.metadata.toc : []),
    [article?.metadata?.toc],
  );
  const tocItems = useMemo<EpubTocItem[]>(
    () => buildEnrichedEpubToc(rawTocItems, tocUnits),
    [rawTocItems, tocUnits],
  );
  const tocNavigableCount = useMemo(
    () => countNavigableEpubTocItems(tocItems),
    [tocItems],
  );
  const tocSourceItemId = useMemo(() => {
    const value =
      article?.metadata?.source_item_id || article?.metadata?.filename;
    return typeof value === "string" ? value.trim() : "";
  }, [article?.metadata?.filename, article?.metadata?.source_item_id]);
  const adjacentTocSections = useMemo(
    () => getAdjacentNavigableEpubTocItems(tocItems, articleSourceId),
    [articleSourceId, tocItems],
  );
  useEffect(() => {
    if (!tocSourceItemId) {
      setTocProgressBySourceId({});
      setTocUnits([]);
      return;
    }

    let isActive = true;
    readingApi
      .getArticlesWithStatus(tocSourceItemId, {
        limit: READING_TOC_UNITS_LIMIT,
        offset: 0,
        mode: "reading",
      })
      .then((response) => {
        if (!isActive) return;
        const units = Array.isArray((response as { units?: unknown }).units)
          ? (response as { units: ReadingUnitProgressItem[] }).units
          : [];
        setTocUnits(
          units.filter(
            (unit): unit is ReadingTocUnitItem =>
              typeof unit.title === "string" && unit.title.trim().length > 0,
          ),
        );
        setTocProgressBySourceId(buildReadingTocProgressBySourceId(units));
      })
      .catch((error) => {
        console.error("Failed to load reading TOC progress:", error);
        if (isActive) {
          setTocProgressBySourceId({});
          setTocUnits([]);
        }
      });

    return () => {
      isActive = false;
    };
  }, [tocSourceItemId]);

  const suppressedLookupTextSet = useMemo(
    () => new Set(suppressedLookupTexts),
    [suppressedLookupTexts],
  );

  const sentenceIndexResolver = useMemo(
    () => createReadingSentenceIndexResolver(allSentences),
    [allSentences],
  );
  const resolveSentenceIndex = sentenceIndexResolver.resolve;
  const findUniqueSentenceIndex = sentenceIndexResolver.findUnique;

  const loadLookupItems = useCallback(
    async (sourceId: string) => {
      const normalizedSourceId = sourceId.trim();
      if (!normalizedSourceId) {
        setLookupItems([]);
        setRenderLookupItems([]);
        setMasteredLookupTexts(new Set());
        setLookupLoadFailed(false);
        setLookupLoadedSourceId("");
        return;
      }

      try {
        const limit = 200;
        let offset = 0;
        const logs: ReadingLookupLogItem[] = [];

        while (true) {
          const params = new URLSearchParams({
            source_id: normalizedSourceId,
            limit: String(limit),
            offset: String(offset),
          });
          const scope = getReadingLookupLogScope(normalizedSourceId);
          if (scope !== "unit") {
            params.set("scope", scope);
          }
          const page = (await apiGet(
            `/api/vocabulary/logs?${params.toString()}`,
          )) as ReadingLookupLogItem[];
          logs.push(...page);
          if (!shouldFetchNextLookupLogPage(page.length, limit)) {
            break;
          }
          offset += limit;
        }

        const serverMasteredTexts = getMasteredLookupTexts(logs);
        const pendingMastered = pendingMasteredRef.current;
        const masteredTexts =
          pendingMastered.size === 0
            ? serverMasteredTexts
            : new Set<string>([...serverMasteredTexts, ...pendingMastered]);
        const baseMapped = filterOutMasteredLookupItems(
          mapReadingLookupLogsToItems(logs, findUniqueSentenceIndex, sourceId),
        );
        const mapped =
          pendingMastered.size === 0
            ? baseMapped
            : baseMapped.filter((item) => {
                const normalized = item.text
                  .toLowerCase()
                  .trim()
                  .replace(/\s+/g, " ");
                return !pendingMastered.has(normalized);
              });
        setLookupItems((prev) =>
          areLookupItemsEqual(prev, mapped) ? prev : mapped,
        );
        // renderLookupItems/masteredLookupTexts feed buildReadingRenderArticle
        // and the renderer's knownWords prop — a full-article rebuild. Mark it
        // as a transition so urgent updates (explanation stream chunks, modal
        // close) are not blocked behind it.
        startTransition(() => {
          setRenderLookupItems((prev) =>
            areLookupItemsEqual(prev, mapped) ? prev : mapped,
          );
          setMasteredLookupTexts((prev) =>
            areStringSetsEqual(prev, masteredTexts) ? prev : masteredTexts,
          );
        });
        setLookupLoadFailed((prev) => (prev ? false : prev));
        setLookupLoadedSourceId(normalizedSourceId);
      } catch (error) {
        console.error("Failed to load reading lookup logs", error);
        setLookupItems([]);
        setRenderLookupItems([]);
        const pendingMastered = pendingMasteredRef.current;
        setMasteredLookupTexts(
          pendingMastered.size === 0 ? new Set() : new Set(pendingMastered),
        );
        setLookupLoadFailed(true);
        setLookupLoadedSourceId(normalizedSourceId);
      }
    },
    [findUniqueSentenceIndex],
  );

  const handleLookupLogged = useCallback(
    (payload: LookupLoggedPayload) => {
      // Article (content) review lookups are session-only. Never auto-add them
      // to the global review queue or refresh the global vocabulary log list;
      // only the collected reading_review_token signals are recorded on
      // completion. onLookupLogged still fires when logging is disabled, so the
      // guard lives here as well as on the explainer's logLookups option.
      if (isContentReviewMode) {
        return;
      }
      const sourceId = (payload.sourceId || articleSourceId || "").trim();
      if (!sourceId || sourceId !== articleSourceId.trim()) {
        return;
      }
      // The lookup is logged while the dictionary modal renders and the
      // explanation stream is still emitting chunks; refresh the lookup list
      // after interactions settle instead of competing with them.
      scheduleDeferredMarkerWork(() => {
        void loadLookupItems(sourceId);
      });
    },
    [
      articleSourceId,
      isContentReviewMode,
      loadLookupItems,
      resolveSentenceIndex,
      scheduleDeferredMarkerWork,
    ],
  );

  const explainer = useWordExplainer({
    onLookupLogged: handleLookupLogged,
    logLookups: !isContentReviewMode,
  });
  const activityRecentLookups = useMemo(
    () =>
      selectLatestReadingLookupHistory(
        lookupItems.map((item) => ({
          term: item.text,
          sentenceIndex: item.sentenceIndex,
          sentenceText: item.sentence,
          sourceId: item.sourceId,
          createdAt: item.lastLookedUpAt || item.createdAt,
        })),
      ) || [],
    [lookupItems],
  );
  const readingActivityContribution = useMemo(
    () =>
      articleSourceId && allSentences.length > 0
        ? createReadingActivityContribution({
            id: "mobile:reading",
            platform: "mobile",
            title: article?.title || "Reading",
            priority: 50,
            resource: {
              type: "article",
              id: articleSourceId,
              title: article?.title,
              sourceId: article?.source_id || articleSourceId,
              sourceTitle: lookupSourceTitle || undefined,
            },
            sentences: allSentences,
            sentenceCount: allSentences.length,
            visibleRange:
              visibleSentenceIndex !== null
                ? {
                    start: Math.max(0, visibleSentenceIndex - 1),
                    end: Math.min(
                      allSentences.length - 1,
                      visibleSentenceIndex + 1,
                    ),
                  }
                : undefined,
            selectedLookup: explainer.selectedWord
              ? {
                  term: explainer.selectedWord,
                  sentenceIndex: visibleSentenceIndex ?? undefined,
                  sentenceText: explainer.currentSentenceContext,
                  sourceId: articleSourceId,
                }
              : undefined,
            recentLookups: activityRecentLookups,
            mode: isContentReviewMode ? "review" : "article",
          })
        : null,
    [
      allSentences,
      article?.source_id,
      article?.title,
      articleSourceId,
      explainer.currentSentenceContext,
      explainer.selectedWord,
      isContentReviewMode,
      activityRecentLookups,
      lookupSourceTitle,
      visibleSentenceIndex,
    ],
  );

  useFocusedActivitySource(
    "mobile:reading",
    readingActivityContribution
      ? {
          contribution: readingActivityContribution,
          role: "primary",
          attention: "focused",
          signature: `${articleSourceId}:${visibleSentenceIndex ?? ""}:${explainer.selectedWord || ""}:${isContentReviewMode ? "review" : "article"}:${activityRecentLookups
            .map(
              (lookup) =>
                `${lookup.term}:${lookup.sentenceIndex ?? ""}:${lookup.createdAt || ""}`,
            )
            .join("|")}`,
        }
      : null,
  );

  const explainWordClick = explainer.openLookup;
  const prefetchContextExplanation = explainer.prefetchContextExplanation;
  const closeWordInspector = explainer.closeInspector;

  // Article review lookups are session-only and never written to the global
  // vocabulary log (see handleLookupLogged + logLookups). Feed both the
  // persisted review targets and newly collected signals into the render
  // article without adding either group to normal-reading lookup history.
  const reviewTargetLookupItems = useMemo<ReadingLookupItem[]>(() => {
    if (!isContentReviewMode) {
      return [];
    }
    return reviewTargets.map((target) => ({
      key: `review-target:${target.query_type}:${target.sentence_index}:${target.normalized_query}`,
      text: target.normalized_query,
      sentence: target.sentence_text,
      sentenceIndex: target.sentence_index,
      sourceId: articleSourceId,
      createdAt: "",
      count: 1,
    }));
  }, [articleSourceId, isContentReviewMode, reviewTargets]);

  const reviewSignalLookupItems = useMemo<ReadingLookupItem[]>(() => {
    if (!isContentReviewMode) {
      return [];
    }
    return reviewSignalsToLookupItems(reviewSignalsList, articleSourceId);
  }, [articleSourceId, isContentReviewMode, reviewSignalsList]);

  const effectiveLookupItems = useMemo(() => {
    const reviewOverlayItems = [
      ...reviewTargetLookupItems,
      ...reviewSignalLookupItems,
    ];
    return reviewOverlayItems.length > 0
      ? [...renderLookupItems, ...reviewOverlayItems]
      : renderLookupItems;
  }, [renderLookupItems, reviewSignalLookupItems, reviewTargetLookupItems]);
  const reviewHighlightSentenceIndexes = useMemo(() => {
    if (!isContentReviewMode) return [];
    const baselineItems =
      reviewEvidenceSentenceIndexes === null
        ? renderLookupItems
        : reviewEvidenceSentenceIndexes.map((sentenceIndex) => ({
            sentenceIndex,
          }));
    return getReadingReviewHighlightSentenceIndexes(
      [...baselineItems, ...reviewSignalLookupItems],
      allSentences.length,
    );
  }, [
    allSentences.length,
    isContentReviewMode,
    renderLookupItems,
    reviewEvidenceSentenceIndexes,
    reviewSignalLookupItems,
  ]);
  const reviewHighlightNavigationTargets = useMemo(
    () => ({
      previous: getReadingReviewHighlightNavigationTarget({
        sentenceIndexes: reviewHighlightSentenceIndexes,
        currentSentenceIndex: visibleSentenceIndex,
        navigatedSentenceIndex: reviewHighlightCursor,
        direction: "up",
      }),
      next: getReadingReviewHighlightNavigationTarget({
        sentenceIndexes: reviewHighlightSentenceIndexes,
        currentSentenceIndex: visibleSentenceIndex,
        navigatedSentenceIndex: reviewHighlightCursor,
        direction: "down",
      }),
    }),
    [
      reviewHighlightCursor,
      reviewHighlightSentenceIndexes,
      visibleSentenceIndex,
    ],
  );

  const renderArticle = useMemo(
    () =>
      buildReadingRenderArticle(
        article,
        effectiveLookupItems,
        suppressedLookupTextSet,
        highlightState,
      ),
    [article, effectiveLookupItems, highlightState, suppressedLookupTextSet],
  );
  const effectiveKnownWords = useMemo(
    () =>
      new Set([
        ...masteredLookupTexts,
        ...highlightState.masteredWordSet,
        ...highlightState.masteredPhraseSet,
      ]),
    [
      highlightState.masteredPhraseSet,
      highlightState.masteredWordSet,
      masteredLookupTexts,
    ],
  );

  const readerChromeState = useMemo(
    () => getMobileReaderChromeState(renderArticle),
    [renderArticle],
  );
  const isPageReader = readerChromeState.readerMode === "page";

  const resumeAnchor = useMemo(
    () => (isContentReviewMode ? null : getResumeAnchor(article)),
    [article, isContentReviewMode],
  );
  const resumeSentenceIndex = isContentReviewMode
    ? reviewResumeSentenceIndex
    : resumeAnchor?.kind === "sentence"
      ? resumeAnchor.index
      : null;
  const resumePageIndex =
    resumeAnchor?.kind === "page" ? resumeAnchor.index : null;
  const resumeNonce = typeof resume_nonce === "string" ? resume_nonce : "";
  const isContinueResumeRequest = resume === "1" || Boolean(resumeNonce);
  const shouldUsePinnedReadingRenderer = shouldUsePinnedReadingRendererForRoute(
    {
      isPageReader,
      requestedRenderer: renderer,
      isContinueResumeRequest,
    },
  );
  const isWaitingForReviewSessionPosition =
    isContentReviewMode &&
    reviewItemId !== null &&
    (reviewEvidenceSentenceIndexes === null ||
      reviewResumeSentenceIndex !== null);

  useEffect(() => {
    if (!isContentReviewMode || reviewResumeSentenceIndex === null) return;
    const targetSentenceIndex = reviewResumeSentenceIndex;
    const markReviewPositioned = () => {
      setReviewResumeSentenceIndex((current) =>
        current === targetSentenceIndex ? null : current,
      );
    };
    const startJump = () =>
      jumpToReadingReviewSentence({
        renderer: rendererRef.current,
        sentenceIndex: targetSentenceIndex,
        animated: false,
        onSettled: markReviewPositioned,
      });

    // The session anchor arrives after the FlatList has mounted. Materialize
    // its owner row immediately instead of waiting behind route interactions;
    // otherwise an unmounted target can leave this screen on Opening review.
    if (startJump()) {
      return;
    }

    const retryTimer = setTimeout(() => {
      if (!startJump()) {
        markReviewPositioned();
      }
    }, 0);
    return () => clearTimeout(retryTimer);
  }, [isContentReviewMode, reviewResumeSentenceIndex]);

  useEffect(() => {
    if (
      reviewResumeSentenceIndex !== null &&
      visibleSentenceIndex === reviewResumeSentenceIndex
    ) {
      setReviewResumeSentenceIndex(null);
    }
  }, [reviewResumeSentenceIndex, visibleSentenceIndex]);

  useEffect(() => {
    if (
      !isContentReviewMode ||
      reviewSessionId === null ||
      reviewResumeSentenceIndex !== null
    ) {
      return;
    }
    const progressSentenceIndex = reviewHighlightCursor ?? visibleSentenceIndex;
    const timeoutId = setTimeout(() => {
      void readingReviewApi
        .saveProgress(reviewSessionId, progressSentenceIndex)
        .catch((error) => {
          console.error("Failed to save mobile Reading Review progress", error);
        });
    }, 800);
    return () => clearTimeout(timeoutId);
  }, [
    isContentReviewMode,
    reviewHighlightCursor,
    reviewResumeSentenceIndex,
    reviewSessionId,
    visibleSentenceIndex,
  ]);

  useEffect(() => {
    isReaderScrollingRef.current = false;
    setIsReaderScrolling(false);
    clearPendingReaderCollocationWindow();
    lastViewableCollocationRangeKeyRef.current = "";
  }, [articleSourceId, clearPendingReaderCollocationWindow, isPageReader]);

  const restoreRequestKey = useMemo(() => {
    const normalizedSourceId = articleSourceId.trim();
    if (!normalizedSourceId) {
      return "";
    }
    if (!isContinueResumeRequest) {
      return normalizedSourceId;
    }
    return `${normalizedSourceId}:continue:${resumeNonce || "resume"}`;
  }, [articleSourceId, isContinueResumeRequest, resumeNonce]);
  const claimReaderProgressOwnership = useCallback(() => {
    const normalizedSourceId = articleSourceId.trim();
    const appliedRestoreKey = restoreRequestKey || normalizedSourceId;
    if (appliedRestoreKey) {
      readerProgressOwnerKeyRef.current = appliedRestoreKey;
    }
  }, [articleSourceId, restoreRequestKey]);

  useEffect(() => {
    readerProgressOwnerKeyRef.current = null;
  }, [restoreRequestKey]);

  useEffect(() => {
    setLookupVisible(false);
    setMarkerModeEnabled(false);
    setLookupItems([]);
    setRenderLookupItems([]);
    setMasteredLookupTexts(new Set());
    setLookupLoadFailed(false);
    setLookupLoadedSourceId("");
    setSuppressedLookupTexts([]);
    setReviewSignals({});
    setVisibleSentenceIndex(null);
    setRichWindowAnchorIndex(null);
    setInteractiveSentenceAnchorIndex(null);
    setCriticalSentenceRange(null);
    setIsRichWindowExpanded(false);
    setIsReaderScrolling(false);
    setArticleFetchSettledSourceId("");
    pendingInitialResumeRef.current?.cancel?.();
    pendingInitialResumeRef.current = null;
    lastKnownSentenceIndexRef.current = null;
    didInitialCollocationLoadRef.current = false;
    lastViewportCollocationAnchorRef.current = null;
    lastReaderCollocationLoadKeyRef.current = "";
    lastViewableCollocationRangeKeyRef.current = "";
    resumedSourceRef.current = null;
    provisionalRestoreRef.current = null;
    interruptedRestoreKeyRef.current = null;
    restoreAttemptRef.current += 1;
    setRestorePhase("idle");
    restoreSettleCancelRef.current?.();
    restoreSettleCancelRef.current = null;
  }, [articleSourceId, setRestorePhase]);

  useFocusEffect(
    useCallback(() => {
      setIsReaderFocused(true);
      return () => {
        setIsReaderFocused(false);
        flushReadingOnBlur({ flushProgress, flushActivity });
      };
    }, [flushActivity, flushProgress]),
  );

  useEffect(() => {
    const normalizedSourceId = articleSourceId.trim();
    if (!article || !normalizedSourceId || isFetching) {
      return;
    }
    setArticleFetchSettledSourceId((previous) =>
      previous === normalizedSourceId ? previous : normalizedSourceId,
    );
  }, [article, articleSourceId, isFetching]);

  useEffect(() => {
    let cancelled = false;

    if (!articleSourceId) {
      primeAuthenticatedSseHeaderFromToken(null);
      setAccessToken("");
      return () => {
        cancelled = true;
      };
    }

    const loadAccessToken = async () => {
      try {
        const token = await authService.getAccessToken();
        if (!cancelled) {
          const trimmedToken = token?.trim() || "";
          primeAuthenticatedSseHeaderFromToken(trimmedToken);
          setAccessToken(trimmedToken);
        }
      } catch {
        if (!cancelled) {
          primeAuthenticatedSseHeaderFromToken(null);
          setAccessToken("");
        }
      }
    };

    void loadAccessToken();

    return () => {
      cancelled = true;
    };
  }, [articleSourceId]);

  const isArticleFetchSettled = Boolean(
    article &&
    articleSourceId.trim() &&
    articleFetchSettledSourceId === articleSourceId.trim(),
  );
  const isLookupItemsLoading = Boolean(
    article &&
    articleSourceId.trim() &&
    lookupLoadedSourceId !== articleSourceId.trim() &&
    !lookupLoadFailed,
  );

  useEffect(() => {
    if (!articleSourceId) {
      return;
    }

    if (!article || !isArticleFetchSettled) {
      return;
    }

    void loadLookupItems(articleSourceId);
  }, [article, articleSourceId, isArticleFetchSettled, loadLookupItems]);

  const readerBootstrapReady = isArticleFetchSettled;

  const fallbackReason =
    isLoading && !article
      ? "article-loading"
      : !article
        ? "missing-article"
        : "ready";

  useEffect(() => {
    const normalizedSourceId = articleSourceId.trim();
    if (isPageReader || !readerBootstrapReady || !normalizedSourceId) {
      setIsRichWindowExpanded(false);
      setRichWindowAnchorIndex(null);
      return;
    }

    setIsRichWindowExpanded(false);
    let cancelled = false;
    const handle = InteractionManager.runAfterInteractions(() => {
      const expand = () => {
        if (cancelled) return;
        setIsRichWindowExpanded(true);
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(expand);
      } else {
        setTimeout(expand, 0);
      }
    });

    return () => {
      cancelled = true;
      handle.cancel?.();
    };
  }, [articleSourceId, isPageReader, readerBootstrapReady]);

  useEffect(() => {
    if (isPageReader || visibleSentenceIndex === null) {
      return;
    }

    if (!isRichWindowExpanded) {
      setRichWindowAnchorIndex((previous) =>
        previous === visibleSentenceIndex ? previous : visibleSentenceIndex,
      );
      return;
    }

    if (isReaderScrolling) {
      return;
    }

    const handle = setTimeout(() => {
      startTransition(() => {
        setRichWindowAnchorIndex((previous) =>
          previous === visibleSentenceIndex ? previous : visibleSentenceIndex,
        );
      });
    }, RICH_WINDOW_SETTLE_DELAY_MS);

    return () => {
      clearTimeout(handle);
    };
  }, [
    isPageReader,
    isReaderScrolling,
    isRichWindowExpanded,
    visibleSentenceIndex,
  ]);

  const handleReaderScrollActivityChange = useCallback(
    (isScrolling: boolean) => {
      if (isScrolling) {
        recordArticleReviewInteraction();
      }
      isReaderScrollingRef.current = isScrolling;
      if (isScrolling && viewableCollocationFlushTimeoutRef.current) {
        clearTimeout(viewableCollocationFlushTimeoutRef.current);
        viewableCollocationFlushTimeoutRef.current = null;
      }
      setIsReaderScrolling((previous) =>
        previous === isScrolling ? previous : isScrolling,
      );
    },
    [recordArticleReviewInteraction],
  );

  useEffect(() => {
    if (isPageReader || isReaderScrolling || visibleSentenceIndex === null) {
      return;
    }

    setInteractiveSentenceAnchorIndex((previous) =>
      previous === visibleSentenceIndex ? previous : visibleSentenceIndex,
    );
  }, [isPageReader, isReaderScrolling, visibleSentenceIndex]);

  const loadReaderCollocationWindowAtIndex = useCallback(
    (
      sentenceIndex: number | null | undefined,
      options: { reason?: string; scope?: "full" | "near" } = {},
    ) => {
      if (isPageReader || !allSentences.length) {
        return;
      }

      const anchorKey =
        typeof sentenceIndex === "number" && Number.isFinite(sentenceIndex)
          ? String(Math.floor(sentenceIndex))
          : "auto";
      const scope = options.scope || "full";
      const loadKey = `${articleSourceId.trim()}:${anchorKey}:${scope}`;
      if (lastReaderCollocationLoadKeyRef.current === loadKey) {
        return;
      }

      const loadBefore =
        options.scope === "near"
          ? NEAR_ANCHOR_COLLOCATION_BEFORE
          : ANCHOR_COLLOCATION_BEFORE;
      const loadAfter =
        options.scope === "near"
          ? NEAR_ANCHOR_COLLOCATION_AFTER
          : ANCHOR_COLLOCATION_AFTER;
      const loadSentences =
        sentenceIndex === null || sentenceIndex === undefined
          ? getInitialReaderCollocationSentences(allSentences, resumeAnchor)
          : getPrioritizedSentencesAroundIndex(
              allSentences,
              sentenceIndex,
              loadBefore,
              loadAfter,
            );

      if (loadSentences.length > 0) {
        lastReaderCollocationLoadKeyRef.current = loadKey;
        void loadCollocations(loadSentences);
      }

      const prefetchCenterIndex =
        sentenceIndex ??
        (resumeAnchor?.kind === "sentence" ? resumeAnchor.index : 0);
      const prefetchSentences = getReaderCollocationPrefetchSentences(
        allSentences,
        prefetchCenterIndex,
      );
      if (prefetchSentences.length > 0) {
        prefetchCollocations(prefetchSentences);
      }
    },
    [
      allSentences,
      articleSourceId,
      isPageReader,
      loadCollocations,
      prefetchCollocations,
      resumeAnchor,
    ],
  );

  useEffect(() => {
    if (didInitialCollocationLoadRef.current) {
      return;
    }

    if (
      !isReaderFocused ||
      isPageReader ||
      !readerBootstrapReady ||
      !allSentences.length
    ) {
      return;
    }

    if (
      !canStartReaderCollocationLoading({
        readerBootstrapReady,
        resumeAnchor,
        restorePhase,
      })
    ) {
      return;
    }

    const anchor =
      resumeSentenceIndex ?? lastKnownSentenceIndexRef.current ?? 0;
    didInitialCollocationLoadRef.current = true;
    lastKnownSentenceIndexRef.current = anchor;
    setRichWindowAnchorIndex((previous) => previous ?? anchor);
    setInteractiveSentenceAnchorIndex((previous) => previous ?? anchor);
    setCriticalSentenceRange(
      buildSentenceRangeAroundIndex(
        anchor,
        allSentences.length,
        CRITICAL_COLLOCATION_BEFORE,
        CRITICAL_COLLOCATION_AFTER,
      ),
    );
    setVisibleSentenceIndex((previous) => previous ?? anchor);
    loadReaderCollocationWindowAtIndex(anchor, { reason: "bootstrap" });
  }, [
    allSentences.length,
    isPageReader,
    isReaderFocused,
    loadReaderCollocationWindowAtIndex,
    readerBootstrapReady,
    resumeAnchor,
    resumeSentenceIndex,
    restorePhase,
  ]);

  const handleViewableSentenceAnchorChange = useCallback(
    (sentenceIndex: number) => {
      if (
        typeof sentenceIndex !== "number" ||
        !Number.isFinite(sentenceIndex)
      ) {
        return;
      }

      if (lastViewportCollocationAnchorRef.current === sentenceIndex) {
        return;
      }

      lastViewportCollocationAnchorRef.current = sentenceIndex;
      if (!shouldSuppressAnchorReportForRestore(restorePhaseRef.current)) {
        lastKnownSentenceIndexRef.current = sentenceIndex;
      }
      if (isReaderScrollingRef.current) {
        return;
      }
      loadReaderCollocationWindowAtIndex(sentenceIndex, {
        reason: "viewable-items",
        scope: "near",
      });
    },
    [loadReaderCollocationWindowAtIndex],
  );

  const collocationWindowAnchorIndex =
    visibleSentenceIndex ?? richWindowAnchorIndex;

  useEffect(() => {
    if (isPageReader || isReaderScrolling || !allSentences.length) {
      return;
    }

    if (
      !canStartReaderCollocationLoading({
        readerBootstrapReady,
        resumeAnchor,
        restorePhase,
      })
    ) {
      return;
    }

    loadReaderCollocationWindowAtIndex(collocationWindowAnchorIndex, {
      reason: "visible-window",
      scope: "near",
    });
  }, [
    allSentences,
    collocationWindowAnchorIndex,
    isPageReader,
    isReaderScrolling,
    loadReaderCollocationWindowAtIndex,
    readerBootstrapReady,
    resumeAnchor,
    restorePhase,
  ]);

  const activeWordbookSet = highlightState.wordbookWordSet;

  const activeWordbookHighlights = useMemo(() => {
    if (!article?.content || activeWordbookSet.size === 0) {
      return new Set<string>();
    }
    return extractCustomWordbookHighlights(article.content, activeWordbookSet);
  }, [activeWordbookSet, article?.content]);

  const visibleHighlightSet = useMemo(() => {
    return buildVisibleReadingHighlightSet({
      activeWordbookHighlights,
      highlightSet: article?.highlightSet,
      minRank: 0,
      maxRank: 99999,
      suppressedLookupTexts: suppressedLookupTextSet,
    });
  }, [
    activeWordbookHighlights,
    article?.highlightSet,
    suppressedLookupTextSet,
  ]);

  const normalizedArticleNodes = useMemo(
    () => normalizeArticleNodes(article),
    [
      article?.blocks,
      article?.metadata?.filename,
      article?.sentence_count,
      article?.title,
      article?.word_count,
    ],
  );
  const richWindowCenterIndex = isRichWindowExpanded
    ? richWindowAnchorIndex
    : visibleSentenceIndex;
  const richSentenceWindow = useMemo(
    () =>
      getReaderRichSentenceWindow({
        isExpanded: isRichWindowExpanded,
        resumeSentenceIndex,
        visibleSentenceIndex: richWindowCenterIndex,
      }),
    [isRichWindowExpanded, resumeSentenceIndex, richWindowCenterIndex],
  );
  const interactiveSentenceIndex =
    interactiveSentenceAnchorIndex ??
    richWindowCenterIndex ??
    resumeSentenceIndex ??
    0;

  const loadReaderCollocationsForItemRange = useCallback(
    ({
      articleSourceId: rangeArticleSourceId,
      direction,
      firstIndex,
      lastIndex,
    }: PendingReaderCollocationWindow) => {
      if (isPageReader || !allSentences.length) {
        return;
      }

      const normalizedSourceId = articleSourceId.trim();
      if (!normalizedSourceId || rangeArticleSourceId !== normalizedSourceId) {
        return;
      }

      if (
        !canStartReaderCollocationLoading({
          readerBootstrapReady,
          resumeAnchor,
          restorePhase,
        })
      ) {
        return;
      }

      const isScrollingUp = direction === "up";
      const primaryStart =
        firstIndex -
        (isScrollingUp
          ? PRIMARY_COLLOCATION_BEFORE_UP
          : PRIMARY_COLLOCATION_BEFORE_DOWN);
      const primaryEnd =
        lastIndex +
        (isScrollingUp
          ? PRIMARY_COLLOCATION_AFTER_UP
          : PRIMARY_COLLOCATION_AFTER_DOWN);
      const prefetchStart =
        firstIndex -
        (isScrollingUp ? LOOKAHEAD_BEFORE_UP : LOOKAHEAD_BEFORE_DOWN);
      const prefetchEnd =
        lastIndex + (isScrollingUp ? LOOKAHEAD_AFTER_UP : LOOKAHEAD_AFTER_DOWN);
      const rangeKey = `${normalizedSourceId}:${direction}:${primaryStart}:${primaryEnd}:${prefetchStart}:${prefetchEnd}`;
      if (lastViewableCollocationRangeKeyRef.current === rangeKey) {
        return;
      }
      lastViewableCollocationRangeKeyRef.current = rangeKey;

      const primarySentences = getSentencesForNodeRange(
        normalizedArticleNodes.nodes,
        primaryStart,
        primaryEnd,
      );
      const prefetchSentences = getSentencesForNodeRange(
        normalizedArticleNodes.nodes,
        prefetchStart,
        prefetchEnd,
      );

      if (primarySentences.length > 0) {
        void loadCollocations(primarySentences);
      }

      if (prefetchSentences.length > 0) {
        prefetchCollocations(prefetchSentences);
      }
    },
    [
      allSentences.length,
      articleSourceId,
      isPageReader,
      loadCollocations,
      normalizedArticleNodes.nodes,
      prefetchCollocations,
      readerBootstrapReady,
      resumeAnchor,
      restorePhase,
    ],
  );

  const flushPendingReaderCollocationWindow = useCallback(() => {
    if (viewableCollocationFlushTimeoutRef.current) {
      clearTimeout(viewableCollocationFlushTimeoutRef.current);
      viewableCollocationFlushTimeoutRef.current = null;
    }

    const pendingRange = pendingViewableCollocationRangeRef.current;
    pendingViewableCollocationRangeRef.current = null;
    if (!pendingRange) {
      return;
    }

    loadReaderCollocationsForItemRange(pendingRange);
  }, [loadReaderCollocationsForItemRange]);

  const schedulePendingReaderCollocationWindowFlush = useCallback(() => {
    if (!pendingViewableCollocationRangeRef.current) {
      return;
    }

    if (viewableCollocationFlushTimeoutRef.current) {
      clearTimeout(viewableCollocationFlushTimeoutRef.current);
    }

    viewableCollocationFlushTimeoutRef.current = setTimeout(() => {
      viewableCollocationFlushTimeoutRef.current = null;
      flushPendingReaderCollocationWindow();
    }, READER_COLLOCATION_WINDOW_FLUSH_DELAY_MS);
  }, [flushPendingReaderCollocationWindow]);

  useEffect(() => {
    if (isPageReader || isReaderScrolling) {
      return;
    }

    schedulePendingReaderCollocationWindowFlush();
  }, [
    isPageReader,
    isReaderScrolling,
    schedulePendingReaderCollocationWindowFlush,
  ]);

  const handleViewableItemRangeChange = useCallback(
    ({
      direction,
      firstIndex,
      lastIndex,
    }: {
      firstIndex: number;
      lastIndex: number;
      direction: ReadingScrollDirection;
    }) => {
      const pendingRange: PendingReaderCollocationWindow = {
        articleSourceId: articleSourceId.trim(),
        direction,
        firstIndex,
        lastIndex,
      };

      if (
        !shouldUsePinnedReadingRenderer &&
        !isPageReader &&
        isReaderScrollingRef.current
      ) {
        pendingViewableCollocationRangeRef.current = pendingRange;
        if (viewableCollocationFlushTimeoutRef.current) {
          clearTimeout(viewableCollocationFlushTimeoutRef.current);
          viewableCollocationFlushTimeoutRef.current = null;
        }
        return;
      }

      clearPendingReaderCollocationWindow();
      loadReaderCollocationsForItemRange(pendingRange);
    },
    [
      articleSourceId,
      clearPendingReaderCollocationWindow,
      isPageReader,
      loadReaderCollocationsForItemRange,
      shouldUsePinnedReadingRenderer,
    ],
  );

  const previousPageSection = adjacentTocSections.previous;
  const nextPageSection = adjacentTocSections.next;

  const proseNextSection =
    !isContentReviewMode && nextPageSection
      ? {
          title: nextPageSection.item.title,
          sourceId: nextPageSection.sourceId,
        }
      : null;

  const filterCollocationsForLevel = useMemo(
    () => createCollocationLevelFilter<Collocation>(collocationDisplayLevel),
    [collocationDisplayLevel],
  );
  const filteredCollocationStore = useMemo(
    () => ({
      getCollocations: (sentence: string) =>
        filterCollocationsForLevel(collocationStore.getCollocations(sentence)),
      getSentencesSnapshot: collocationStore.getSentencesSnapshot,
      subscribeSentences: collocationStore.subscribeSentences,
    }),
    [collocationStore, filterCollocationsForLevel],
  );
  const restoreLayoutLockRange =
    !isPageReader && shouldSuppressAnchorReportForRestore(restorePhase)
      ? criticalSentenceRange
      : null;

  const markRestoreSettled = useCallback(() => {
    restoreSettleCancelRef.current?.();

    const scheduleSettleWhenIdle = (delayMs: number) => {
      restoreSettleCancelRef.current = scheduleReaderRestoreSettled(
        () => {
          if (isReaderScrollingRef.current) {
            scheduleSettleWhenIdle(200);
            return;
          }

          settleReadingRestore({
            isPageReader,
            setProgressSuppressed: setTrackerProgressSuppressed,
            setRestorePhase: () => setRestorePhase("restored"),
            proseRenderer: rendererRef.current,
            pageRenderer: pageRendererRef.current,
          });
          restoreSettleCancelRef.current = null;
        },
        undefined,
        delayMs,
      );
    };

    scheduleSettleWhenIdle(900);
  }, [isPageReader, setRestorePhase, setTrackerProgressSuppressed]);

  const handleReaderUserScrollBegin = useCallback(() => {
    claimReaderProgressOwnership();
    if (isContentReviewMode) {
      setReviewHighlightCursor(null);
    }
    const normalizedSourceId = articleSourceId.trim();
    const appliedRestoreKey = restoreRequestKey || normalizedSourceId;
    if (
      isPageReader ||
      resumeAnchor?.kind !== "sentence" ||
      !normalizedSourceId ||
      !appliedRestoreKey
    ) {
      return;
    }

    const restorePhaseAtGesture = restorePhaseRef.current;
    const hasUnsettledRestore =
      resumedSourceRef.current !== appliedRestoreKey ||
      shouldSuppressAnchorReportForRestore(restorePhaseAtGesture);
    if (!hasUnsettledRestore) {
      return;
    }

    interruptedRestoreKeyRef.current = appliedRestoreKey;
    resumedSourceRef.current = appliedRestoreKey;
    provisionalRestoreRef.current = null;
    restoreAttemptRef.current += 1;
    pendingInitialResumeRef.current?.cancel?.();
    pendingInitialResumeRef.current = null;
    if (restorePhaseAtGesture === "idle") {
      setRestorePhase("restoring");
    }
    markRestoreSettled();
  }, [
    articleSourceId,
    claimReaderProgressOwnership,
    isContentReviewMode,
    isPageReader,
    markRestoreSettled,
    restoreRequestKey,
    resumeAnchor,
    setRestorePhase,
  ]);

  useEffect(() => {
    const normalizedSourceId = articleSourceId.trim();
    const appliedRestoreKey = restoreRequestKey || normalizedSourceId;
    if (
      !normalizedSourceId ||
      !resumeAnchor ||
      resumedSourceRef.current === appliedRestoreKey
    ) {
      return;
    }
    const canRestoreCurrentReaderAnchor = isPageReader
      ? resumeAnchor.kind === "page"
      : resumeAnchor.kind === "sentence";
    if (!canRestoreCurrentReaderAnchor) {
      setTrackerProgressSuppressed(false);
      return;
    }
    setTrackerProgressSuppressed(true);
    setRestorePhase("restorePending");
  }, [
    articleSourceId,
    isPageReader,
    restoreRequestKey,
    resumeAnchor,
    setRestorePhase,
    setTrackerProgressSuppressed,
  ]);

  const handleVisibleSentenceChange = useCallback(
    (sentenceIndex: number) => {
      const normalizedSourceId = articleSourceId.trim();
      const appliedRestoreKey = restoreRequestKey || normalizedSourceId;
      const hasSentenceResume =
        !isPageReader && resumeAnchor?.kind === "sentence";
      const pendingInitialRestore = Boolean(
        hasSentenceResume &&
        normalizedSourceId &&
        resumedSourceRef.current !== appliedRestoreKey,
      );
      const progressSuppressed = shouldSuppressReaderProgressReport({
        hasPendingInitialRestore: pendingInitialRestore,
        restorePhase: restorePhaseRef.current,
        resumeRequestKey:
          hasSentenceResume && appliedRestoreKey ? appliedRestoreKey : null,
        userOwnedResumeRequestKey: readerProgressOwnerKeyRef.current,
      });
      if (progressSuppressed) {
        return;
      }

      lastKnownSentenceIndexRef.current = sentenceIndex;
      setVisibleSentenceIndex((previous) =>
        previous === sentenceIndex ? previous : sentenceIndex,
      );
      reportReadingAnchor({
        index: sentenceIndex,
        total: allSentences.length,
        suppressed: progressSuppressed,
        isContentReviewMode,
        report: trackSentenceView,
      });
    },
    [
      allSentences.length,
      articleSourceId,
      isContentReviewMode,
      isPageReader,
      restoreRequestKey,
      resumeAnchor,
      trackSentenceView,
    ],
  );

  const handleVisiblePageChange = useCallback(
    (event: VisiblePageProgressEvent) => {
      const progressSuppressed = shouldSuppressAnchorReportForRestore(
        restorePhaseRef.current,
      );
      if (progressSuppressed) {
        return;
      }
      if (event.sourceId) {
        setTrackerContentSource(event.sourceId, "epub");
      }
      reportReadingAnchor({
        index: event.pageIndex,
        total: event.pageCount,
        suppressed: progressSuppressed,
        isContentReviewMode,
        report: trackPageView,
      });
    },
    [isContentReviewMode, setTrackerContentSource, trackPageView],
  );

  const playTtsAudio = useCallback(
    async (
      text: string,
      target: "sentence" | "lookup_term" = "lookup_term",
      trigger: "explicit" | "auto" = "explicit",
    ) => {
      if (!text) return;
      recordArticleReviewInteraction();
      try {
        await ttsSessionRef.current!.play(text);
        if (
          isContentReviewMode &&
          reviewItemId !== null &&
          reviewSessionId !== null &&
          articleSourceId
        ) {
          reviewActivity.audioPlayed({
            sourceId: "mobile:reading-review",
            resource: {
              type: "article",
              id: articleSourceId,
              title: article?.title,
            },
            reviewItemId: String(reviewItemId),
            reviewMode: "reading",
            reviewSessionId: String(reviewSessionId),
            sequence: ++readingReviewContextSequenceRef.current,
            target,
            trigger,
            sentence: text,
          });
        }
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") return;
        console.error("TTS playback failed", e);
      }
    },
    [
      article?.title,
      articleSourceId,
      isContentReviewMode,
      recordArticleReviewInteraction,
      reviewItemId,
      reviewSessionId,
    ],
  );

  const handleWordClick = useCallback(
    (
      word: string,
      sentence: string,
      rendererSentenceIndex?: number,
      keyWord?: string,
      lookupOrigin?: LookupOrigin,
    ) => {
      recordArticleReviewInteraction();
      const normalizedText = word.toLowerCase().trim();
      const sentenceIndex = resolveMarkerModeSentenceIndex(
        rendererSentenceIndex,
        () => resolveSentenceIndex(sentence),
      );
      const normalizedSourceId = articleSourceId.trim();

      const tapMode = markerTapModeRef.current;
      const shouldOpenDictionary = shouldOpenDictionaryForReadingTap(tapMode);

      if (shouldOpenDictionary) {
        const contextStart = Math.max(0, sentenceIndex - 4);
        openReadingDictionaryTap({
          accessToken,
          openLookup: explainWordClick,
          openModal: () => setModalVisible(true),
          primeSseHeader: primeAuthenticatedSseHeaderFromToken,
          lookup: {
            text: word,
            sentence,
            keyWord,
            sceneKind: tapMode.isContentReviewMode ? "review" : "reading",
            source: {
              sourceType: "epub",
              resourceId: normalizedSourceId || null,
              sourceId: normalizedSourceId
                ? `${normalizedSourceId}:${sentenceIndex}`
                : null,
              sourceTitle: lookupSourceTitle,
              chapterTitle: article?.title || null,
            },
            location: { sentenceIndex },
            contextWindow: allSentences
              .slice(contextStart, sentenceIndex + 6)
              .map((text, offset) => ({
                text,
                index: contextStart + offset,
              })),
            lookupOrigin,
          },
        });
        if (normalizedSourceId) {
          recordMobileReadingLookupActivity({
            sourceId: "mobile:reading",
            resource: {
              type: "article",
              id: normalizedSourceId,
              title: article?.title,
            },
            term: normalizedText || word,
            sentenceIndex,
            sentence,
            keyWord,
          });
        }
      }

      trackEvent({
        event_name: "reading_word_tap",
        module: "reading",
        action: "word_tap",
        source_type: "reading",
        content_id: normalizedSourceId || id,
        attributes: {
          interaction_mode: tapMode.markerModeEnabled ? "marker" : "dictionary",
        },
      });
      trackWordClick();
      lastKnownSentenceIndexRef.current = sentenceIndex;

      if (autoPronounce) {
        playTtsAudio(word, "lookup_term", "auto");
      }

      const optimisticLookupInput = buildMarkerModeLookupInput({
        sourceId: normalizedSourceId,
        sentenceIndex,
        text: normalizedText,
        sentence,
      });

      if (!shouldOpenDictionary) {
        if (!optimisticLookupInput) {
          return;
        }

        scheduleDeferredMarkerWork(() => {
          setLookupItems((prev) =>
            upsertLookupItem(prev, optimisticLookupInput),
          );
          setLookupLoadFailed(false);

          void apiPost("/api/vocabulary/log", {
            word: optimisticLookupInput.text,
            context_sentence: sentence,
            source_type: article?.source_type || "epub",
            source_id: optimisticLookupInput.sourceId,
            sentence_index: optimisticLookupInput.sentenceIndex,
            ...(lookupSourceTitle ? { source_title: lookupSourceTitle } : {}),
            ...(article?.title ? { chapter_title: article.title } : {}),
          })
            .then((response) => {
              const lookupId =
                response && typeof response.id === "number"
                  ? response.id
                  : null;
              if (lookupId === null) {
                return;
              }
              setLookupItems((prev) =>
                attachLookupId(prev, optimisticLookupInput.key, lookupId),
              );
            })
            .catch((error) => {
              console.error("Failed to log marker-mode lookup", error);
            });

          if (markerModePrefetchExplanation) {
            prefetchContextExplanation(
              optimisticLookupInput.text,
              sentence,
              "default",
            );
          }
        });
        return;
      }

      if (tapMode.isContentReviewMode && normalizedSourceId) {
        if (reviewSessionId === null) {
          void showNativeAlert({
            title: "Review is starting",
            message: "Try this lookup again in a moment.",
          });
          return;
        }
        const nextSignals = addReadingReviewSignal(
          {},
          {
            sourceId: normalizedSourceId,
            sentenceIndex,
            sentence,
            text: normalizedText,
          },
        );
        const signal = Object.values(nextSignals)[0];
        if (!signal) return;
        setReviewSignals((prev) => ({
          ...prev,
          [signal.signal_key]: signal,
        }));
        setPendingReviewSignalWrites((count) => count + 1);
        void readingReviewApi
          .recordSignal(reviewSessionId, {
            unit_source_id: normalizedSourceId,
            sentence_index: signal.sentence_index,
            sentence_text: signal.sentence_text,
            query: signal.normalized_query,
            metadata: signal.metadata,
          })
          .then((persisted) => {
            setReviewSignals((prev) =>
              replaceReadingReviewSignal(prev, signal.signal_key, persisted),
            );
          })
          .catch((error) => {
            console.error("Failed to save mobile Reading Review signal", error);
            setReviewSignals((prev) =>
              removeReadingReviewSignal(prev, signal.signal_key),
            );
            void showNativeAlert({
              title: "Review signal not saved",
              message: "Please try this lookup again.",
            });
          })
          .finally(() => {
            setPendingReviewSignalWrites((count) => Math.max(0, count - 1));
          });
      }
    },
    [
      allSentences,
      articleSourceId,
      article?.source_type,
      article?.title,
      accessToken,
      autoPronounce,
      explainWordClick,
      id,
      markerModePrefetchExplanation,
      lookupSourceTitle,
      playTtsAudio,
      prefetchContextExplanation,
      resolveSentenceIndex,
      recordArticleReviewInteraction,
      reviewSessionId,
      scheduleDeferredMarkerWork,
      trackWordClick,
    ],
  );

  const handleSentenceClick = useCallback(
    (text: string, unclearInfo?: any) => {
      recordArticleReviewInteraction();
      trackEvent({
        event_name: "reading_sentence_tap",
        module: "reading",
        action: "sentence_tap",
        source_type: "reading",
        content_id: id,
      });
      setSelectedSentence(text);
      setSelectedUnclearInfo(unclearInfo || null);
      setInspectorVisible(true);
    },
    [id, recordArticleReviewInteraction],
  );

  const handleSentenceAssistanceRequested = useCallback(
    (
      stage: number,
      trigger: "inspector_opened" | "stage_selected" | "go_deeper",
    ) => {
      const resourceId = articleSourceId.trim() || String(id || "").trim();
      if (!resourceId) return;
      const sentenceIndex = Number(selectedUnclearInfo?.sentence_index);
      recordMobileReadingAssistanceActivity({
        sourceId: "mobile:reading",
        resource: {
          type: "article",
          id: resourceId,
          title: article?.title,
        },
        sentenceIndex: Number.isFinite(sentenceIndex)
          ? sentenceIndex
          : undefined,
        stage,
        trigger,
      });
      trackEvent({
        event_name: "reading_assistance_requested",
        module: "reading",
        action: "request_assistance",
        source_type: "reading",
        content_id: resourceId,
        count: stage,
        attributes: { trigger },
      });
    },
    [article?.title, articleSourceId, id, selectedUnclearInfo?.sentence_index],
  );

  const handleRendererSentencePress = useCallback(
    (text: string, _sentenceIndex: number, unclearInfo?: unknown) => {
      handleSentenceClick(text, unclearInfo);
    },
    [handleSentenceClick],
  );

  const handleToggleMarkerMode = useCallback(() => {
    const nextTapMode = getNextReadingMarkerTapMode({
      markerModeEnabled: markerTapModeRef.current.markerModeEnabled,
      isContentReviewMode,
    });
    markerTapModeRef.current = nextTapMode;
    setMarkerModeEnabled(nextTapMode.markerModeEnabled);
  }, [isContentReviewMode]);

  const handleImagePress = useCallback(
    (imageUrl: string, alt?: string, caption?: string) => {
      if (!imageUrl) {
        return;
      }
      setLightboxImage(imageUrl);
      setLightboxAltText(alt || null);
      setLightboxCaption(caption || null);
      setLightboxVisible(true);
    },
    [],
  );

  const handleMarkAsKnown = useCallback(
    async (word: string) => {
      const lowerWord = word.toLowerCase().trim().replace(/\s+/g, " ");
      if (!lowerWord) return;

      pendingMasteredRef.current.add(lowerWord);

      // Dismiss the modal and stop the explanation stream in an urgent update
      // before the article-wide highlight rebuild below; batching them into
      // one commit keeps the modal on screen until the full list re-render
      // finishes, which reads as the button hanging.
      setModalVisible(false);
      closeWordInspector();

      startTransition(() => {
        setLookupItems((prev) => removeKnownLookupItems(prev, lowerWord));
        setRenderLookupItems((prev) => removeKnownLookupItems(prev, lowerWord));
        setMasteredLookupTexts((prev) => new Set([...prev, lowerWord]));
        setSuppressedLookupTexts((prev) =>
          addSuppressedReadingHighlight(prev, lowerWord),
        );
      });

      // Clear the word from every sentence's local marker cache. Without this,
      // the per-sentence localStudyWordSet (populated by tap broadcast) keeps the
      // highlight visible whenever knownWords loses the word (e.g., on a later
      // lookup-logs refresh).
      broadcastReadingMarkerHighlightRemoval(lowerWord);

      try {
        await lexicalMasteryApi.set({ text: word, mastered: true });
        explainer.recordLookupInteraction({
          type: "vocabulary_mastery_changed",
          mastered: true,
        });
      } catch (e) {
        console.error("Failed to mark as known", e);
        setMasteredLookupTexts((prev) => {
          if (!prev.has(lowerWord)) return prev;
          const next = new Set(prev);
          next.delete(lowerWord);
          return next;
        });
        setSuppressedLookupTexts((prev) =>
          prev.includes(lowerWord)
            ? prev.filter((entry) => entry !== lowerWord)
            : prev,
        );
        const sourceId = articleSourceId.trim();
        if (sourceId) {
          void loadLookupItems(sourceId);
        }
        void showNativeAlert({
          title: "Word update failed",
          message: "Failed to mark word as known.",
        });
      } finally {
        pendingMasteredRef.current.delete(lowerWord);
      }
    },
    [
      articleSourceId,
      closeWordInspector,
      explainer.recordLookupInteraction,
      loadLookupItems,
    ],
  );

  const handleAddToReview = useCallback(
    async (word: string) => {
      setModalVisible(false);
      closeWordInspector();
      try {
        await explainer.addToReview(word);
      } catch (e) {
        console.error("Failed to add word to review", e);
        void showNativeAlert({
          title: "Review update failed",
          message: "Failed to add word to review.",
        });
      }
    },
    [closeWordInspector, explainer.addToReview],
  );

  const handleCloseModal = () => {
    setModalVisible(false);
    explainer.closeInspector();
  };

  const handleNavigateToSourceId = useCallback(
    (sourceId: string) => {
      router.replace(
        buildReadingArticleRoute(sourceId, lookupSourceTitle) as never,
      );
    },
    [lookupSourceTitle, router],
  );

  const handleLookupPress = useCallback(
    (item: ReadingLookupItem) => {
      claimReaderProgressOwnership();
      setLookupVisible(false);
      lastKnownSentenceIndexRef.current = item.sentenceIndex;
      rendererRef.current?.jumpToSentence(item.sentenceIndex);
    },
    [claimReaderProgressOwnership],
  );

  const handleReviewJumpToSentence = useCallback(
    (sentenceIndex: number) => {
      recordArticleReviewInteraction();
      setReviewSheetVisible(false);
      setReviewHighlightCursor(sentenceIndex);
      lastKnownSentenceIndexRef.current = sentenceIndex;
      jumpToReadingReviewSentence({
        renderer: rendererRef.current,
        sentenceIndex,
      });
    },
    [recordArticleReviewInteraction],
  );

  const handleTocSelect = useCallback(
    (sourceId: string, actionType: "current" | "navigate") => {
      if (actionType === "current" || sourceId === articleSourceId) {
        claimReaderProgressOwnership();
        if (isPageReader) {
          pageRendererRef.current?.jumpToPage(0);
        } else {
          rendererRef.current?.jumpToSentence(0);
        }
        return;
      }
      handleNavigateToSourceId(sourceId);
    },
    [
      articleSourceId,
      claimReaderProgressOwnership,
      handleNavigateToSourceId,
      isPageReader,
    ],
  );

  const handleDeleteLookupItem = useCallback(
    async (item: ReadingLookupItem) => {
      const normalizedText = item.text.toLowerCase().trim();
      const previousItems = lookupItems;
      const previousRenderItems = renderLookupItems;

      setLookupItems((prev) => prev.filter((entry) => entry.key !== item.key));
      setRenderLookupItems((prev) =>
        prev.filter((entry) => entry.key !== item.key),
      );
      setSuppressedLookupTexts((prev) =>
        prev.includes(normalizedText) ? prev : [...prev, normalizedText],
      );

      if (!item.id) {
        return;
      }

      try {
        const params = new URLSearchParams();
        const normalizedSourceId = articleSourceId.trim();
        if (normalizedSourceId) {
          params.set("current_source_id", normalizedSourceId);
        }
        const currentSentenceIndex = findUniqueSentenceIndex(item.sentence);
        if (currentSentenceIndex !== null) {
          params.set("current_sentence_index", String(currentSentenceIndex));
        }
        const query = params.toString();
        await apiDelete(
          `/api/vocabulary/logs/${item.id}${query ? `?${query}` : ""}`,
        );
        void refetch();
      } catch (error) {
        console.error("Failed to delete lookup", error);
        setLookupItems(previousItems);
        setRenderLookupItems(previousRenderItems);
        setSuppressedLookupTexts((prev) =>
          prev.filter((entry) => entry !== normalizedText),
        );
        void showNativeAlert({
          title: "Lookup update failed",
          message: "Failed to delete lookup record.",
        });
      }
    },
    [
      articleSourceId,
      findUniqueSentenceIndex,
      lookupItems,
      refetch,
      renderLookupItems,
    ],
  );

  useEffect(() => {
    const normalizedSourceId = articleSourceId.trim();
    const appliedRestoreKey = restoreRequestKey || normalizedSourceId;
    if (
      isPageReader ||
      !normalizedSourceId ||
      normalizedArticleNodes.nodes.length === 0
    ) {
      return;
    }

    if (interruptedRestoreKeyRef.current === appliedRestoreKey) {
      resumedSourceRef.current = appliedRestoreKey;
      provisionalRestoreRef.current = null;
      return;
    }

    const provisionalRestore = provisionalRestoreRef.current;
    const provisionalSentenceIndex =
      provisionalRestore?.requestKey === appliedRestoreKey
        ? provisionalRestore.sentenceIndex
        : null;
    const restoreDecision = getReaderInitialRestoreDecision({
      hasAppliedResume: resumedSourceRef.current === appliedRestoreKey,
      provisionalSentenceIndex,
      readerBootstrapReady,
      resumeSentenceIndex,
    });

    if (
      restoreDecision === "none" ||
      restoreDecision === "wait-for-bootstrap"
    ) {
      return;
    }
    if (restoreDecision === "commit-provisional") {
      resumedSourceRef.current = appliedRestoreKey;
      provisionalRestoreRef.current = null;
      return;
    }

    const restorePlan = getReaderLoadRestorePlan({
      currentSentenceIndex: null,
      resumeAnchor,
      hasAppliedResume: false,
      shouldRestoreCurrentSentence: false,
    });
    if (restorePlan === null) {
      return;
    }

    const restoreAttempt = restoreAttemptRef.current + 1;
    restoreAttemptRef.current = restoreAttempt;
    const applyRestore = () => {
      pendingInitialResumeRef.current = null;
      if (
        restoreAttemptRef.current !== restoreAttempt ||
        interruptedRestoreKeyRef.current === appliedRestoreKey
      ) {
        return;
      }

      setRestorePhase("restoring");
      lastKnownSentenceIndexRef.current = restorePlan.sentenceIndex;
      setRichWindowAnchorIndex((previous) =>
        previous === restorePlan.sentenceIndex
          ? previous
          : restorePlan.sentenceIndex,
      );
      setInteractiveSentenceAnchorIndex((previous) =>
        previous === restorePlan.sentenceIndex
          ? previous
          : restorePlan.sentenceIndex,
      );
      setCriticalSentenceRange(
        buildSentenceRangeAroundIndex(
          restorePlan.sentenceIndex,
          allSentences.length,
          CRITICAL_COLLOCATION_BEFORE,
          CRITICAL_COLLOCATION_AFTER,
        ),
      );
      setVisibleSentenceIndex((previous) =>
        previous === restorePlan.sentenceIndex
          ? previous
          : restorePlan.sentenceIndex,
      );

      if (readerBootstrapReady) {
        loadReaderCollocationWindowAtIndex(restorePlan.sentenceIndex, {
          reason: "restore-bootstrap",
        });
      }

      if (restoreDecision === "restore-provisional") {
        provisionalRestoreRef.current = {
          requestKey: appliedRestoreKey,
          sentenceIndex: restorePlan.sentenceIndex,
        };
      } else {
        provisionalRestoreRef.current = null;
        resumedSourceRef.current = appliedRestoreKey;
      }

      const jumpToRestoredSentence = () => {
        if (
          restoreAttemptRef.current !== restoreAttempt ||
          interruptedRestoreKeyRef.current === appliedRestoreKey
        ) {
          return;
        }
        rendererRef.current?.jumpToSentence(restorePlan.sentenceIndex, {
          animated: restorePlan.behavior !== "auto",
          align: "center",
          waitForTargetLayout: true,
          onSettled: markRestoreSettled,
        });
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(jumpToRestoredSentence);
      } else {
        setTimeout(jumpToRestoredSentence, 0);
      }
    };

    if (restorePlan.waitForInteractions) {
      pendingInitialResumeRef.current?.cancel?.();
      pendingInitialResumeRef.current =
        InteractionManager.runAfterInteractions(applyRestore);

      return () => {
        pendingInitialResumeRef.current?.cancel?.();
        pendingInitialResumeRef.current = null;
      };
    }

    applyRestore();
    return undefined;
  }, [
    allSentences.length,
    articleSourceId,
    isPageReader,
    loadReaderCollocationWindowAtIndex,
    markRestoreSettled,
    normalizedArticleNodes.nodes.length,
    readerBootstrapReady,
    resumeAnchor,
    resumeSentenceIndex,
    restoreRequestKey,
    setRestorePhase,
  ]);

  useEffect(() => {
    const normalizedSourceId = articleSourceId.trim();
    const appliedRestoreKey = restoreRequestKey || normalizedSourceId;
    if (
      !isPageReader ||
      !readerBootstrapReady ||
      resumePageIndex === null ||
      !normalizedSourceId ||
      resumedSourceRef.current === appliedRestoreKey
    ) {
      return;
    }

    setRestorePhase("restoring");
    resumedSourceRef.current = appliedRestoreKey;
    markRestoreSettled();
  }, [
    articleSourceId,
    isPageReader,
    markRestoreSettled,
    readerBootstrapReady,
    resumePageIndex,
    restoreRequestKey,
    setRestorePhase,
  ]);

  const handleDictionaryUserActivity = useCallback(() => {
    trackDictionaryInteraction();
    recordArticleReviewInteraction();
  }, [recordArticleReviewInteraction, trackDictionaryInteraction]);

  const handleToggleCollocationBootstrapNextOpen = useCallback(() => {
    const nextMode = readingCollocationBootstrapEnabled ? "off" : "on";
    mobileStorage.setItem(READING_COLLOCATION_BOOTSTRAP_PREVIEW_KEY, nextMode);
    void showNativeAlert({
      title: "Preview mode saved",
      message: `Collocation bootstrap will be ${nextMode.toUpperCase()} after you completely close and reopen the app.`,
    });
  }, [readingCollocationBootstrapEnabled]);

  if (fallbackReason !== "ready") {
    return (
      <>
        <Stack.Screen options={{ headerShown: false }} />
        <MobileReadingLoadState
          error={error}
          isMigrationBlocked={errorCode === "epub_migration_blocked"}
          onRetry={() => {
            void refetch();
          }}
          onBack={() => void returnToReadingReview()}
        />
      </>
    );
  }

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      style={surfaceStyles.page}
      onTouchStart={recordArticleReviewInteraction}
    >
      <Stack.Screen options={{ headerShown: false }} />

      <MobileReadingToolbar
        effectiveMarkerModeEnabled={effectiveMarkerModeEnabled}
        isContentReviewMode={isContentReviewMode}
        readerChromeState={readerChromeState}
        readingSentenceStudySourceId={readingSentenceStudySourceId}
        showHighlights={showHighlights}
        tocItemsCount={tocItems.length}
        tocNavigableCount={tocNavigableCount}
        onBack={() => void returnToReadingReview()}
        onOpenSentenceStudy={() => {
          if (!readingSentenceStudySourceId) return;
          router.push(
            `/study/${encodeURIComponent(readingSentenceStudySourceId)}`,
          );
          trackEvent({
            event_name: "reading_open_sentence_study",
            module: "reading",
            action: "open_sentence_study",
            source_type: "reading",
            content_id: readingSentenceStudySourceId,
          });
        }}
        onOpenToc={() => setTocVisible(true)}
        onToggleHighlights={() => setShowHighlights((prev) => !prev)}
        onToggleMarkerMode={handleToggleMarkerMode}
      />

      {/* Native Reading Renderer */}
      <View className="flex-1 bg-surface-canvas" style={surfaceStyles.page}>
        {isPageReader ? (
          <NativePageReadingRenderer
            ref={pageRendererRef}
            key={articleSourceId}
            nodes={normalizedArticleNodes.nodes}
            sourceId={articleSourceId}
            baseUrl={getApiBaseUrl()}
            accessToken={accessToken}
            initialPageIndex={resumePageIndex}
            previousSection={
              previousPageSection
                ? {
                    title: previousPageSection.item.title,
                    sourceId: previousPageSection.sourceId,
                  }
                : null
            }
            nextSection={
              nextPageSection
                ? {
                    title: nextPageSection.item.title,
                    sourceId: nextPageSection.sourceId,
                  }
                : null
            }
            onNavigateToSection={handleNavigateToSourceId}
            onImagePress={handleImagePress}
            onVisiblePageChange={handleVisiblePageChange}
          />
        ) : shouldUsePinnedReadingRenderer ? (
          <NativePinnedReadingRenderer
            key={articleSourceId}
            ref={rendererRef}
            nodes={normalizedArticleNodes.nodes}
            sentenceToNodeIndex={normalizedArticleNodes.sentenceToNodeIndex}
            collocationStore={filteredCollocationStore}
            sourceId={articleSourceId}
            baseUrl={getApiBaseUrl()}
            accessToken={accessToken}
            showHighlights={showHighlights}
            interactiveLookupScope={isContentReviewMode ? "highlighted" : "all"}
            emphasizedStudyWordSet={reviewTargetStudySets.wordSet}
            emphasizedStudyPhraseSet={reviewTargetStudySets.phraseSet}
            highlightSet={visibleHighlightSet}
            studyWordSet={renderArticle?.studyWordSet}
            studyPhraseSet={renderArticle?.studyPhraseSet}
            wordbookPhraseSet={activeWordbookPhraseSet}
            knownWords={effectiveKnownWords}
            unclearSentenceMap={renderArticle?.unclearSentenceMap}
            onWordPress={handleWordClick}
            onSentencePress={handleRendererSentencePress}
            onImagePress={handleImagePress}
            onVisibleSentenceChange={handleVisibleSentenceChange}
            onViewableSentenceAnchorChange={handleViewableSentenceAnchorChange}
            onViewableItemRangeChange={handleViewableItemRangeChange}
            onScrollActivityChange={handleReaderScrollActivityChange}
            initialSentenceIndex={resumeSentenceIndex}
            nextSection={proseNextSection}
            onNavigateToSection={handleNavigateToSourceId}
          />
        ) : (
          <NativeReadingRenderer
            key={articleSourceId}
            ref={rendererRef}
            nodes={normalizedArticleNodes.nodes}
            sentenceToNodeIndex={normalizedArticleNodes.sentenceToNodeIndex}
            collocationStore={filteredCollocationStore}
            richSentenceWindow={richSentenceWindow}
            criticalSentenceRange={criticalSentenceRange}
            restoreLayoutLockRange={restoreLayoutLockRange}
            onUserScrollBegin={handleReaderUserScrollBegin}
            interactiveSentenceIndex={interactiveSentenceIndex}
            sourceId={articleSourceId}
            baseUrl={getApiBaseUrl()}
            accessToken={accessToken}
            showHighlights={showHighlights}
            interactiveLookupScope={isContentReviewMode ? "highlighted" : "all"}
            emphasizedStudyWordSet={reviewTargetStudySets.wordSet}
            emphasizedStudyPhraseSet={reviewTargetStudySets.phraseSet}
            highlightSet={visibleHighlightSet}
            studyWordSet={renderArticle?.studyWordSet}
            studyPhraseSet={renderArticle?.studyPhraseSet}
            wordbookPhraseSet={activeWordbookPhraseSet}
            knownWords={effectiveKnownWords}
            unclearSentenceMap={renderArticle?.unclearSentenceMap}
            onWordPress={handleWordClick}
            onSentencePress={handleRendererSentencePress}
            onImagePress={handleImagePress}
            onVisibleSentenceChange={handleVisibleSentenceChange}
            onViewableSentenceAnchorChange={handleViewableSentenceAnchorChange}
            onViewableItemRangeChange={handleViewableItemRangeChange}
            onScrollActivityChange={handleReaderScrollActivityChange}
            initialSentenceIndex={resumeSentenceIndex}
            nextSection={proseNextSection}
            onNavigateToSection={handleNavigateToSourceId}
          />
        )}
        {isWaitingForReviewSessionPosition ? (
          <View
            testID="reading-review-position-loading"
            className="absolute inset-0 items-center justify-center bg-surface-canvas"
            style={surfaceStyles.page}
          >
            <ActivityIndicator
              size="large"
              color={colorTokens.action.primaryBg}
            />
            <Text className="mt-3 text-xs font-semibold text-text-secondary">
              Opening review...
            </Text>
          </View>
        ) : null}
      </View>

      {isContentReviewMode && !isWaitingForReviewSessionPosition ? (
        <View className="absolute bottom-6 left-4 right-4 gap-2">
          <ReadingReviewHighlightNavigation
            previousTarget={reviewHighlightNavigationTargets.previous}
            nextTarget={reviewHighlightNavigationTargets.next}
            onJumpToSentence={handleReviewJumpToSentence}
          />
          <TouchableOpacity
            accessibilityLabel="Open article review drawer"
            activeOpacity={1}
            className="flex-row items-center justify-between rounded-2xl border border-border-default bg-surface-raised px-4 py-3 shadow-lg"
            style={nativeWindFallbacks.borderDefault}
            onPress={() => setReviewSheetVisible(true)}
          >
            <View className="flex-1 min-w-0 pr-3">
              <Text className="text-[10px] uppercase tracking-wider text-text-muted font-bold">
                Article Review
              </Text>
              <Text
                className="mt-1 text-xs leading-5 text-text-secondary"
                numberOfLines={1}
              >
                {isReviewSessionLoading
                  ? "Starting review session..."
                  : reviewSessionId
                    ? `${reviewAgendaItems.length} target${reviewAgendaItems.length === 1 ? "" : "s"} · ${reviewSignalsList.length} lookup${reviewSignalsList.length === 1 ? "" : "s"} saved`
                    : "Session unavailable"}
              </Text>
            </View>
            <View className="flex-row items-center rounded-full bg-action-primary-bg px-3 py-2">
              <ListChecks color={colorTokens.text.inverse} size={16} />
              <Text className="ml-2 text-[11px] font-bold uppercase text-text-inverse">
                Open
              </Text>
            </View>
          </TouchableOpacity>
        </View>
      ) : null}

      {readerChromeState.showTextLearningControls && !isContentReviewMode ? (
        <TouchableOpacity
          accessibilityLabel={formatLookupButtonLabel(
            lookupItems.length,
            isLookupItemsLoading,
          )}
          className="items-center gap-1 border border-r-0 border-border-default bg-surface-card px-2 py-2"
          style={[
            nativeWindFallbacks.borderDefault,
            getReadingLookupTriggerStyle(),
          ]}
          onPress={() => setLookupVisible(true)}
        >
          <ListChecks color={colorTokens.text.secondary} size={17} />
          <Text className="text-text-muted font-bold text-[10px]">
            {isLookupItemsLoading ? "..." : lookupItems.length}
          </Text>
          <ChevronLeft color={colorTokens.text.secondary} size={15} />
        </TouchableOpacity>
      ) : null}

      {!isContentReviewMode && !isPageReader ? (
        <TouchableOpacity
          className="absolute bottom-6 right-4 rounded-full border border-border-default bg-surface-raised px-3 py-2"
          style={nativeWindFallbacks.borderDefault}
          onPress={() => rendererRef.current?.jumpToSentence(0)}
        >
          <Text className="text-text-secondary text-[10px] font-bold uppercase">
            Top
          </Text>
        </TouchableOpacity>
      ) : null}

      <ReadingCollocationDiagnostics
        visible={
          READING_COLLOCATION_DIAGNOSTICS_ENABLED &&
          readingCollocationBootstrapEligible &&
          !isContentReviewMode &&
          !isPageReader
        }
        sourceId={articleSourceId}
        bootstrapEnabled={readingCollocationBootstrapEnabled}
        snapshot={article?.collocation_bootstrap}
        request={article?.readerDiagnostics}
        loader={collocationLoaderDiagnostics}
        onToggleNextOpen={handleToggleCollocationBootstrapNextOpen}
      />

      <ReadingTocSheet
        visible={tocVisible}
        toc={tocItems}
        currentSourceId={articleSourceId}
        tocProgressBySourceId={tocProgressBySourceId}
        onClose={() => setTocVisible(false)}
        onSelectSourceId={handleTocSelect}
      />

      <ReadingLookupSheet
        visible={lookupVisible}
        items={lookupItems}
        loadFailed={lookupLoadFailed}
        onClose={() => setLookupVisible(false)}
        onJumpToSentence={(sentenceIndex, sourceId) => {
          const item = lookupItems.find(
            (entry) =>
              entry.sentenceIndex === sentenceIndex &&
              entry.sourceId === sourceId,
          );
          if (item) {
            handleLookupPress(item);
          }
        }}
        onDeleteItem={(item) => {
          void handleDeleteLookupItem(item);
        }}
      />

      {isContentReviewMode ? (
        <ReadingReviewSheet
          visible={reviewSheetVisible}
          title={article?.title || "Article review"}
          reviewSessionId={reviewSessionId}
          isReviewSessionLoading={isReviewSessionLoading}
          isReviewSubmitting={
            isReviewSubmitting || pendingReviewSignalWrites > 0
          }
          targets={reviewAgendaItems}
          savedLookupCount={reviewSignalsList.length}
          onClose={() => setReviewSheetVisible(false)}
          onJumpToSentence={handleReviewJumpToSentence}
          onComplete={() => void completeContentReview()}
          onUserActivity={recordArticleReviewInteraction}
        />
      ) : null}

      {/* Dictionary Modal */}
      <DictionaryModal
        visible={modalVisible}
        onClose={handleCloseModal}
        inspectorData={explainer.inspectorData}
        contextExplanation={explainer.contextExplanation}
        isInspecting={explainer.isInspecting}
        isExplaining={explainer.isExplaining}
        selectedWord={explainer.selectedWord}
        explainStyle={explainer.explainStyle}
        generatedImage={explainer.generatedImage}
        isGeneratingImage={explainer.isGeneratingImage}
        imagePrompt={explainer.imagePrompt}
        onExplainStyle={explainer.changeExplainStyle}
        onGenerateImage={explainer.generateImage}
        onMarkAsKnown={handleMarkAsKnown}
        onAddToReview={handleAddToReview}
        showVocabularyActions={!isContentReviewMode}
        onPlayAudio={(text) => playTtsAudio(text, "lookup_term", "explicit")}
        onLookupInteraction={explainer.recordLookupInteraction}
        onLookupTerm={(term, origin) =>
          handleWordClick(
            term,
            explainer.currentSentenceContext || "",
            lastKnownSentenceIndexRef.current ?? undefined,
            term,
            origin,
          )
        }
        onUserActivity={handleDictionaryUserActivity}
        currentSentenceContext={explainer.currentSentenceContext}
        lookupSourceMeta={{
          sourceType: "epub",
          sourceId: articleSourceId || null,
          sourceTitle: lookupSourceTitle,
          chapterTitle: article?.title || null,
        }}
        contextualLookupSessionKey={explainer.contextualLookupSession?.key}
        conversation={
          explainer.contextualLookupSession ? explainer.conversation : undefined
        }
      />

      {/* Sentence Inspector Modal */}
      <SentenceInspectorModal
        visible={inspectorVisible}
        onClose={() => {
          setInspectorVisible(false);
          setSelectedUnclearInfo(null);
        }}
        sentence={selectedSentence}
        unclearType={selectedUnclearInfo?.unclear_choice}
        onAssistanceRequested={handleSentenceAssistanceRequested}
      />

      {/* Image Lightbox */}
      <ImageLightbox
        visible={lightboxVisible}
        imageUrl={lightboxImage}
        altText={lightboxAltText}
        caption={lightboxCaption}
        onClose={() => {
          setLightboxVisible(false);
          setLightboxAltText(null);
          setLightboxCaption(null);
        }}
      />
    </SafeAreaView>
  );
}

export default ReadingScreen;
