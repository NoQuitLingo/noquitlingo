import {
  View,
  Text,
  ActivityIndicator,
  TouchableOpacity,
  Alert,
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
  filterCollocationsByLevel,
  buildEnrichedEpubToc,
  countNavigableEpubTocItems,
  getAdjacentNavigableEpubTocItems,
  type EpubTocItem,
  type LookupOrigin,
} from "@lumoralingo/shared";
import useWordExplainer from "../../src/hooks/useWordExplainer";
import type { LookupLoggedPayload } from "../../src/hooks/useWordExplainer";
import {
  proficiencyApi,
  apiDelete,
  apiGet,
  apiPost,
  authService,
  contentReviewApi,
  readingApi,
  reviewApi,
} from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import {
  extractCustomWordbookHighlights,
  toCustomWordbookSet,
} from "../../src/utils/customWordbook";
import { DictionaryModal } from "../../src/components/DictionaryModal";
import { SentenceInspectorModal } from "../../src/components/SentenceInspectorModal";
import ImageLightbox from "../../src/components/ImageLightbox";
import { trackEvent, trackScreenView } from "../../src/utils/analyticsTracker";
import { getApiBaseUrl } from "../../src/lib/platform-init";
import { primeAuthenticatedSseHeaderFromToken } from "../../src/lib/sseAuthCache";
import {
  playAuthenticatedTts,
  stopTtsPlayback,
} from "../../src/utils/ttsAudio";
import {
  useRef,
  useState,
  useEffect,
  useCallback,
  useMemo,
  startTransition,
} from "react";
import { ChevronLeft, ListChecks } from "lucide-react-native";
import type { AudioPlayer } from "expo-audio";
import {
  attachLookupId,
  filterOutMasteredLookupItems,
  getMasteredLookupTexts,
  mapReadingLookupLogsToItems,
  removeKnownLookupItems,
  shouldFetchNextLookupLogPage,
  type ReadingLookupItem,
  type ReadingLookupLogItem,
  upsertLookupItem,
} from "../../src/features/reading/lookupItems";
import {
  addReadingReviewSignal,
  reviewSignalsToLookupItems,
  type ReadingReviewSignalMap,
} from "../../src/features/reading/readingReviewSignals";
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
import { buildLookupReviewPayload } from "../../src/features/reading/readingAutoReview";
import { getNextReadingContentReviewRoute } from "../../src/features/reading/readingEntryRoute";
import {
  formatLookupButtonLabel,
  getReadingLookupTriggerStyle,
} from "../../src/features/reading/readingHeader";
import { resolveReadingSentenceStudySourceId } from "../../src/features/reading/readingSentenceStudy";
import {
  canStartReaderCollocationLoading,
  getInitialReaderCollocationSentences,
  getReaderCollocationPrefetchSentences,
  getReaderLoadRestorePlan,
  getReaderRichSentenceWindow,
  getResumeAnchor,
  scheduleReaderRestoreSettled,
  shouldSuppressAnchorReportForRestore,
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
import {
  NativePageReadingRenderer,
  type NativePageReadingSection,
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
import {
  ReadingTocSheet,
  type ReadingTocProgress,
} from "../../src/features/reading/native/ReadingTocSheet";
import { mobileRoutes } from "../../src/navigation/routes";
import { nativeWindFallbacks } from "../../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../../src/styles/surfaces";
import { colorTokens } from "../../src/styles/tokens";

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

const buildReadingTocProgressMap = (
  units: ReadingUnitProgressItem[],
): Record<string, ReadingTocProgress> => {
  const progressBySourceId: Record<string, ReadingTocProgress> = {};
  units.forEach((unit) => {
    const sourceId = unit.source_id?.trim();
    if (!sourceId) return;
    const total = Math.max(
      Number(unit.content_progress?.total) || 0,
      Number(unit.reading_progress?.total) || 0,
      Number(unit.progress_total) || 0,
      Number(unit.sentence_count) || 0,
    );
    const current = Math.max(
      Number(unit.content_progress?.current_index) || 0,
      Number(unit.reading_progress?.current_index) || 0,
    );
    progressBySourceId[sourceId] = {
      status: unit.status,
      progressPercent:
        total > 0
          ? Math.round(Math.min(100, Math.max(0, (current / total) * 100)))
          : null,
    };
  });
  return progressBySourceId;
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

  const anchor = Math.min(Math.max(Math.floor(sentenceIndex), 0), sentenceCount - 1);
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
  const { id, review_item_id, review_mode, resume, resume_nonce, renderer } =
    useLocalSearchParams<{
      id: string;
      review_item_id?: string;
      review_mode?: string;
      resume?: string;
      resume_nonce?: string;
      renderer?: string;
    }>();
  const router = useRouter();
  const isContentReviewMode =
    review_mode === "content_review" && Boolean(review_item_id);
  const reviewItemId = review_item_id ? Number(review_item_id) : null;

  useEffect(() => {
    if (!id) return;
    trackScreenView("reading_detail", { content_id: id });
  }, [id]);

  // Hooks
  const { article, isLoading, isFetching, tracker, refetch } =
    useArticleReader(id);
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

  const autoAddLookupToReview = useSettingsStore(
    (state) => state.autoAddLookupToReview,
  );
  const autoPronounce = useSettingsStore((state) => state.autoPronounce);
  const markerModePrefetchExplanation = useSettingsStore(
    (state) => state.markerModePrefetchExplanation,
  );
  const collocationDisplayLevel = useSettingsStore(
    (state) => state.collocationDisplayLevel || "core",
  );
  const setCollocationDisplayLevel = useSettingsStore(
    (state) => state.setCollocationDisplayLevel,
  );
  const activeWordbookWords = useSettingsStore(
    (state) => state.activeWordbookWords,
  );
  const {
    collocationStore,
    loadCollocations,
    prefetchCollocations,
  } = useCollocationLoader({
    enabled: !!article,
    prefetchAhead: 24,
    publishBatchSize: 5,
    publishCacheVersion: false,
    publishLoading: false,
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
  const [isReviewSessionLoading, setIsReviewSessionLoading] = useState(false);
  const [isReviewSubmitting, setIsReviewSubmitting] = useState(false);
  const [reviewSignals, setReviewSignals] = useState<ReadingReviewSignalMap>(
    {},
  );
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
  const [restorePhase, setRestorePhaseState] =
    useState<ReaderRestorePhase>("idle");
  const [articleFetchSettledSourceId, setArticleFetchSettledSourceId] =
    useState("");
  const effectiveMarkerModeEnabled = !isContentReviewMode && markerModeEnabled;

  const returnToReadingReview = useCallback(() => {
    router.replace(mobileRoutes.tabReview({ tab: "reading" }) as never);
  }, [router]);

  const reviewSignalsList = useMemo(
    () => Object.values(reviewSignals),
    [reviewSignals],
  );

  useEffect(() => {
    setReviewSessionId(null);
    setReviewSignals({});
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
    void contentReviewApi
      .startSession(reviewItemId)
      .then((response) => {
        if (cancelled) return;
        const nextSessionId = Number(response.review_session_id);
        if (!Number.isFinite(nextSessionId)) {
          throw new Error("Missing review_session_id");
        }
        setReviewSessionId(nextSessionId);
      })
      .catch((error) => {
        console.error("Failed to start mobile reading review session", error);
        if (!cancelled) {
          Alert.alert("Review unavailable", "Could not start reading review.");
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
    setIsReviewSubmitting(true);
    try {
      await contentReviewApi.completeItem(reviewItemId, {
        review_session_id: reviewSessionId,
        signal_count: reviewSignalsList.length,
        signals: reviewSignalsList,
        result_summary: {
          source_id: article?.source_id || id || "",
          title: article?.title || "",
          signal_count: reviewSignalsList.length,
        },
      });
      const fallbackRoute = mobileRoutes.tabReview({ tab: "reading" });
      let nextRoute = fallbackRoute;
      try {
        const queue = await contentReviewApi.getQueue("reading", 2);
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
      Alert.alert("Failed", "Could not complete reading review.");
    } finally {
      setIsReviewSubmitting(false);
    }
  }, [
    article?.source_id,
    article?.title,
    id,
    isContentReviewMode,
    router,
    reviewItemId,
    reviewSessionId,
    reviewSignalsList,
  ]);

  const abandonContentReview = useCallback(async () => {
    if (
      !isContentReviewMode ||
      reviewItemId === null ||
      reviewSessionId === null
    ) {
      return;
    }

    setIsReviewSubmitting(true);
    try {
      await contentReviewApi.abandonItem(reviewItemId, {
        review_session_id: reviewSessionId,
        result_summary: {
          source_id: article?.source_id || id || "",
          title: article?.title || "",
          signal_count: reviewSignalsList.length,
          reason: "manual_abandon",
        },
      });
      returnToReadingReview();
    } catch (error) {
      console.error("Failed to abandon mobile reading review", error);
      Alert.alert("Failed", "Could not abandon reading review.");
    } finally {
      setIsReviewSubmitting(false);
    }
  }, [
    article?.source_id,
    article?.title,
    id,
    isContentReviewMode,
    returnToReadingReview,
    reviewItemId,
    reviewSessionId,
    reviewSignalsList.length,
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
  const audioRef = useRef<AudioPlayer | null>(null);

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
  // Words currently in-flight to `proficiencyApi.updateWordStatus(..., "mastered")`.
  // Why: avoid a race where a server-side log refresh runs before the proficiency
  // PUT commits and overwrites the optimistic "mastered" set with stale data.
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
      void stopTtsPlayback(audioRef.current);
      audioRef.current = null;
      deferredMarkerHandlesRef.current.forEach((handle) => handle.cancel?.());
      deferredMarkerHandlesRef.current.clear();
      clearPendingReaderCollocationWindow();
      restoreSettleCancelRef.current?.();
      restoreSettleCancelRef.current = null;
    };
  }, [clearPendingReaderCollocationWindow]);

  const allSentences = useMemo(() => {
    if (!article?.blocks) return [] as string[];
    const sentences: string[] = [];
    article.blocks.forEach((block) => {
      if (block.type === "paragraph" && Array.isArray(block.sentences)) {
        block.sentences.forEach((sentence) => {
          if (sentence && sentence.trim()) {
            sentences.push(sentence);
          }
        });
      }
    });
    return sentences;
  }, [article?.blocks]);

  const articleSourceId = useMemo(() => {
    if (article?.source_id) {
      return article.source_id;
    }
    return id || "";
  }, [article?.source_id, id]);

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
    const value = article?.metadata?.source_item_id || article?.metadata?.filename;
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
          ? ((response as { units: ReadingUnitProgressItem[] }).units)
          : [];
        setTocUnits(
          units.filter(
            (unit): unit is ReadingTocUnitItem =>
              typeof unit.title === "string" && unit.title.trim().length > 0,
          ),
        );
        setTocProgressBySourceId(buildReadingTocProgressMap(units));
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

  // O(1) sentence lookup; resolveSentenceIndex runs once per lookup log when
  // mapping logs to items, and a linear scan over a long book's sentences for
  // every log blocks the JS thread while the explanation stream is active.
  const sentenceIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    allSentences.forEach((sentence, index) => {
      const key = sentence.replace(/\s+/g, " ").trim();
      if (key && !map.has(key)) {
        map.set(key, index);
      }
    });
    return map;
  }, [allSentences]);

  const resolveSentenceIndex = useCallback(
    (sentence: string) => {
      const normalizedSentence = sentence.replace(/\s+/g, " ").trim();
      if (!normalizedSentence) {
        return 0;
      }
      return sentenceIndexMap.get(normalizedSentence) ?? 0;
    },
    [sentenceIndexMap],
  );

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
            : new Set<string>([
                ...serverMasteredTexts,
                ...pendingMastered,
              ]);
        const baseMapped = filterOutMasteredLookupItems(
          mapReadingLookupLogsToItems(logs, resolveSentenceIndex, sourceId),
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
    [resolveSentenceIndex],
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
      if (autoAddLookupToReview) {
        const sentence = payload.contextSentence || "";
        const reviewPayload = buildLookupReviewPayload({
          sourceId,
          sentenceIndex: resolveSentenceIndex(sentence),
          sentence,
          text: payload.selectedText || payload.lookupWord,
        });
        if (reviewPayload) {
          void reviewApi.create(reviewPayload).catch((error) => {
            console.error("Failed to auto-add lookup to review", error);
          });
        }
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
      autoAddLookupToReview,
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
  const explainWordClick = explainer.handleWordClick;
  const prefetchContextExplanation = explainer.prefetchContextExplanation;
  const closeWordInspector = explainer.closeInspector;

  // Article review lookups are session-only and never written to the global
  // vocabulary log (see handleLookupLogged + logLookups). Feed the collected
  // review signals into the render article so looked-up words and phrases still
  // highlight exactly like normal reading, without a global-log round trip.
  const reviewSignalLookupItems = useMemo<ReadingLookupItem[]>(() => {
    if (!isContentReviewMode) {
      return [];
    }
    return reviewSignalsToLookupItems(reviewSignalsList, articleSourceId);
  }, [articleSourceId, isContentReviewMode, reviewSignalsList]);

  const effectiveLookupItems = useMemo(
    () =>
      reviewSignalLookupItems.length > 0
        ? [...renderLookupItems, ...reviewSignalLookupItems]
        : renderLookupItems,
    [renderLookupItems, reviewSignalLookupItems],
  );

  const renderArticle = useMemo(
    () =>
      buildReadingRenderArticle(
        article,
        effectiveLookupItems,
        suppressedLookupTextSet,
      ),
    [article, effectiveLookupItems, suppressedLookupTextSet],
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
  const resumeSentenceIndex =
    resumeAnchor?.kind === "sentence" ? resumeAnchor.index : null;
  const resumePageIndex =
    resumeAnchor?.kind === "page" ? resumeAnchor.index : null;
  const resumeNonce = typeof resume_nonce === "string" ? resume_nonce : "";
  const isContinueResumeRequest = resume === "1" || Boolean(resumeNonce);
  const shouldUsePinnedReadingRenderer =
    !isPageReader && (renderer === "pinned" || isContinueResumeRequest);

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
  }, [isPageReader, isReaderScrolling, isRichWindowExpanded, visibleSentenceIndex]);

  const handleReaderScrollActivityChange = useCallback((isScrolling: boolean) => {
    isReaderScrollingRef.current = isScrolling;
    if (isScrolling && viewableCollocationFlushTimeoutRef.current) {
      clearTimeout(viewableCollocationFlushTimeoutRef.current);
      viewableCollocationFlushTimeoutRef.current = null;
    }
    setIsReaderScrolling((previous) =>
      previous === isScrolling ? previous : isScrolling,
    );
  }, []);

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

    const anchor = resumeSentenceIndex ?? lastKnownSentenceIndexRef.current ?? 0;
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
      if (typeof sentenceIndex !== "number" || !Number.isFinite(sentenceIndex)) {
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

  const collocationWindowAnchorIndex = visibleSentenceIndex ?? richWindowAnchorIndex;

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

  const activeWordbookSet = useMemo(
    () => toCustomWordbookSet(activeWordbookWords),
    [activeWordbookWords],
  );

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
    [article],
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

  const currentPageSection = useMemo<NativePageReadingSection>(
    () => ({
      sourceId: articleSourceId,
      title: renderArticle?.title || "",
      nodes: normalizedArticleNodes.nodes,
    }),
    [articleSourceId, normalizedArticleNodes.nodes, renderArticle?.title],
  );
  const [pageSections, setPageSections] = useState<NativePageReadingSection[]>([
    currentPageSection,
  ]);
  const [pageSectionCache, setPageSectionCache] = useState<
    Record<string, NativePageReadingSection>
  >(() => ({ [currentPageSection.sourceId]: currentPageSection }));
  const pageSectionCacheRef = useRef<Record<string, NativePageReadingSection>>({
    [currentPageSection.sourceId]: currentPageSection,
  });
  const pageSectionLoadingRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!isPageReader || !currentPageSection.sourceId) {
      return;
    }
    pageSectionCacheRef.current = {
      [currentPageSection.sourceId]: currentPageSection,
    };
    setPageSectionCache(pageSectionCacheRef.current);
    setPageSections([currentPageSection]);
  }, [currentPageSection, isPageReader]);

  const getPageSectionNeighbor = useCallback(
    (direction: "previous" | "next") => {
      const edgeSourceId =
        direction === "previous"
          ? pageSections[0]?.sourceId
          : pageSections[pageSections.length - 1]?.sourceId;
      return getAdjacentNavigableEpubTocItems(tocItems, edgeSourceId)[
        direction
      ];
    },
    [pageSections, tocItems],
  );

  const loadPageSection = useCallback(
    async (sourceId: string): Promise<NativePageReadingSection | null> => {
      const cached = pageSectionCacheRef.current[sourceId];
      if (cached) {
        return cached;
      }
      if (pageSectionLoadingRef.current.has(sourceId)) {
        return null;
      }

      pageSectionLoadingRef.current.add(sourceId);
      try {
        const data = (await readingApi.getArticleDetail(sourceId)) as any;
        const normalized = normalizeArticleNodes(data);
        const section: NativePageReadingSection = {
          sourceId: data.source_id || data.id || sourceId,
          title: data.title || "",
          nodes: normalized.nodes,
        };
        pageSectionCacheRef.current = {
          ...pageSectionCacheRef.current,
          [section.sourceId]: section,
          [sourceId]: section,
        };
        setPageSectionCache(pageSectionCacheRef.current);
        return section;
      } catch (error) {
        console.error("Failed to load adjacent image section", error);
        return null;
      } finally {
        pageSectionLoadingRef.current.delete(sourceId);
      }
    },
    [],
  );

  const loadAdjacentPageSection = useCallback(
    async (direction: "previous" | "next") => {
      const neighbor = getPageSectionNeighbor(direction);
      if (!neighbor) {
        return;
      }
      const section = await loadPageSection(neighbor.sourceId);
      if (!section) {
        return;
      }
      setPageSections((prev) => {
        if (prev.some((item) => item.sourceId === section.sourceId)) {
          return prev;
        }
        return direction === "previous"
          ? [section, ...prev]
          : [...prev, section];
      });
    },
    [getPageSectionNeighbor, loadPageSection],
  );

  useEffect(() => {
    if (!isPageReader || pageSections.length === 0) {
      return;
    }
    const previous = getPageSectionNeighbor("previous");
    const next = getPageSectionNeighbor("next");
    if (previous) {
      void loadPageSection(previous.sourceId);
    }
    if (next) {
      void loadPageSection(next.sourceId);
    }
  }, [
    getPageSectionNeighbor,
    isPageReader,
    loadPageSection,
    pageSections.length,
  ]);

  const previousPageSection = isPageReader
    ? getPageSectionNeighbor("previous")
    : adjacentTocSections.previous;
  const nextPageSection = isPageReader
    ? getPageSectionNeighbor("next")
    : adjacentTocSections.next;

  const filteredCollocationStore = useMemo(
    () => ({
      getCollocations: (sentence: string) =>
        filterCollocationsByLevel(
          collocationStore.getCollocations(sentence) || [],
          collocationDisplayLevel,
        ),
      getSentencesSnapshot: collocationStore.getSentencesSnapshot,
      subscribeSentences: collocationStore.subscribeSentences,
    }),
    [collocationDisplayLevel, collocationStore],
  );
  const restoreLayoutLockRange =
    !isPageReader && shouldSuppressAnchorReportForRestore(restorePhase)
      ? criticalSentenceRange
      : null;

  const markRestoreSettled = useCallback(() => {
    restoreSettleCancelRef.current?.();
    restoreSettleCancelRef.current = scheduleReaderRestoreSettled(() => {
      settleReadingRestore({
        isPageReader,
        setProgressSuppressed: setTrackerProgressSuppressed,
        setRestorePhase: () => setRestorePhase("restored"),
        proseRenderer: rendererRef.current,
        pageRenderer: pageRendererRef.current,
      });
      restoreSettleCancelRef.current = null;
    });
  }, [isPageReader, setRestorePhase, setTrackerProgressSuppressed]);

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
      const suppressForRestore = shouldSuppressAnchorReportForRestore(
        restorePhaseRef.current,
      );
      const normalizedSourceId = articleSourceId.trim();
      const appliedRestoreKey = restoreRequestKey || normalizedSourceId;
      const pendingInitialRestore = Boolean(
        !isPageReader &&
          resumeAnchor?.kind === "sentence" &&
          normalizedSourceId &&
          resumedSourceRef.current !== appliedRestoreKey,
      );
      const progressSuppressed = suppressForRestore || pendingInitialRestore;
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

  const playTtsAudio = useCallback(async (text: string) => {
    if (!text) return;
    try {
      audioRef.current = await playAuthenticatedTts(text, audioRef.current);
    } catch (e) {
      console.error("TTS playback failed", e);
    }
  }, []);

  const handleWordClick = useCallback(
    (
      word: string,
      sentence: string,
      rendererSentenceIndex?: number,
      keyWord?: string,
      lookupOrigin?: LookupOrigin,
    ) => {
      const normalizedText = word.toLowerCase().trim();
      const normalizedSourceId = articleSourceId.trim();
      const sentenceIndex = resolveMarkerModeSentenceIndex(
        rendererSentenceIndex,
        () => resolveSentenceIndex(sentence),
      );

      const tapMode = markerTapModeRef.current;
      const shouldOpenDictionary = shouldOpenDictionaryForReadingTap(tapMode);

      if (shouldOpenDictionary) {
        openReadingDictionaryTap({
          accessToken,
          explainWordClick,
          openModal: () => setModalVisible(true),
          primeSseHeader: primeAuthenticatedSseHeaderFromToken,
          sentence,
          sourceId: normalizedSourceId,
          word,
          keyWord,
          lookupOrigin,
        });
      }

      trackEvent({
        event_name: "reading_word_tap",
        module: "reading",
        action: "word_tap",
        source_type: "reading",
        content_id: id,
        attributes: { word },
      });
      trackWordClick();
      lastKnownSentenceIndexRef.current = sentenceIndex;

      if (autoPronounce) {
        playTtsAudio(word);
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
            source_type: "epub",
            source_id: optimisticLookupInput.sourceId,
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
        setReviewSignals((prev) =>
          addReadingReviewSignal(prev, {
            sourceId: normalizedSourceId,
            sentenceIndex,
            sentence,
            text: normalizedText,
          }),
        );
      }
    },
    [
      articleSourceId,
      accessToken,
      autoPronounce,
      explainWordClick,
      id,
      markerModePrefetchExplanation,
      playTtsAudio,
      prefetchContextExplanation,
      resolveSentenceIndex,
      scheduleDeferredMarkerWork,
      trackWordClick,
    ],
  );

  const handleSentenceClick = useCallback(
    (text: string, unclearInfo?: any) => {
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
    [id],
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
        await proficiencyApi.updateWordStatus(lowerWord, "mastered");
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
        Alert.alert("Error", "Failed to mark word as known");
      } finally {
        pendingMasteredRef.current.delete(lowerWord);
      }
    },
    [articleSourceId, closeWordInspector, loadLookupItems],
  );

  const handleAddToReview = useCallback(
    async (word: string) => {
      const lowerWord = word.toLowerCase();
      setModalVisible(false);
      closeWordInspector();
      try {
        await proficiencyApi.updateWordStatus(lowerWord, "learning");
      } catch (e) {
        console.error("Failed to add word to review", e);
        Alert.alert("Error", "Failed to add word to review");
      }
    },
    [closeWordInspector],
  );

  const handleCloseModal = () => {
    setModalVisible(false);
    explainer.closeInspector();
  };

  const handleLookupPress = useCallback((item: ReadingLookupItem) => {
    setLookupVisible(false);
    lastKnownSentenceIndexRef.current = item.sentenceIndex;
    rendererRef.current?.jumpToSentence(item.sentenceIndex);
  }, []);

  const handleRemoveReviewSignal = useCallback((signalKey: string) => {
    setReviewSignals((prev) => {
      if (!prev[signalKey]) {
        return prev;
      }
      const next = { ...prev };
      delete next[signalKey];
      return next;
    });
  }, []);

  const handleClearReviewSignals = useCallback(() => {
    setReviewSignals({});
  }, []);

  const handleReviewJumpToSentence = useCallback((sentenceIndex: number) => {
    setReviewSheetVisible(false);
    lastKnownSentenceIndexRef.current = sentenceIndex;
    rendererRef.current?.jumpToSentence(sentenceIndex);
  }, []);

  const handleNavigateToSourceId = useCallback(
    (sourceId: string) => {
      router.replace(`/reading/${encodeURIComponent(sourceId)}` as never);
    },
    [router],
  );

  const handleTocSelect = useCallback(
    (sourceId: string, actionType: "current" | "navigate") => {
      if (actionType === "current" || sourceId === articleSourceId) {
        if (isPageReader) {
          pageRendererRef.current?.jumpToPage(0);
        } else {
          rendererRef.current?.jumpToSentence(0);
        }
        return;
      }
      handleNavigateToSourceId(sourceId);
    },
    [articleSourceId, handleNavigateToSourceId, isPageReader],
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
        await apiDelete(`/api/vocabulary/logs/${item.id}`);
        void refetch();
      } catch (error) {
        console.error("Failed to delete lookup", error);
        setLookupItems(previousItems);
        setRenderLookupItems(previousRenderItems);
        setSuppressedLookupTexts((prev) =>
          prev.filter((entry) => entry !== normalizedText),
        );
        Alert.alert("Error", "Failed to delete lookup record.");
      }
    },
    [lookupItems, refetch, renderLookupItems],
  );

  useEffect(() => {
    const normalizedSourceId = articleSourceId.trim();
    const appliedRestoreKey = restoreRequestKey || normalizedSourceId;
    if (isPageReader || !readerBootstrapReady || !normalizedSourceId) {
      return;
    }

    const restorePlan = getReaderLoadRestorePlan({
      currentSentenceIndex: null,
      resumeAnchor,
      hasAppliedResume: resumedSourceRef.current === appliedRestoreKey,
      shouldRestoreCurrentSentence: false,
    });

    if (restorePlan === null) {
      return;
    }

    const applyRestore = () => {
      pendingInitialResumeRef.current = null;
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

      loadReaderCollocationWindowAtIndex(restorePlan.sentenceIndex, {
        reason: "restore-bootstrap",
      });

      const jumpToRestoredSentence = () => {
        rendererRef.current?.jumpToSentence(restorePlan.sentenceIndex, {
          animated: restorePlan.behavior !== "auto",
          align: "center",
          preferItemIndex: true,
          onSettled: markRestoreSettled,
        });
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(jumpToRestoredSentence);
      } else {
        setTimeout(jumpToRestoredSentence, 0);
      }

      if (
        resumeSentenceIndex !== null &&
        restorePlan.sentenceIndex === resumeSentenceIndex
      ) {
        resumedSourceRef.current = appliedRestoreKey;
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

  if (fallbackReason !== "ready") {
    return (
      <View
        className="flex-1 justify-center items-center bg-surface-canvas"
        style={surfaceStyles.page}
      >
        <ActivityIndicator size="large" color={colorTokens.text.primary} />
      </View>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaceStyles.page}>
      <Stack.Screen options={{ headerShown: false }} />

      <MobileReadingToolbar
        collocationDisplayLevel={collocationDisplayLevel}
        effectiveMarkerModeEnabled={effectiveMarkerModeEnabled}
        isContentReviewMode={isContentReviewMode}
        readerChromeState={readerChromeState}
        readingSentenceStudySourceId={readingSentenceStudySourceId}
        showHighlights={showHighlights}
        tocItemsCount={tocItems.length}
        tocNavigableCount={tocNavigableCount}
        visibleHighlightCount={visibleHighlightSet.size}
        onBack={() => router.back()}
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
        onSetCollocationDisplayLevel={setCollocationDisplayLevel}
      />

      {/* Native Reading Renderer */}
      <View className="flex-1 bg-surface-canvas" style={surfaceStyles.page}>
        {isPageReader ? (
          <NativePageReadingRenderer
            ref={pageRendererRef}
            key={articleSourceId}
            nodes={normalizedArticleNodes.nodes}
            sections={pageSections}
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
            previousLoadedSection={
              previousPageSection
                ? pageSectionCache[previousPageSection.sourceId] || null
                : null
            }
            nextLoadedSection={
              nextPageSection
                ? pageSectionCache[nextPageSection.sourceId] || null
                : null
            }
            onLoadPreviousSection={() => loadAdjacentPageSection("previous")}
            onLoadNextSection={() => loadAdjacentPageSection("next")}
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
            highlightSet={visibleHighlightSet}
            studyWordSet={renderArticle?.studyWordSet}
            studyPhraseSet={renderArticle?.studyPhraseSet}
            knownWords={masteredLookupTexts}
            unclearSentenceMap={renderArticle?.unclearSentenceMap}
            onWordPress={handleWordClick}
            onSentencePress={handleRendererSentencePress}
            onImagePress={handleImagePress}
            onVisibleSentenceChange={handleVisibleSentenceChange}
            onViewableSentenceAnchorChange={handleViewableSentenceAnchorChange}
            onViewableItemRangeChange={handleViewableItemRangeChange}
            onScrollActivityChange={handleReaderScrollActivityChange}
            initialSentenceIndex={resumeSentenceIndex}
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
            interactiveSentenceIndex={interactiveSentenceIndex}
            sourceId={articleSourceId}
            baseUrl={getApiBaseUrl()}
            accessToken={accessToken}
            showHighlights={showHighlights}
            highlightSet={visibleHighlightSet}
            studyWordSet={renderArticle?.studyWordSet}
            studyPhraseSet={renderArticle?.studyPhraseSet}
            knownWords={masteredLookupTexts}
            unclearSentenceMap={renderArticle?.unclearSentenceMap}
            onWordPress={handleWordClick}
            onSentencePress={handleRendererSentencePress}
            onImagePress={handleImagePress}
            onVisibleSentenceChange={handleVisibleSentenceChange}
            onViewableSentenceAnchorChange={handleViewableSentenceAnchorChange}
            onViewableItemRangeChange={handleViewableItemRangeChange}
            onScrollActivityChange={handleReaderScrollActivityChange}
            initialSentenceIndex={resumeSentenceIndex}
          />
        )}
      </View>

      {isContentReviewMode ? (
        <TouchableOpacity
          accessibilityLabel="Open article review drawer"
          className="absolute bottom-6 left-4 right-4 flex-row items-center justify-between rounded-2xl border border-border-default bg-surface-raised px-4 py-3 shadow-lg"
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
                  ? `${reviewSignalsList.length} unclear item${reviewSignalsList.length === 1 ? "" : "s"} marked`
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
        onJumpToSentence={(sentenceIndex) => {
          const item = lookupItems.find(
            (entry) => entry.sentenceIndex === sentenceIndex,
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
          isReviewSubmitting={isReviewSubmitting}
          signals={reviewSignalsList}
          onClose={() => setReviewSheetVisible(false)}
          onJumpToSentence={handleReviewJumpToSentence}
          onRemoveSignal={handleRemoveReviewSignal}
          onClearAll={handleClearReviewSignals}
          onComplete={() => void completeContentReview()}
          onAbandon={() => void abandonContentReview()}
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
        isPhrase={explainer.isPhrase}
        explainStyle={explainer.explainStyle}
        generatedImage={explainer.generatedImage}
        isGeneratingImage={explainer.isGeneratingImage}
        imagePrompt={explainer.imagePrompt}
        onExplainStyle={explainer.changeExplainStyle}
        onGenerateImage={explainer.generateImage}
        onMarkAsKnown={handleMarkAsKnown}
        onAddToReview={handleAddToReview}
        onPlayAudio={playTtsAudio}
        onLookupTerm={(term, origin) =>
          handleWordClick(
            term,
            explainer.currentSentenceContext || "",
            undefined,
            term,
            origin,
          )
        }
        onUserActivity={trackDictionaryInteraction}
        currentSentenceContext={explainer.currentSentenceContext}
        lookupSourceMeta={{
          sourceType: "epub",
          sourceId: articleSourceId || null,
        }}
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
