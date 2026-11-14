import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { RefObject } from "react";
import { useActiveLearning } from "../../telemetry/useActiveLearning";
import { webUsageActivity } from "../../telemetry/invitationActivity";
import { getWebReadingProgressStorage } from "../../utils/webReadingProgressStorage";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useLocation, useNavigate } from "react-router-dom";
import ReadingTracker from "../../utils/ReadingTracker";
import { ReadingEntryState } from "./ReadingEntryState";
import { authFetch } from "../../api/auth";
import { authService, subscribeApiMutations } from "@lumoralingo/api";
import { getWebClientCache } from "../../lib/webClientCache";
import { createWebChapterDelivery } from "../../lib/webChapterDelivery";
import {
  CacheReadError,
  createReadingNavigationIntent,
  type ReadingCore,
  type ReadingNavigationIntent,
} from "@lumoralingo/shared/client-cache";
import { createContentProgressApiClient } from "../../utils/contentProgressAdapter";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import ArticleListView from "./ArticleListView";
import { ReadingLoadState } from "./ReadingLoadState";
import { ReadingOpeningState } from "./ReadingOpeningState";
import ReaderView from "./ReaderView";
import { useReadingFlowNavigation } from "./useReadingFlowNavigation";
import type { ReadingTocProgress } from "./ReadingTocPanel";
import { ReadingContentReviewSidebar } from "./ReadingContentReviewSidebar";
import { ReadingConfirmDialog } from "./ReadingConfirmDialog";
import { ReadingLookupPanel } from "./ReadingLookupPanel";
import type { ReadingVirtualizedRendererHandle } from "./ReadingVirtualizedRenderer";
import WordInspector from "./WordInspector";
import SentenceInspector from "./SentenceInspector";
import Lightbox from "./Lightbox";
import type {
  ContentBlock,
  UnclearSentenceInfo,
  SourceType,
} from "../content/types";
import {
  useReadingBookItem,
  isFinalBookChapter,
  type LookupOrigin,
  type ReviewActivityItem,
} from "@lumoralingo/shared";
import {
  readingActivity,
  reviewActivity,
  type LookupSelectionActivityState,
} from "@lumoralingo/shared/current-activity";
import { BATCH_SIZE } from "./constants";
import { useGlobalState } from "../../context/GlobalContext";
import { getActiveAccountProfile } from "../../auth/accountProfiles";
import type { WordWiseClient, WordWiseResponse } from "@lumoralingo/api";
import {
  apiPost,
  apiPut,
  deleteVocabularyLookup,
  getVocabularyLookupLogs,
  invalidateUnfamiliarItemsCache,
  setLexicalMastery,
  type VocabularyLookupLogItem,
} from "../../api/client";
import {
  getReadingCatalog,
  getReadingUnitsWithStatus,
  markReadingUnitCompleted,
} from "../../utils/readingContentAdapter";
import {
  completeReadingReviewSession,
  getReadingReviewQueue,
  recordReadingReviewSignal,
  saveReadingReviewProgress,
  startReadingReviewSession,
  type ReadingReviewEntityId,
  type ReadingReviewTarget,
} from "../../utils/readingReviewAdapter";
import { vocabularyApi, runWithRequestDeadline } from "@lumoralingo/api";
import { learningContentRevision } from "@lumoralingo/shared/local-data";
import { trackEvent } from "../../utils/analyticsTracker";
import { resolveReadingBootstrapTarget } from "./bootstrap";
import {
  applyLookupToStudySets,
  attachLookupId,
  filterOutMasteredLookupItems,
  upsertLookupItem,
  type ReadingLookupItem,
} from "./markerMode";
import {
  getReadingLookupLogScope,
  mapVocabularyLookupLogsToItems,
  mergeReadingLookupItems,
} from "./lookupItems";
import { getReadingReviewSessionArticleId } from "./reviewState";
import {
  buildEnrichedEpubToc,
  buildReadingTocProgressBySourceId,
  flattenEpubToc,
  getAdjacentNavigableEpubTocItems,
  getArticleReaderErrorCode,
  getArticleReaderErrorDescriptor,
  getReadingReviewHighlightNavigationTarget,
  getReadingReviewHighlightSentenceIndexes,
  getReadingReviewResumeSentenceIndex,
  getReadingReviewTargetAgenda,
  getReadingReviewTargetStudySets,
  subscribeContentProgressChanged,
  useCollocationLoader,
  useReadingWordWise,
  getActionFailureFeedback,
  ReadingWordWiseContext,
  loadReadingContent,
  readReadingState,
  readingStateMatchesCore,
  combineReadingCoreState,
  withReadingBookmarkAnchor,
  readReadingBookmark,
  saveReadingBookmark,
  createReadingProgressBinding,
  createReadingBookmarkController,
  readingBookmarkIdentity,
  type ReadingBookmarkController,
  createReadingProgressPreparer,
  readReadingProgressOutbox,
  type ReadingProgressBinding,
  parseResumeAnchor,
} from "@lumoralingo/shared";
import type { EpubTocItem } from "@lumoralingo/shared";
import { selectLatestReadingLookupHistory } from "@lumoralingo/shared/current-activity";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { useReviewActivityTracker } from "../../hooks/useReviewActivityTracker";
import { useHighlightState } from "../../hooks/useHighlightState";
import { createCollocationFilterCache } from "./collocationFilterCache";
import { extractCustomWordbookHighlights } from "../../utils/customWordbook";
import { refreshReadingLibraryAfterExit } from "./libraryRefresh";
import { requestReviewWorkspaceRefresh } from "../../views/reviewWorkspace/useReviewWorkspaceData";
import {
  addReadingReviewSignal,
  removeReadingReviewSignal,
  replaceReadingReviewSignal,
  type ReadingReviewSignalMap,
} from "./readingReviewSignals";
import { buildReadingActivityContribution } from "../../currentActivity/buildReadingActivityContribution";
import { useActivitySource } from "../../utils/currentActivity";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";

import { useToast } from "../ui";
import {
  parseReviewChapterLocation,
  type ReviewSentenceHelpTarget,
} from "@lumoralingo/shared";
import {
  ReviewChapterWorkspace,
  ReviewChapterAgenda,
  useReviewChapterWorkspace,
} from "../../views/reviewWorkspace/ReviewChapterWorkspace";
import { ReviewSentenceHelpPanel } from "../../views/reviewWorkspace/ReviewSentenceHelpPanel";

// Minimal API shape consumed by ReadingTracker/content progress adapters.
const api = {
  post: apiPost,
  put: apiPut,
};

const requestWebWordWise: WordWiseClient = (items, signal) =>
  apiPost(
    "/api/reading/wordwise",
    { items },
    { signal },
  ) as Promise<WordWiseResponse>;

const normalizeLookupText = (value: string) =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

const CUSTOM_WORDBOOK_BANNER_DISMISSED_KEY =
  "reading_custom_wordbook_banner_dismissed_v1";
const CUSTOM_WORDBOOK_BANNER_MESSAGE = describeMessage(
  "reading:reader.wordbookBanner",
);
const READING_UNITS_PAGE_SIZE = 80;
const READING_TOC_UNITS_PAGE_SIZE = 200;
const LOOKUP_LOG_PAGE_SIZE = 200;
const DEFERRED_LOOKUP_LOG_DELAY_MS = 1200;

const hasDismissedCustomWordbookBanner = () => {
  if (typeof window === "undefined") {
    return false;
  }

  return (
    window.localStorage.getItem(CUSTOM_WORDBOOK_BANNER_DISMISSED_KEY) === "1"
  );
};

const persistCustomWordbookBannerDismissal = () => {
  if (typeof window === "undefined") {
    return;
  }

  window.localStorage.setItem(CUSTOM_WORDBOOK_BANNER_DISMISSED_KEY, "1");
};

interface BookItem {
  filename?: string;
  id?: string;
  title: string;
  size_bytes: number;
}

interface ReadingContentReviewQueueItem {
  id: ReadingReviewEntityId;
  unit_source_id: string;
}

const buildReadingContentReviewUrl = (item: ReadingContentReviewQueueItem) =>
  `/reading?source_id=${encodeURIComponent(item.unit_source_id)}&review_item_id=${encodeURIComponent(String(item.id))}&review_mode=content_review`;

interface ArticleListItem {
  source_id: string;
  id?: string;
  index?: number;
  source_type?: SourceType | string;
  title: string;
  sentence_count?: number;
  progress_total?: number;
  progress_unit?: string;
  study_progress?: {
    studied_count: number;
    total: number;
  };
  content_progress?: {
    anchor?: { kind: "sentence" | "page"; index: number } | null;
    current_index: number;
    total: number;
    updated_at?: string | null;
  };
  reading_progress?: {
    anchor?: { kind: "sentence" | "page"; index: number } | null;
    current_index: number;
    total: number;
  };
  status?: "not_started" | "in_progress" | "completed";
}

interface ArticleListResponse {
  units?: ArticleListItem[];
  toc?: EpubTocItem[];
  total_units?: number;
  offset?: number;
  limit?: number;
  has_more?: boolean;
}

interface ArticleListPageState {
  total: number;
  nextOffset: number;
  hasMore: boolean;
}

interface ReadingLoadFailure {
  targetId: string;
  message: MessageDescriptor;
  code: string;
}

export const sortReadingArticleListItems = (items: ArticleListItem[]) => {
  return items
    .map((item, sourceOrder) => ({ item, sourceOrder }))
    .sort((a, b) => {
      const indexA = Number(a.item.index);
      const indexB = Number(b.item.index);
      const hasIndexA = Number.isFinite(indexA);
      const hasIndexB = Number.isFinite(indexB);

      if (hasIndexA && hasIndexB && indexA !== indexB) {
        return indexA - indexB;
      }

      return a.sourceOrder - b.sourceOrder;
    })
    .map(({ item }) => item);
};

interface ArticleSentence {
  text: string;
}

interface ReadingArticleData {
  id: string;
  core_revision?: string;
  title: string;
  source_type: SourceType;
  full_text?: string;
  metadata?: Record<string, unknown> & {
    filename?: string;
    source_item_id?: string;
    toc?: EpubTocItem[];
  };
  sentence_count?: number;
  sentences?: Array<string | ArticleSentence>;
  blocks: ContentBlock[];
  highlights?: string[];
  study_highlights?: string[];
  unclear_sentences?: UnclearSentenceInfo[];
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;
  wordbookPhraseSet?: Set<string>;
  knownWords?: Set<string>;
  unclearSentenceMap?: Record<number, UnclearSentenceInfo>;
  reader_bootstrap?: {
    lookup: { count: number; capped: boolean };
    navigation: {
      previous?: { source_id: string; title: string } | null;
      next?: { source_id: string; title: string } | null;
    };
    revisions: { core: string; study: string };
  };
}

const getReadingArticleSentenceCount = (article: ReadingArticleData | null) => {
  if (!article) return 0;
  const explicitCount = Number(article.sentence_count);
  const flattenedCount = article.sentences?.length || 0;
  const blockCount = article.blocks.reduce(
    (count, block) => count + (block.sentences?.length || 0),
    0,
  );
  return Math.max(
    Number.isFinite(explicitCount) ? Math.floor(explicitCount) : 0,
    flattenedCount,
    blockCount,
  );
};

interface ConfirmAction {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void | Promise<void>;
  onCancel?: () => void;
}

interface LightboxImage {
  src: string;
  alt?: string;
  caption?: string;
}

/**
 * Reading Mode - Premium Article Reader
 * Features:
 * - Immersive Reading Environment (Serif, Dark Mode)
 * - Vocabulary Highlighting (COCA, CET-4, etc.)
 * - Rich Word Inspector (Definition, Audio, Context)
 * - Source Awareness (where did I learn this?)
 */
const ReadingMode = () => {
  const location = useLocation();
  const route = useMemo(
    () => parseReviewChapterLocation(new URLSearchParams(location.search)),
    [location.search],
  );
  const cache = getWebClientCache();
  const admission = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    () => cache.getAdmission(),
    () => cache.getAdmission(),
  );
  const reader = (
    <ScopedReadingMode
      key={`${admission.scope ?? "unbound"}:${admission.epoch}`}
    />
  );
  return route ? (
    <ReviewChapterWorkspace
      key={`${admission.scope}:${admission.epoch}:${location.search}`}
      route={route}
    >
      {reader}
    </ReviewChapterWorkspace>
  ) : (
    reader
  );
};

const ScopedReadingMode = () => {
  const chapter = useReviewChapterWorkspace();
  const { t, formatMessage, formatter, locale } = useI18n();
  const cache = getWebClientCache();
  const readAbortRef = useRef<AbortController | null>(null);
  const navigationIntentRef = useRef<ReadingNavigationIntent | undefined>(
    undefined,
  );
  useEffect(() => {
    // Retire only the optional hint. Another reader may own the same demand.
    const retire = () => {
      navigationIntentRef.current?.retire();
      navigationIntentRef.current = undefined;
    };
    const visibility = () => {
      if (document.hidden) retire();
    };
    const unsubscribe = cache.subscribe((change) => {
      if (
        change.kind === "scope" ||
        (change.mode !== "refresh" &&
          (!change.domains || change.domains.includes("reading-core")))
      )
        retire();
    });
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("blur", retire);
    window.addEventListener("offline", retire);
    return () => {
      retire();
      unsubscribe();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("blur", retire);
      window.removeEventListener("offline", retire);
    };
  }, [cache]);
  const activeReadingDocumentRef = useRef<{
    id: string;
    revision?: string;
    binding: ReadingProgressBinding;
    bookmark?: ReadingBookmarkController;
  } | null>(null);
  const [cachedReadingPreview, setCachedReadingPreview] =
    useState<ReadingCore | null>(null);
  const requestedReadingSourceRef = useRef<string | null>(null);
  const learningAttemptRef = useRef<ReturnType<
    typeof webUsageActivity.beginAttempt
  > | null>(null);
  useEffect(
    () => () => {
      learningAttemptRef.current?.dispose();
      learningAttemptRef.current = null;
    },
    [],
  );
  const readingRequestBusyRef = useRef(false);
  const refreshReadingQueuedRef = useRef(false);
  const refreshReadingRef = useRef<() => void>(() => {});
  const location = useLocation();
  const navigate = useNavigate();
  const { openChapter, exitReading } = useReadingFlowNavigation();
  const desktopRuntime = useOptionalDesktopRuntime();
  const readingTrackerApi = useMemo(
    () => createContentProgressApiClient(api, desktopRuntime?.settings ?? null),
    [desktopRuntime?.settings],
  );
  const runtimeSettings = desktopRuntime?.settings ?? null;
  const hasChapter = Boolean(chapter);
  const chapterUnitId = chapter?.session.data.current?.task.unit_id;
  const bootstrapTarget = useMemo(() => {
    const target = resolveReadingBootstrapTarget(location.search);
    return chapterUnitId ? { ...target, sourceId: chapterUnitId } : target;
  }, [location.search, chapterUnitId]);
  const isContentReviewMode =
    Boolean(chapter) ||
    (bootstrapTarget.reviewMode === "content_review" &&
      bootstrapTarget.reviewItemId !== null);
  const reviewItemId = chapter
    ? chapter.session.data.current?.task.kind === "reading" &&
      chapter.session.data.current.task.eligible
      ? chapter.session.data.current.task.item_id
      : null
    : bootstrapTarget.reviewItemId;
  const [activeReviewItemId, setActiveReviewItemId] =
    useState<ReadingReviewEntityId | null>(reviewItemId);
  const activeReviewItemIdRef = useRef(activeReviewItemId);
  useLayoutEffect(() => {
    activeReviewItemIdRef.current = activeReviewItemId;
  }, [activeReviewItemId]);

  // --- State ---
  const [articles, setArticles] = useState<ArticleListItem[]>([]);
  const [articleListPage, setArticleListPage] = useState<ArticleListPageState>({
    total: 0,
    nextOffset: 0,
    hasMore: false,
  });
  const [selectedArticle, setSelectedArticle] =
    useState<ReadingArticleData | null>(null);
  const [selectedHelpSentence, setSelectedHelpSentence] =
    useState<ReviewSentenceHelpTarget | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const articleAccepted = useRef(false);
  const reviewTaskKey = chapter?.session.data.current?.task.key;
  const reviewTaskRef = useRef(reviewTaskKey);
  useLayoutEffect(() => {
    reviewTaskRef.current = reviewTaskKey;
  }, [reviewTaskKey]);
  const [activityReadyArticle, setActivityReadyArticle] = useState<
    string | null
  >(null);
  const terminalBookSection =
    !isContentReviewMode &&
    isFinalBookChapter(
      selectedArticle?.id ?? "",
      selectedArticle?.metadata,
      selectedArticle?.reader_bootstrap?.navigation,
    );
  const rawBookId =
    selectedArticle?.metadata?.source_item_id ||
    selectedArticle?.metadata?.filename;
  const finaleBook = useReadingBookItem({
    cache,
    request: authFetch,
    itemId: typeof rawBookId === "string" ? rawBookId : "",
    filename:
      typeof selectedArticle?.metadata?.filename === "string"
        ? selectedArticle.metadata.filename
        : undefined,
    enabled: terminalBookSection,
  });
  const [finaleActive, setFinaleActive] = useState(false);
  const selectedArticleRef = useRef(selectedArticle);
  useLayoutEffect(() => {
    selectedArticleRef.current = selectedArticle;
  }, [selectedArticle]);
  const [isDirectArticleBootstrapPending, setIsDirectArticleBootstrapPending] =
    useState(() => Boolean(bootstrapTarget.sourceId));
  const [isDirectArticlePositionPending, setIsDirectArticlePositionPending] =
    useState(() => Boolean(bootstrapTarget.sourceId));
  const [markingReadSourceIds, setMarkingReadSourceIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [pendingTocFragmentTarget, setPendingTocFragmentTarget] = useState<{
    sourceId: string;
    fragment: string;
    depth?: number;
  } | null>(null);
  const [readerTocProgressBySourceId, setReaderTocProgressBySourceId] =
    useState<Record<string, ReadingTocProgress>>({});
  const [readerTocUnits, setReaderTocUnits] = useState<ArticleListItem[]>([]);
  const [readerTocRequested, setReaderTocRequested] = useState(false);
  const [articleListToc, setArticleListToc] = useState<EpubTocItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMoreArticles, setIsLoadingMoreArticles] = useState(false);
  const [articleLoadFailure, setArticleLoadFailure] =
    useState<ReadingLoadFailure | null>(null);
  const [articleListFailure, setArticleListFailure] =
    useState<ReadingLoadFailure | null>(null);

  // Books
  const [books, setBooks] = useState<BookItem[]>([]);
  const [selectedBookFilename, setSelectedBookFilename] = useState<
    string | undefined
  >(undefined);
  const lookupSourceTitle = useMemo(() => {
    const selectedBook = books.find(
      (book) =>
        book.id === selectedBookFilename ||
        book.filename === selectedBookFilename,
    );
    if (selectedBook?.title?.trim()) {
      return selectedBook.title.trim();
    }
    const filename = selectedArticle?.metadata?.filename;
    return typeof filename === "string" && filename.trim()
      ? filename.trim()
      : null;
  }, [books, selectedArticle?.metadata?.filename, selectedBookFilename]);

  // Settings
  const [showWordlistHighlights, setShowWordlistHighlights] = useState(true);
  const [customWordbookBannerDismissed, setCustomWordbookBannerDismissed] =
    useState(hasDismissedCustomWordbookBanner);

  const {
    state: { settings },
    actions: { updateSetting },
  } = useGlobalState();
  const activeAccount = getActiveAccountProfile();
  const { addToast } = useToast();
  const [wordWiseForeground, setWordWiseForeground] = useState(
    () => !document.hidden,
  );
  useEffect(() => {
    const update = () => setWordWiseForeground(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  const {
    data: { controller: wordWise },
  } = useReadingWordWise({
    scopeKey: JSON.stringify([
      activeAccount?.backendBaseUrl,
      activeAccount?.id,
      selectedArticle?.id,
    ]),
    autoEnabled: settings.readingWordWiseEnabled === true,
    includeUnhighlightedCollocations:
      settings.readingWordWiseIncludeUnhighlightedCollocations === true,
    active: wordWiseForeground && !isContentReviewMode && !!selectedArticle,
    client: requestWebWordWise,
    onUsageDenied: (error, automatic) => {
      const reason = formatMessage(
        getActionFailureFeedback(error).messageDescriptor,
      );
      addToast(
        automatic ? t("reading:wordWise.automaticPaused", { reason }) : reason,
        "warning",
        4500,
        undefined,
        "top",
      );
    },
  });
  const highlightState = useHighlightState();
  // The reader and inspector must agree after retained mastery is reloaded.
  const readerKnownWords = useMemo(
    () =>
      new Set([
        ...(selectedArticle?.knownWords || []),
        ...highlightState.masteredWordSet,
        ...highlightState.masteredPhraseSet,
      ]),
    [
      selectedArticle?.knownWords,
      highlightState.masteredWordSet,
      highlightState.masteredPhraseSet,
    ],
  );

  const customWordbookSet = highlightState.wordbookWordSet;
  const customWordbookPhraseSet = highlightState.wordbookPhraseSet;

  const collectArticleSentences = useCallback(
    (article: ReadingArticleData | null): string[] => {
      if (!article) return [];
      const sentences: string[] = [];
      (article.blocks || []).forEach((block) => {
        if (Array.isArray(block.sentences) && block.sentences.length > 0) {
          sentences.push(...block.sentences);
        }
      });
      if (sentences.length > 0) {
        return sentences;
      }

      if (Array.isArray(article.sentences) && article.sentences.length > 0) {
        return article.sentences.map((item) =>
          typeof item === "string" ? item : item.text || "",
        );
      }
      return sentences;
    },
    [],
  );

  const resolveSentenceIndex = useCallback(
    (article: ReadingArticleData | null, sentence: string): number => {
      const normalized = sentence.trim();
      if (!normalized) return 0;
      const allSentences = collectArticleSentences(article);
      const exactIdx = allSentences.findIndex((s) => s.trim() === normalized);
      if (exactIdx >= 0) return exactIdx;
      const normalizedLower = normalized.toLowerCase();
      const fuzzyIdx = allSentences.findIndex(
        (s) => s.trim().toLowerCase() === normalizedLower,
      );
      return fuzzyIdx >= 0 ? fuzzyIdx : 0;
    },
    [collectArticleSentences],
  );

  const findUniqueSentenceIndex = useCallback(
    (article: ReadingArticleData | null, sentence: string): number | null => {
      const normalized = sentence.trim();
      if (!normalized) return null;
      const allSentences = collectArticleSentences(article);
      const exactMatches = allSentences.flatMap((candidate, index) =>
        candidate.trim() === normalized ? [index] : [],
      );
      if (exactMatches.length === 1) return exactMatches[0];
      if (exactMatches.length > 1) return null;

      const normalizedLower = normalized.toLowerCase();
      const fuzzyMatches = allSentences.flatMap((candidate, index) =>
        candidate.trim().toLowerCase() === normalizedLower ? [index] : [],
      );
      return fuzzyMatches.length === 1 ? fuzzyMatches[0] : null;
    },
    [collectArticleSentences],
  );

  const buildCustomHighlightSetForArticle = useCallback(
    (article: ReadingArticleData | null): Set<string> => {
      if (!article || customWordbookSet.size === 0) {
        return new Set<string>();
      }

      const sourceText =
        article.full_text || collectArticleSentences(article).join(" ");
      return extractCustomWordbookHighlights(sourceText, customWordbookSet);
    },
    [collectArticleSentences, customWordbookSet],
  );
  // The independent highlight request may finish while content/state are held.
  // A loader must decorate with the current wordbook, not its starting closure.
  const articleHighlightsRef = useRef({
    build: buildCustomHighlightSetForArticle,
    phrases: customWordbookPhraseSet,
  });
  useLayoutEffect(() => {
    articleHighlightsRef.current = {
      build: buildCustomHighlightSetForArticle,
      phrases: customWordbookPhraseSet,
    };
  }, [buildCustomHighlightSetForArticle, customWordbookPhraseSet]);

  const [lookupItems, setLookupItems] = useState<ReadingLookupItem[]>([]);
  const [lookupSidebarOpen, setLookupSidebarOpen] = useState(false);
  const [lookupSidebarMobileOpen, setLookupSidebarMobileOpen] = useState(false);
  const [lookupLogsLoadedSourceId, setLookupLogsLoadedSourceId] = useState("");
  const [lookupLogsLoading, setLookupLogsLoading] = useState(false);
  const [lookupLogsHasMore, setLookupLogsHasMore] = useState(false);
  const [lookupLogsLoadFailed, setLookupLogsLoadFailed] = useState(false);
  const orderedLookupItems = useMemo(() => {
    return [...lookupItems].sort((a, b) => {
      const aTs = Date.parse(a.createdAt || "");
      const bTs = Date.parse(b.createdAt || "");
      const safeATs = Number.isFinite(aTs) ? aTs : 0;
      const safeBTs = Number.isFinite(bTs) ? bTs : 0;
      return safeBTs - safeATs;
    });
  }, [lookupItems]);
  const activityRecentLookups = useMemo(
    () =>
      selectLatestReadingLookupHistory(
        orderedLookupItems.map((item) => ({
          term: item.text,
          sentenceIndex: item.sentenceIndex,
          sentenceText: item.sentence,
          sourceId: item.sourceId,
          createdAt: item.lastLookedUpAt || item.createdAt,
        })),
      ) || [],
    [orderedLookupItems],
  );
  const [markerModeEnabled, setMarkerModeEnabled] = useState(false);
  const effectiveMarkerModeEnabled = !isContentReviewMode && markerModeEnabled;
  const [reviewSessionId, setReviewSessionId] =
    useState<ReadingReviewEntityId | null>(null);
  const [reviewActivityItem, setReviewActivityItem] =
    useState<ReviewActivityItem | null>(null);
  const {
    recordInteraction: recordReviewInteraction,
    stop: stopReviewActivity,
  } = useReviewActivityTracker({
    item: reviewActivityItem,
    enabled: isContentReviewMode,
  });
  const [isReviewSessionLoading, setIsReviewSessionLoading] = useState(false);
  const [isReviewSubmitting, setIsReviewSubmitting] = useState(false);
  const [pendingReviewSignalWrites, setPendingReviewSignalWrites] = useState(0);
  const [reviewSignals, setReviewSignals] = useState<ReadingReviewSignalMap>(
    {},
  );
  const [reviewEvidenceSentenceIndexes, setReviewEvidenceSentenceIndexes] =
    useState<number[] | null>(null);
  const [reviewTargets, setReviewTargets] = useState<ReadingReviewTarget[]>([]);
  const [reviewHighlightCursor, setReviewHighlightCursor] = useState<
    number | null
  >(null);
  const [reviewResumeSentenceIndex, setReviewResumeSentenceIndex] = useState<
    number | null
  >(null);
  const contentReviewBaselineStudySetsRef = useRef<{
    wordSet: Set<string>;
    phraseSet: Set<string>;
  }>({ wordSet: new Set(), phraseSet: new Set() });

  // Word explanation (shared hook)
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
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    generateImage,
    recordLookupInteraction,
    addToReview,
    prefetchContextExplanation,
  } = useWordExplainer({
    logLookups: !isContentReviewMode,
    contentRevision: selectedArticle
      ? learningContentRevision(selectedArticle)
      : undefined,
    onLookupLogged: (payload) => {
      if (isContentReviewMode) {
        return;
      }

      if (typeof payload.id === "number") {
        invalidateUnfamiliarItemsCache();
      }

      const normalizedText = normalizeLookupText(
        payload.selectedText || payload.lookupWord,
      );
      if (normalizedText.length < 2) return;

      const sourceId = (payload.sourceId || selectedArticle?.id || "").trim();
      if (!sourceId) return;

      const sentence = payload.contextSentence || "";
      const sentenceIndex = resolveSentenceIndex(selectedArticle, sentence);
      const key = payload.id
        ? `id:${payload.id}`
        : `${sourceId}:${sentenceIndex}:${normalizedText}`;

      setLookupItems((prev) => {
        if (
          isContentReviewMode &&
          prev.some(
            (item) =>
              item.sourceId.trim() === sourceId &&
              item.sentenceIndex === sentenceIndex &&
              normalizeLookupText(item.text) === normalizedText,
          )
        ) {
          return prev;
        }
        return upsertLookupItem(prev, {
          key,
          id: payload.id,
          text: normalizedText,
          sentence,
          sentenceIndex,
          sourceId,
        });
      });

      setSelectedArticle((prev) => {
        if (!prev) return prev;
        if (prev.knownWords?.has(normalizedText)) {
          return prev;
        }
        const nextSets = applyLookupToStudySets(
          prev.studyWordSet || new Set<string>(),
          prev.studyPhraseSet || new Set<string>(),
          normalizedText,
        );
        return {
          ...prev,
          studyWordSet: nextSets.wordSet,
          studyPhraseSet: nextSets.phraseSet,
        };
      });
    },
  });

  // Progressive loading
  const [visibleCount, setVisibleCount] = useState<number>(BATCH_SIZE);
  const [activityVisibleRange, setActivityVisibleRange] = useState<{
    start: number;
    end: number;
  } | null>(null);
  const activityVisibleSentenceIndexRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    activityVisibleSentenceIndexRef.current =
      activityVisibleRange?.start ?? null;
  }, [activityVisibleRange?.start]);
  const [activitySelectedLookup, setActivitySelectedLookup] = useState<
    LookupSelectionActivityState | undefined
  >(undefined);

  // Lightbox
  const [lightboxImage, setLightboxImage] = useState<LightboxImage | null>(
    null,
  );

  // Reading session tracking
  const trackerRef = useRef<ReadingTracker | null>(null);
  const readerHandleRef = useRef<ReadingVirtualizedRendererHandle | null>(null);
  const collocationFilterCacheRef = useRef(createCollocationFilterCache());
  const articleLoadEpochRef = useRef(0);
  const jumpRetryTimerRef = useRef<number | null>(null);
  const lookupLogHydrationHandleRef = useRef<number | null>(null);
  const lookupLogHydrationHandleKindRef = useRef<"idle" | "timeout" | null>(
    null,
  );
  const lookupLogsNextOffsetRef = useRef(0);
  const lookupLogsRequestRef = useRef<Promise<void> | null>(null);
  const reviewSessionRequestEpochRef = useRef(0);
  const readingReviewContextSequenceRef = useRef(0);
  const readingReviewExitedSessionRef = useRef<string | null>(null);
  const isUnmountedRef = useRef(false);

  const initializedRef = useRef(false);
  const reviewSignalsList = useMemo(
    () => Object.values(reviewSignals),
    [reviewSignals],
  );
  const reviewTargetStudySets = useMemo(() => {
    if (chapter?.sentence?.currentItem) {
      const items = chapter.sentence.currentItem.highlighted_items;
      return {
        wordSet: new Set(
          items
            .filter((text) => !text.includes(" "))
            .map((text) => text.toLowerCase()),
        ),
        phraseSet: new Set(
          items
            .filter((text) => text.includes(" "))
            .map((text) => text.toLowerCase()),
        ),
      };
    }
    return getReadingReviewTargetStudySets(
      isContentReviewMode ? [...reviewTargets, ...reviewSignalsList] : [],
    );
  }, [
    chapter?.sentence?.currentItem,
    isContentReviewMode,
    reviewSignalsList,
    reviewTargets,
  ]);
  const reviewAgendaItems = useMemo(
    () =>
      isContentReviewMode
        ? getReadingReviewTargetAgenda(reviewTargets, reviewSignalsList)
        : [],
    [isContentReviewMode, reviewSignalsList, reviewTargets],
  );
  const selectedArticleSentenceCount = useMemo(
    () => getReadingArticleSentenceCount(selectedArticle),
    [selectedArticle],
  );
  const reviewHighlightSentenceIndexes = useMemo(() => {
    if (!isContentReviewMode) return [];
    if (chapter) {
      const sentences = collectArticleSentences(selectedArticle);
      const matching = new Set(
        chapter.session.data.items
          .filter((entry) => entry.task.key === reviewTaskKey)
          .map((entry) => entry.sentence_index),
      );
      return getReadingReviewHighlightSentenceIndexes(
        reviewTargets
          .filter(
            (target) =>
              sentences[target.sentence_index] === target.sentence_text &&
              (!chapter.route.scope.query ||
                matching.has(target.sentence_index)),
          )
          .map((target) => ({ sentenceIndex: target.sentence_index })),
        selectedArticleSentenceCount,
      );
    }
    const candidates = [
      ...(reviewEvidenceSentenceIndexes || []).map((sentenceIndex) => ({
        sentenceIndex,
      })),
      ...(!chapter
        ? reviewSignalsList.map((signal) => ({
            sentenceIndex: signal.sentence_index,
          }))
        : []),
    ];
    return getReadingReviewHighlightSentenceIndexes(
      candidates,
      selectedArticleSentenceCount,
    );
  }, [
    isContentReviewMode,
    reviewEvidenceSentenceIndexes,
    reviewSignalsList,
    chapter,
    reviewTargets,
    reviewTaskKey,
    selectedArticle,
    collectArticleSentences,
    selectedArticleSentenceCount,
  ]);
  const reviewHighlightNavigationTargets = useMemo(
    () => ({
      previous: getReadingReviewHighlightNavigationTarget({
        sentenceIndexes: reviewHighlightSentenceIndexes,
        currentSentenceIndex: activityVisibleRange?.start ?? null,
        navigatedSentenceIndex: reviewHighlightCursor,
        direction: "up",
      }),
      next: getReadingReviewHighlightNavigationTarget({
        sentenceIndexes: reviewHighlightSentenceIndexes,
        currentSentenceIndex: activityVisibleRange?.start ?? null,
        navigatedSentenceIndex: reviewHighlightCursor,
        direction: "down",
      }),
    }),
    [
      activityVisibleRange?.start,
      reviewHighlightCursor,
      reviewHighlightSentenceIndexes,
    ],
  );
  const selectedArticleId = getReadingReviewSessionArticleId(selectedArticle);
  const readingActivityContribution = useMemo(
    () =>
      buildReadingActivityContribution({
        article: selectedArticle,
        visibleRange: activityVisibleRange,
        selectedLookup: activitySelectedLookup,
        recentLookups: activityRecentLookups,
        mode: isContentReviewMode ? "review" : "article",
      }),
    [
      isContentReviewMode,
      activityRecentLookups,
      activitySelectedLookup,
      activityVisibleRange,
      selectedArticle,
    ],
  );
  const readingActivitySignature = useMemo(
    () =>
      [
        selectedArticle?.id || "",
        activityVisibleRange?.start ?? "",
        activityVisibleRange?.end ?? "",
        activitySelectedLookup?.term || "",
        activitySelectedLookup?.sentenceIndex ?? "",
        activityRecentLookups
          .map(
            (lookup) =>
              `${lookup.term}:${lookup.sentenceIndex ?? ""}:${lookup.createdAt || ""}`,
          )
          .join("|"),
        isContentReviewMode ? "review" : "article",
      ].join(":"),
    [
      isContentReviewMode,
      activityRecentLookups,
      activitySelectedLookup,
      activityVisibleRange,
      selectedArticle?.id,
    ],
  );

  useActivitySource(
    "web:reading-mode",
    readingActivityContribution
      ? {
          contribution: readingActivityContribution,
          role: "primary",
          attention: "focused",
          signature: readingActivitySignature,
        }
      : null,
  );

  useEffect(() => {
    setActivityVisibleRange(null);
    setActivitySelectedLookup(undefined);
  }, [selectedArticle?.id]);

  const customWordbookBanner =
    customWordbookBannerDismissed ||
    (settings.activeWordbookWords || []).length > 0
      ? null
      : CUSTOM_WORDBOOK_BANNER_MESSAGE;

  const handleDismissCustomWordbookBanner = useCallback(() => {
    setCustomWordbookBannerDismissed(true);
    persistCustomWordbookBannerDismissal();
  }, []);

  // Sentence Inspector state (for unclear sentences)
  const [selectedSentence, setSelectedSentence] = useState<string | null>(null);
  const [selectedSentenceInfo, setSelectedSentenceInfo] =
    useState<UnclearSentenceInfo | null>(null);
  const handleSentenceAssistanceRequested = useCallback(
    (
      stage: number,
      trigger: "inspector_opened" | "stage_selected" | "go_deeper",
    ) => {
      const resourceId = selectedArticle?.id?.trim();
      if (!resourceId) return;
      readingActivity.assistanceRequested({
        sourceId: "web:reading-mode",
        resource: {
          type: "article",
          id: resourceId,
          title: selectedArticle?.title,
        },
        sentenceIndex: selectedSentenceInfo?.sentence_index,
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
    [selectedArticle, selectedSentenceInfo?.sentence_index],
  );

  // Collocation loader for phrase highlighting
  const { getCollocations, loadCollocations, prefetchCollocations } =
    useCollocationLoader({ prefetchAhead: 5 });

  // Dialog & Toast
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(
    null,
  );

  const getFilteredCollocations = useCallback(
    (sentence: string) => {
      const rawCollocations = getCollocations(sentence) || [];
      return collocationFilterCacheRef.current.get(
        sentence,
        rawCollocations,
        settings.collocationDisplayLevel || "core",
      );
    },
    [getCollocations, settings.collocationDisplayLevel],
  );

  // Fetch available books
  const fetchBooks = useCallback(
    async (preferredBookId?: string) => {
      setIsLoading(true);
      // A known Library/deep-link target can read its retained directory now.
      // Catalog refresh is independent and must not gate that local owner.
      if (preferredBookId) {
        setSelectedBookFilename((current) => current ?? preferredBookId);
      }
      try {
        const data = await getReadingCatalog(runtimeSettings);
        const items = (data.items || []) as BookItem[];
        setBooks(items);

        let nextBookId: string | undefined;
        if (items.length > 0) {
          if (preferredBookId) {
            const matched = items.find(
              (item) =>
                item.id === preferredBookId ||
                item.filename === preferredBookId,
            );
            if (matched) {
              nextBookId = matched.id || matched.filename;
            } else {
              // Allow opening a directly provided book_id even if not in catalog yet
              nextBookId = preferredBookId;
            }
          } else {
            nextBookId = items[0].id || items[0].filename;
          }
        } else if (preferredBookId) {
          // Catalog may be empty for source-subscription books; still try direct open.
          nextBookId = preferredBookId;
        }

        if (nextBookId) {
          // A late catalog response must not replace a newer book selection.
          setSelectedBookFilename((current) => current ?? nextBookId);
          return;
        }
      } catch (e) {
        // A known directory or open article owns its own required-content errors.
        // This catalog only enriches the book selector; do not interrupt retained use.
        if (preferredBookId || selectedArticleRef.current) {
          reportWebActionFailure(e, {
            operation: "reading.catalog.load",
            severity: "warning",
          });
          return;
        }
        const feedback = resolveWebActionFailure(
          e,
          {
            titleDescriptor: describeMessage(
              "reading:feedback.libraryUnavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "reading:feedback.libraryUnavailableMessage",
            ),
          },
          { operation: "reading.catalog.load" },
        );
        addToast(formatMessage(feedback.messageDescriptor), "error");
      }
      if (!preferredBookId) setIsLoading(false);
    },
    [addToast, formatMessage, runtimeSettings],
  );

  // --- Actions ---
  const fetchArticleList = useCallback(
    async (
      filename: string,
      options: { append?: boolean; offset?: number } = {},
    ) => {
      if (!filename) return;
      const append = Boolean(options.append);
      const offset = Math.max(0, options.offset || 0);
      if (append) {
        setIsLoadingMoreArticles(true);
      } else {
        setIsLoading(true);
        setArticleListFailure(null);
        setArticles([]);
        setReaderTocUnits([]);
        setReaderTocProgressBySourceId({});
        setArticleListToc([]);
        setArticleListPage({ total: 0, nextOffset: 0, hasMore: false });
      }
      try {
        // Use merged endpoint for better performance (single request instead of two)
        const data = (await getReadingUnitsWithStatus(
          filename,
          {
            limit: READING_UNITS_PAGE_SIZE,
            offset,
          },
          runtimeSettings,
        )) as ArticleListResponse;
        const articlesData = Array.isArray(data.units) ? data.units : [];
        const tocData = Array.isArray(data.toc) ? data.toc : [];
        const responseOffset = Number.isFinite(Number(data.offset))
          ? Number(data.offset)
          : offset;
        const nextOffset = responseOffset + articlesData.length;
        const totalUnits = Number.isFinite(Number(data.total_units))
          ? Number(data.total_units)
          : nextOffset;
        const hasMore = Boolean(data.has_more ?? nextOffset < totalUnits);

        setArticles((prev) => {
          if (!append) {
            return sortReadingArticleListItems(articlesData);
          }
          const merged = new Map<string, ArticleListItem>();
          prev.forEach((item) => merged.set(item.source_id, item));
          articlesData.forEach((item) => merged.set(item.source_id, item));
          return sortReadingArticleListItems(Array.from(merged.values()));
        });
        setReaderTocUnits((prev) => {
          if (!append) {
            return articlesData;
          }
          const merged = new Map<string, ArticleListItem>();
          prev.forEach((item) => merged.set(item.source_id, item));
          articlesData.forEach((item) => merged.set(item.source_id, item));
          return sortReadingArticleListItems(Array.from(merged.values()));
        });
        setArticleListPage({ total: totalUnits, nextOffset, hasMore });
        if (!append) {
          setArticleListToc(tocData);
        }
      } catch (e) {
        reportWebActionFailure(e, {
          operation: append ? "reading.units.load_more" : "reading.units.load",
        });
        if (!append) {
          setArticleListFailure({
            targetId: filename,
            message: getArticleReaderErrorDescriptor(e),
            code: getArticleReaderErrorCode(e),
          });
        }
      } finally {
        if (append) {
          setIsLoadingMoreArticles(false);
        } else {
          setIsLoading(false);
        }
      }
    },
    [runtimeSettings],
  );

  const handleMarkArticleRead = useCallback(
    async (article: ArticleListItem) => {
      if (isContentReviewMode) return;

      const sourceId = article.source_id;
      if (!sourceId || article.status === "completed") return;

      const total = Math.max(
        Number(article.content_progress?.total) || 0,
        Number(article.progress_total) || 0,
        Number(article.sentence_count) || 0,
      );
      if (total <= 0) {
        addToast(t("reading:feedback.cannotMarkRead"), "warning");
        return;
      }

      const anchorKind = article.progress_unit === "page" ? "page" : "sentence";
      const sourceType = article.source_type || "epub";
      setMarkingReadSourceIds((prev) => new Set(prev).add(sourceId));
      try {
        await markReadingUnitCompleted({
          sourceId,
          sourceType,
          anchorKind,
          total,
          settings: runtimeSettings,
        });
        const updatedAt = new Date().toISOString();
        setArticles((prev) =>
          prev.map((item) =>
            item.source_id === sourceId
              ? {
                  ...item,
                  status: "completed",
                  content_progress: {
                    anchor: { kind: anchorKind, index: total - 1 },
                    current_index: total,
                    total,
                    updated_at: updatedAt,
                  },
                }
              : item,
          ),
        );
        addToast(t("reading:feedback.markedRead"), "success");
      } catch (error) {
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "reading:feedback.chapterNotUpdatedTitle",
            ),
            messageDescriptor: describeMessage(
              "reading:feedback.chapterNotUpdatedMessage",
            ),
          },
          { operation: "reading.chapter.mark_read" },
        );
        addToast(formatMessage(feedback.messageDescriptor), "error");
      } finally {
        setMarkingReadSourceIds((prev) => {
          const next = new Set(prev);
          next.delete(sourceId);
          return next;
        });
      }
    },
    [addToast, formatMessage, isContentReviewMode, runtimeSettings, t],
  );

  // Fetch articles when book changes
  useEffect(() => {
    if (selectedBookFilename && !bootstrapTarget.sourceId) {
      fetchArticleList(selectedBookFilename);
    }
  }, [bootstrapTarget.sourceId, fetchArticleList, selectedBookFilename]);

  const shutdownTracker = useCallback(async () => {
    const tracker = trackerRef.current;
    const bookmark = activeReadingDocumentRef.current?.bookmark;
    trackerRef.current = null;
    if (!tracker) {
      bookmark?.dispose();
      return;
    }
    try {
      await tracker.end();
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "reading.tracker.end",
        severity: "warning",
      });
    } finally {
      bookmark?.dispose();
    }
  }, []);

  const cancelDeferredLookupLogHydration = useCallback(() => {
    const handle = lookupLogHydrationHandleRef.current;
    if (handle === null) return;

    if (
      lookupLogHydrationHandleKindRef.current === "idle" &&
      typeof window.cancelIdleCallback === "function"
    ) {
      window.cancelIdleCallback(handle);
    } else {
      window.clearTimeout(handle);
    }
    lookupLogHydrationHandleRef.current = null;
    lookupLogHydrationHandleKindRef.current = null;
  }, []);

  const scheduleDeferredLookupLogHydration = useCallback(
    (callback: () => void) => {
      cancelDeferredLookupLogHydration();

      const run = () => {
        lookupLogHydrationHandleRef.current = null;
        lookupLogHydrationHandleKindRef.current = null;
        callback();
      };

      if (typeof window.requestIdleCallback === "function") {
        lookupLogHydrationHandleRef.current = window.requestIdleCallback(run, {
          timeout: 3000,
        });
        lookupLogHydrationHandleKindRef.current = "idle";
        return;
      }

      lookupLogHydrationHandleRef.current = window.setTimeout(
        run,
        DEFERRED_LOOKUP_LOG_DELAY_MS,
      );
      lookupLogHydrationHandleKindRef.current = "timeout";
    },
    [cancelDeferredLookupLogHydration],
  );

  const fetchLookupLogsPageForSource = useCallback(
    async (sourceId: string, offset: number) => {
      const page = await getVocabularyLookupLogs(
        sourceId,
        LOOKUP_LOG_PAGE_SIZE,
        offset,
        getReadingLookupLogScope(sourceId),
      );
      return Array.isArray(page) ? page : [];
    },
    [],
  );

  const fetchRemainingLookupLogsForSource = useCallback(
    async (sourceId: string, initialOffset: number) => {
      let offset = initialOffset;
      const allLogs: VocabularyLookupLogItem[] = [];

      while (true) {
        const page = await fetchLookupLogsPageForSource(sourceId, offset);
        if (page.length === 0) {
          break;
        }
        allLogs.push(...page);
        if (page.length < LOOKUP_LOG_PAGE_SIZE) {
          break;
        }
        offset += page.length;
      }

      return allLogs;
    },
    [fetchLookupLogsPageForSource],
  );

  const loadArticle = useCallback(
    async (
      sourceId: string,
      options: {
        background?: boolean;
        navigationIntent?: ReadingNavigationIntent;
        reviewItemId?: ReadingReviewEntityId;
      } = {},
    ): Promise<void> => {
      navigationIntentRef.current?.retire();
      const navigationIntent =
        !options.background && !isContentReviewMode
          ? options.navigationIntent
          : undefined;
      if (!navigationIntent) options.navigationIntent?.retire();
      navigationIntentRef.current = navigationIntent;
      readingRequestBusyRef.current = true;
      requestedReadingSourceRef.current = sourceId;
      if (!options.background) refreshReadingQueuedRef.current = false;
      if (isContentReviewMode && !options.background) {
        await stopReviewActivity("route_exit");
        setReviewActivityItem(null);
      }
      const loadEpoch = ++articleLoadEpochRef.current;
      readAbortRef.current?.abort();
      const controller = new AbortController();
      readAbortRef.current = controller;
      lookupLogsRequestRef.current = null;
      setLookupLogsLoading(false);
      cancelDeferredLookupLogHydration();
      setArticleLoadFailure(null);
      setIsLoading(true);
      let stoppingPrevious: Promise<void> | undefined;
      try {
        const admission = cache.getAdmission();
        const scope = admission.scope;
        const runtimeCurrent = authService.captureLocalAdmissionGuard();
        const readCurrent = () =>
          Boolean(
            scope &&
            cache.getAdmission() === admission &&
            authService.getSessionScope() === scope &&
            runtimeCurrent() &&
            !controller.signal.aborted &&
            !isUnmountedRef.current &&
            loadEpoch === articleLoadEpochRef.current,
          );
        if (!scope || !readCurrent()) throw new CacheReadError("obsolete");
        if (!options.background) {
          learningAttemptRef.current?.dispose();
          learningAttemptRef.current = webUsageActivity.beginAttempt(
            "reading",
            () => runtimeCurrent() && !isUnmountedRef.current,
          );
        }
        const pendingBinding = createReadingProgressBinding(scope, readCurrent);
        const loaded = await loadReadingContent({
          cache,
          reviewItemId: isContentReviewMode
            ? (options.reviewItemId ??
              activeReviewItemIdRef.current ??
              undefined)
            : undefined,
          delivery: createWebChapterDelivery(readCurrent),
          sourceId,
          locale,
          signal: controller.signal,
          navigationIntent,
          request: async (path, init) => {
            if (!readCurrent()) throw new CacheReadError("obsolete");
            const response = await authFetch(path, init);
            if (!readCurrent()) throw new CacheReadError("obsolete");
            return response;
          },
          onCore: (snapshot) => {
            if (!readCurrent()) return;
            const document = activeReadingDocumentRef.current;
            if (
              options.background &&
              document?.id === snapshot.data.id &&
              document.revision === snapshot.data.core_revision &&
              document.binding.isCurrent()
            )
              return;
            // Finish the old dirty cursor before choosing the new entry position.
            // No temporary text renderer can report an initial zero.
            stoppingPrevious ??= shutdownTracker();
            setCachedReadingPreview(snapshot.data);
          },
          readPendingProgress: async (source, signal) => {
            if (!readCurrent() || signal.aborted)
              throw new CacheReadError("obsolete");
            if (isContentReviewMode) return null;
            const pending = await readReadingProgressOutbox(
              getWebReadingProgressStorage(),
              pendingBinding,
              source.source_type,
              source.source_id,
            );
            if (!readCurrent() || signal.aborted)
              throw new CacheReadError("obsolete");
            return pending?.request ?? null;
          },
          createBookmark: isContentReviewMode
            ? undefined
            : async (core) => {
                await stoppingPrevious;
                let bookmark: ReadingBookmarkController;
                const binding = createReadingProgressBinding(
                  scope,
                  () =>
                    runtimeCurrent() &&
                    cache.getAdmission() === admission &&
                    (readCurrent() ||
                      activeReadingDocumentRef.current?.bookmark === bookmark),
                );
                bookmark = createReadingBookmarkController({
                  storage: getWebReadingProgressStorage(),
                  binding,
                  identity: readingBookmarkIdentity(core),
                  signal: new AbortController().signal,
                });
                bookmark.subscribe(() => {
                  const restriction = bookmark.getSnapshot().restriction;
                  if (
                    restriction &&
                    (restriction.code === "unauthorized" ||
                      restriction.code === "forbidden" ||
                      restriction.code === "not-found" ||
                      restriction.code === "revision-changed") &&
                    runtimeCurrent() &&
                    cache.getAdmission() === admission &&
                    activeReadingDocumentRef.current?.bookmark === bookmark
                  ) {
                    void cache.invalidateScope(
                      scope,
                      ["reading-core"],
                      restriction.code,
                    );
                  }
                });
                return bookmark;
              },
          prepareProgress: isContentReviewMode
            ? undefined
            : async (source, signal) => {
                if (options.background && !stoppingPrevious) return false;
                await stoppingPrevious;
                return createReadingProgressPreparer({
                  storage: getWebReadingProgressStorage(),
                  binding: pendingBinding,
                })(source, signal);
              },
        });
        const data = loaded.article as ReadingArticleData;

        if (!readCurrent()) {
          loaded.bookmark?.dispose();
          return;
        }

        // Vocabulary highlights from custom imported wordbook (Settings)
        data.highlightSet = articleHighlightsRef.current.build(data);
        data.wordbookPhraseSet = articleHighlightsRef.current.phrases;
        if (isContentReviewMode) {
          data.metadata = {
            ...(data.metadata || {}),
            resume_anchor: { kind: "sentence", index: 0 },
          };
        }
        // Study highlights baseline: global unknown list from bundle.study_highlights
        // (aggregated from SentenceLearningRecord word/phrase clicks).
        // Then we merge source-scoped lookup logs below for per-article lookup cards.
        const studyWordSet = new Set<string>();
        const studyPhraseSet = new Set<string>();
        (data.study_highlights || []).forEach((item: string) => {
          const lower = item.toLowerCase().trim();
          if (!lower) return;
          if (lower.includes(" ")) {
            studyPhraseSet.add(lower);
          } else if (lower.length > 1) {
            studyWordSet.add(lower);
          }
        });
        data.studyWordSet = studyWordSet;
        data.studyPhraseSet = studyPhraseSet;
        if (!loaded.bookmark || !options.background || stoppingPrevious) {
          contentReviewBaselineStudySetsRef.current = {
            wordSet: new Set(studyWordSet),
            phraseSet: new Set(studyPhraseSet),
          };
        }
        data.knownWords = new Set<string>();
        // Unclear sentence map (sentence_index -> unclear info)
        const unclearSentenceMap: Record<number, UnclearSentenceInfo> = {};
        (data.unclear_sentences || []).forEach((info) => {
          unclearSentenceMap[info.sentence_index] = info;
        });
        data.unclearSentenceMap = unclearSentenceMap;

        const refreshDecorations = () => {
          if (!loaded.bookmark) return;
          void readReadingState(
            async (path, init) => {
              if (!readCurrent()) throw new CacheReadError("obsolete");
              const response = await authFetch(path, init);
              if (!readCurrent()) throw new CacheReadError("obsolete");
              return response;
            },
            { sourceId },
            controller.signal,
          )
            .then((live) => {
              const document = activeReadingDocumentRef.current;
              if (
                !readCurrent() ||
                !document?.binding.isCurrent() ||
                document.id !== loaded.core.id ||
                document.revision !== loaded.core.core_revision ||
                !readingStateMatchesCore(loaded.core, live)
              )
                return;
              const previousBaseline =
                contentReviewBaselineStudySetsRef.current;
              const words = new Set<string>(),
                phrases = new Set<string>();
              for (const value of live.study_highlights) {
                const text = value.toLowerCase().trim();
                if (text.includes(" ")) phrases.add(text);
                else if (text.length > 1) words.add(text);
              }
              contentReviewBaselineStudySetsRef.current = {
                wordSet: words,
                phraseSet: phrases,
              };
              setSelectedArticle((previous) => {
                if (
                  !previous ||
                  previous.id !== loaded.core.id ||
                  previous.core_revision !== loaded.core.core_revision
                )
                  return previous;
                const decorated = withReadingBookmarkAnchor(
                  combineReadingCoreState(loaded.core, live),
                  parseResumeAnchor({
                    metadata: {
                      resume_anchor: previous.metadata?.resume_anchor,
                    },
                  }),
                );
                const unclearSentences: UnclearSentenceInfo[] =
                  live.unclear_sentences.flatMap((item) => {
                    const choice = item.unclear_choice;
                    return choice === "vocabulary" ||
                      choice === "grammar" ||
                      choice === "both"
                      ? [{ ...item, unclear_choice: choice }]
                      : [];
                  });
                return {
                  ...previous,
                  ...decorated,
                  source_type: previous.source_type,
                  blocks: previous.blocks,
                  sentences: previous.sentences,
                  unclear_sentences: unclearSentences,
                  studyWordSet: new Set([
                    ...Array.from(previous.studyWordSet ?? []).filter(
                      (word) => !previousBaseline.wordSet.has(word),
                    ),
                    ...words,
                  ]),
                  studyPhraseSet: new Set([
                    ...Array.from(previous.studyPhraseSet ?? []).filter(
                      (phrase) => !previousBaseline.phraseSet.has(phrase),
                    ),
                    ...phrases,
                  ]),
                  unclearSentenceMap: Object.fromEntries(
                    unclearSentences.map((item) => [item.sentence_index, item]),
                  ),
                };
              });
            })
            .catch((error: unknown) => {
              if (
                readCurrent() &&
                error instanceof CacheReadError &&
                (error.code === "unauthorized" ||
                  error.code === "forbidden" ||
                  error.code === "not-found" ||
                  error.code === "revision-changed")
              ) {
                void cache.invalidateScope(scope, ["reading-core"], error.code);
              }
            });
        };

        if (
          options.background &&
          !stoppingPrevious &&
          activeReadingDocumentRef.current?.id === data.id &&
          activeReadingDocumentRef.current.binding.isCurrent()
        ) {
          setSelectedArticle((previous) =>
            previous?.id === data.id
              ? {
                  ...previous,
                  ...data,
                  blocks: previous.blocks,
                  sentences: previous.sentences,
                  // A foreground/state refresh changes decorations, not the one-shot
                  // restore seed of the already running reader or review session.
                  metadata: {
                    ...data.metadata,
                    resume_anchor: previous.metadata?.resume_anchor,
                  },
                  knownWords: previous.knownWords,
                  ...(loaded.bookmark
                    ? {
                        studyWordSet: previous.studyWordSet,
                        studyPhraseSet: previous.studyPhraseSet,
                        unclearSentenceMap: previous.unclearSentenceMap,
                      }
                    : {}),
                }
              : previous,
          );
          refreshDecorations();
          loaded.bookmark?.dispose();
          return;
        }

        await (stoppingPrevious ?? shutdownTracker());

        if (!readCurrent()) {
          loaded.bookmark?.dispose();
          return;
        }

        const documentOwner = {
          id: data.id,
          revision: data.core_revision,
          binding: pendingBinding,
          bookmark: loaded.bookmark,
        };
        documentOwner.binding = createReadingProgressBinding(
          scope,
          () =>
            runtimeCurrent() &&
            cache.getAdmission() === admission &&
            authService.getSessionScope() === scope &&
            activeReadingDocumentRef.current === documentOwner,
        );
        activeReadingDocumentRef.current = documentOwner;
        if (!isContentReviewMode) {
          const tracker = new ReadingTracker(
            {
              id: data.id || sourceId,
              source_type: data.source_type,
              title: data.title,
              sentences: collectArticleSentences(data),
            },
            readingTrackerApi,
            documentOwner.binding,
            (status) => {
              void cache.invalidateScope(
                scope,
                ["reading-core"],
                status === 401 ? "unauthorized" : "forbidden",
              );
            },
            loaded.bookmark
              ? {
                  documentRevision: loaded.bookmark.documentRevision,
                  sync: () =>
                    documentOwner.binding.isCurrent()
                      ? loaded.bookmark!.sync()
                      : Promise.resolve(),
                  async save(request) {
                    if (
                      request.source_id !== loaded.core.id ||
                      request.source_type !== loaded.core.source_type
                    )
                      return;
                    if (documentOwner.binding.isCurrent())
                      return loaded.bookmark!.save(request);
                    // Tracker accepts navigation only under its live document binding.
                    // Drain that already-accepted final cursor under the frozen local
                    // identity after retirement; never transfer an HTTP capability.
                    await runWithRequestDeadline(async (signal) => {
                      const owner = {
                        storage: getWebReadingProgressStorage(),
                        identity: readingBookmarkIdentity(loaded.core),
                        signal,
                        binding: createReadingProgressBinding(
                          scope,
                          () => !signal.aborted,
                        ),
                      };
                      await saveReadingBookmark(
                        owner,
                        request.anchor,
                        await readReadingBookmark(owner),
                      );
                    }, 2_000);
                  },
                }
              : undefined,
          );
          const resumeAnchor = parseResumeAnchor({
            metadata: { resume_anchor: data.metadata?.resume_anchor },
          });
          tracker.setProgressSuppressed(
            Boolean(resumeAnchor && resumeAnchor.index > 0),
          );
          try {
            await tracker.start();
          } catch (error) {
            try {
              await tracker.end();
            } catch (cleanupError) {
              reportWebActionFailure(cleanupError, {
                operation: "reading.tracker.cleanup_after_start_failure",
                severity: "warning",
              });
            }
            throw error;
          }

          if (
            isUnmountedRef.current ||
            loadEpoch !== articleLoadEpochRef.current
          ) {
            await tracker.end();
            return;
          }
          trackerRef.current = tracker;
        } else {
          trackerRef.current = null;
        }

        setSelectedArticle(data);
        refreshDecorations();
        setCachedReadingPreview(null);
        collocationFilterCacheRef.current.clear();
        setLookupItems([]);
        setLookupLogsLoadedSourceId("");
        setLookupLogsHasMore(false);
        setLookupLogsLoadFailed(false);
        lookupLogsNextOffsetRef.current = 0;
        setReviewSignals({});
        setReviewSessionId(null);
        setReviewActivityItem(null);
        setReviewTargets([]);
        setReviewEvidenceSentenceIndexes(null);
        setReviewHighlightCursor(null);
        setReviewResumeSentenceIndex(null);
        setLookupSidebarMobileOpen(false);
        setVisibleCount(BATCH_SIZE);

        const applyLookupLogs = (
          logs: VocabularyLookupLogItem[],
          merge: boolean,
        ) => {
          const mappedItemsAll = mapVocabularyLookupLogsToItems(
            logs,
            (sentence) => findUniqueSentenceIndex(data, sentence),
            data.id,
          );
          const mappedItems = filterOutMasteredLookupItems(mappedItemsAll);
          if (!isContentReviewMode) {
            if (merge) {
              setLookupItems((prev) =>
                mergeReadingLookupItems(prev, mappedItems),
              );
            } else {
              setLookupItems(mappedItems);
            }
          }
          if (mappedItemsAll.length > 0) {
            if (isContentReviewMode) {
              const baseline = contentReviewBaselineStudySetsRef.current;
              mappedItemsAll.forEach((item) => {
                if (item.isMastered) return;
                const normalized = normalizeLookupText(item.text);
                if (!normalized) return;
                if (normalized.includes(" ")) {
                  baseline.phraseSet.add(normalized);
                } else {
                  baseline.wordSet.add(normalized);
                }
              });
            }
            setSelectedArticle((prev) => {
              if (!prev) return prev;
              const nextWordSet = new Set(prev.studyWordSet || []);
              const nextPhraseSet = new Set(prev.studyPhraseSet || []);
              const nextKnownWords = new Set(prev.knownWords || []);
              mappedItemsAll.forEach((item) => {
                if (item.isMastered) {
                  nextKnownWords.add(item.text);
                  return;
                }
                if (item.text.includes(" ")) {
                  nextPhraseSet.add(item.text);
                } else {
                  nextWordSet.add(item.text);
                }
              });
              return {
                ...prev,
                studyWordSet: nextWordSet,
                studyPhraseSet: nextPhraseSet,
                knownWords: nextKnownWords,
              };
            });
          }
        };

        const lookupLogSourceId = data.id || sourceId;
        if (isContentReviewMode) {
          void fetchLookupLogsPageForSource(lookupLogSourceId, 0)
            .then((logs) => {
              if (
                isUnmountedRef.current ||
                loadEpoch !== articleLoadEpochRef.current
              ) {
                return;
              }
              applyLookupLogs(logs, false);
              if (logs.length < LOOKUP_LOG_PAGE_SIZE) {
                return;
              }

              scheduleDeferredLookupLogHydration(() => {
                void fetchRemainingLookupLogsForSource(
                  lookupLogSourceId,
                  logs.length,
                )
                  .then((remainingLogs) => {
                    if (
                      isUnmountedRef.current ||
                      loadEpoch !== articleLoadEpochRef.current ||
                      remainingLogs.length === 0
                    ) {
                      return;
                    }
                    applyLookupLogs(remainingLogs, true);
                  })
                  .catch((error) => {
                    reportWebActionFailure(error, {
                      operation: "reading.lookup_logs.load_remaining",
                      severity: "warning",
                    });
                  });
              });
            })
            .catch((error) => {
              reportWebActionFailure(error, {
                operation: "reading.lookup_logs.load_initial",
                severity: "warning",
              });
              if (
                !isUnmountedRef.current &&
                loadEpoch === articleLoadEpochRef.current
              ) {
                if (!isContentReviewMode) {
                  setLookupItems([]);
                }
              }
            });
        }
      } catch (e) {
        if (e instanceof CacheReadError && e.code === "obsolete") return;
        const withdrawal =
          e instanceof CacheReadError &&
          [
            "unauthorized",
            "forbidden",
            "not-found",
            "revision-changed",
          ].includes(e.code);
        reportWebActionFailure(e, {
          operation: "reading.article.load",
          severity: options.background && !withdrawal ? "warning" : "error",
        });
        // A failed automatic refresh is not a failed active reading task.
        if (
          options.background &&
          !stoppingPrevious &&
          !withdrawal &&
          activeReadingDocumentRef.current &&
          selectedArticleRef.current
        )
          return;
        if (
          !isUnmountedRef.current &&
          loadEpoch === articleLoadEpochRef.current
        ) {
          if (withdrawal) {
            activeReadingDocumentRef.current = null;
            setSelectedArticle(null);
            setCachedReadingPreview(null);
            void shutdownTracker();
          }
          const failureMessage = getArticleReaderErrorDescriptor(e);
          setArticleLoadFailure({
            targetId: sourceId,
            message: failureMessage,
            code: getArticleReaderErrorCode(e),
          });
        }
      } finally {
        navigationIntent?.retire();
        if (navigationIntentRef.current === navigationIntent)
          navigationIntentRef.current = undefined;
        if (loadEpoch === articleLoadEpochRef.current) {
          readingRequestBusyRef.current = false;
          setIsLoading(false);
          if (refreshReadingQueuedRef.current) {
            refreshReadingQueuedRef.current = false;
            queueMicrotask(() => refreshReadingRef.current());
          }
        }
      }
    },
    [
      cancelDeferredLookupLogHydration,
      collectArticleSentences,
      fetchLookupLogsPageForSource,
      fetchRemainingLookupLogsForSource,
      findUniqueSentenceIndex,
      isContentReviewMode,
      readingTrackerApi,
      cache,
      locale,
      scheduleDeferredLookupLogHydration,
      shutdownTracker,
      stopReviewActivity,
    ],
  );

  useLayoutEffect(() => {
    refreshReadingRef.current = () => {
      const document = activeReadingDocumentRef.current;
      if (!document || isUnmountedRef.current) return;
      if (readingRequestBusyRef.current) {
        refreshReadingQueuedRef.current = true;
        return;
      }
      void loadArticle(
        trackerRef.current?.getCurrentSourceId() ?? document.id,
        {
          background: true,
        },
      );
    };
  }, [loadArticle]);
  useEffect(() => {
    const scope = cache.getScope();
    let lastForeground = 0;
    const foreground = () => {
      if (
        document.visibilityState !== "visible" ||
        Date.now() - lastForeground < 30_000
      )
        return;
      lastForeground = Date.now();
      refreshReadingRef.current();
    };
    const unsubscribe = cache.subscribe((change) => {
      if (
        !scope ||
        change.scope !== scope ||
        change.kind === "scope" ||
        (change.domains && !change.domains.includes("reading-core"))
      )
        return;
      if (change.kind === "denied") {
        const sourceId = requestedReadingSourceRef.current;
        readAbortRef.current?.abort();
        activeReadingDocumentRef.current = null;
        articleLoadEpochRef.current++;
        readingRequestBusyRef.current = false;
        refreshReadingQueuedRef.current = false;
        setCachedReadingPreview(null);
        setSelectedArticle(null);
        setIsLoading(false);
        if (sourceId) {
          const error = new CacheReadError(change.reason ?? "unavailable");
          setArticleLoadFailure({
            targetId: sourceId,
            message: getArticleReaderErrorDescriptor(error),
            code: error.code,
          });
        }
        void shutdownTracker();
      } else refreshReadingRef.current();
    });
    const unsubscribeMutations = subscribeApiMutations((event) => {
      if (
        event.scope === scope &&
        /^\/api\/(?:vocabulary\/(?:log|mastery)|sentence-study\/(?:record|review-evidence)|review\/(?:complete|correct))$/.test(
          event.path,
        )
      )
        refreshReadingRef.current();
    });
    window.addEventListener("online", foreground);
    document.addEventListener("visibilitychange", foreground);
    return () => {
      unsubscribe();
      unsubscribeMutations();
      window.removeEventListener("online", foreground);
      document.removeEventListener("visibilitychange", foreground);
    };
  }, [cache, shutdownTracker]);

  const loadLookupLogsForOpenPanel = useCallback(
    async (options: { append?: boolean; force?: boolean } = {}) => {
      if (!selectedArticle || isContentReviewMode) return;
      if (lookupLogsRequestRef.current) {
        return lookupLogsRequestRef.current;
      }

      const sourceId = selectedArticle.id;
      const append =
        options.append === true && lookupLogsLoadedSourceId === sourceId;
      if (!append && !options.force && lookupLogsLoadedSourceId === sourceId) {
        return;
      }

      const loadEpoch = articleLoadEpochRef.current;
      let requestPromise: Promise<void>;
      requestPromise = (async () => {
        setLookupLogsLoading(true);
        setLookupLogsLoadFailed(false);
        try {
          const offset = append ? lookupLogsNextOffsetRef.current : 0;
          const logs = await fetchLookupLogsPageForSource(sourceId, offset);
          if (
            isUnmountedRef.current ||
            loadEpoch !== articleLoadEpochRef.current
          ) {
            return;
          }
          const mapped = filterOutMasteredLookupItems(
            mapVocabularyLookupLogsToItems(
              logs,
              (sentence) => findUniqueSentenceIndex(selectedArticle, sentence),
              sourceId,
            ),
          );
          setLookupItems((prev) => mergeReadingLookupItems(prev, mapped));
          lookupLogsNextOffsetRef.current = offset + logs.length;
          setLookupLogsHasMore(logs.length === LOOKUP_LOG_PAGE_SIZE);
          setLookupLogsLoadedSourceId(sourceId);
        } catch (error) {
          reportWebActionFailure(error, {
            operation: "reading.lookup_logs.load_panel",
            severity: "warning",
          });
          if (
            !isUnmountedRef.current &&
            loadEpoch === articleLoadEpochRef.current
          ) {
            setLookupLogsLoadFailed(true);
            setLookupLogsLoadedSourceId(sourceId);
          }
        } finally {
          if (loadEpoch === articleLoadEpochRef.current) {
            setLookupLogsLoading(false);
          }
        }
      })().finally(() => {
        if (lookupLogsRequestRef.current === requestPromise) {
          lookupLogsRequestRef.current = null;
        }
      });
      lookupLogsRequestRef.current = requestPromise;
      return requestPromise;
    },
    [
      fetchLookupLogsPageForSource,
      findUniqueSentenceIndex,
      isContentReviewMode,
      lookupLogsLoadedSourceId,
      selectedArticle,
    ],
  );

  // --- Effects ---

  // Establish this lifetime before bootstrap can start a guarded read. React
  // StrictMode replays setup after cleanup with the same refs.
  useEffect(() => {
    isUnmountedRef.current = false;
    return () => {
      isUnmountedRef.current = true;
      readAbortRef.current?.abort();
      activeReadingDocumentRef.current = null;
      initializedRef.current = false;
      articleLoadEpochRef.current += 1;
      if (jumpRetryTimerRef.current !== null) {
        window.clearInterval(jumpRetryTimerRef.current);
        jumpRetryTimerRef.current = null;
      }
      cancelDeferredLookupLogHydration();
      void shutdownTracker();
    };
  }, [cancelDeferredLookupLogHydration, shutdownTracker]);

  useEffect(() => {
    if (!lookupSidebarOpen && !lookupSidebarMobileOpen) return;
    void loadLookupLogsForOpenPanel();
  }, [loadLookupLogsForOpenPanel, lookupSidebarMobileOpen, lookupSidebarOpen]);

  useEffect(() => {
    if (initializedRef.current) {
      return;
    }
    initializedRef.current = true;

    const { sourceId: urlSourceId, preferredBookId } = bootstrapTarget;

    if (urlSourceId) {
      void loadArticle(urlSourceId);
    } else {
      void fetchBooks(preferredBookId || undefined);
    }
  }, [bootstrapTarget, loadArticle, fetchBooks]);

  useEffect(() => {
    if (!isDirectArticleBootstrapPending || !selectedArticle) return;

    setIsDirectArticleBootstrapPending(false);
    void fetchBooks(bootstrapTarget.preferredBookId || undefined);
  }, [
    bootstrapTarget.preferredBookId,
    fetchBooks,
    isDirectArticleBootstrapPending,
    selectedArticle,
  ]);

  useEffect(() => {
    setSelectedArticle((prev) => {
      if (!prev) {
        return prev;
      }

      const nextHighlightSet = buildCustomHighlightSetForArticle(prev);
      const prevHighlightSet = prev.highlightSet || new Set<string>();
      if (
        prevHighlightSet.size === nextHighlightSet.size &&
        Array.from(nextHighlightSet).every((word) => prevHighlightSet.has(word))
      ) {
        if (prev.wordbookPhraseSet === customWordbookPhraseSet) return prev;
      }

      return {
        ...prev,
        highlightSet: nextHighlightSet,
        wordbookPhraseSet: customWordbookPhraseSet,
      };
    });
  }, [buildCustomHighlightSetForArticle, customWordbookPhraseSet]);

  useEffect(() => {
    setActiveReviewItemId(reviewItemId);
    setReviewSessionId(null);
    setReviewSignals({});
    setPendingReviewSignalWrites(0);
    articleAccepted.current = false;
  }, [reviewItemId]);

  useEffect(() => {
    setReviewActivityItem(null);
    setReviewTargets([]);
    setReviewEvidenceSentenceIndexes(null);
    setReviewHighlightCursor(null);
  }, [activeReviewItemId, isContentReviewMode, selectedArticleId]);

  const reviewContentRevision = selectedArticle
    ? learningContentRevision(selectedArticle)
    : "";
  const explicitChapterSentenceIndex = chapter?.session.data.explicitSelection
    ? chapter.session.data.current?.sentence_index
    : null;
  useEffect(() => {
    if (
      !isContentReviewMode ||
      !selectedArticleId ||
      (hasChapter &&
        (selectedArticleId !== chapterUnitId ||
          activeReviewItemId !== reviewItemId)) ||
      activeReviewItemId === null ||
      reviewSessionId !== null
    ) {
      return;
    }

    const requestEpoch = ++reviewSessionRequestEpochRef.current;
    let cancelled = false;
    setIsReviewSessionLoading(true);

    void startReadingReviewSession(activeReviewItemId, runtimeSettings, {
      content_revision: reviewContentRevision,
    })
      .then((response) => {
        if (
          cancelled ||
          requestEpoch !== reviewSessionRequestEpochRef.current
        ) {
          return;
        }
        const nextSessionId = response?.session_id;
        if (
          nextSessionId === undefined ||
          nextSessionId === null ||
          String(nextSessionId).trim() === ""
        ) {
          throw new Error("Missing session_id");
        }
        const responseItem = response?.item;
        const responseItemId = String(responseItem?.id ?? "").trim();
        const responseSourceType = String(
          responseItem?.source_type ?? "",
        ).trim();
        const responseSourceId = String(
          responseItem?.unit_source_id ?? "",
        ).trim();
        if (
          responseItemId !== String(activeReviewItemId) ||
          !responseSourceType ||
          !responseSourceId
        ) {
          throw new Error("Invalid Article Review activity context");
        }
        const contextSessionId = String(nextSessionId);
        readingReviewContextSequenceRef.current = 0;
        readingReviewExitedSessionRef.current = null;
        reviewActivity.sessionStarted({
          sourceId: "web:reading-review",
          reviewSessionId: contextSessionId,
          reviewMode: "reading",
          sequence: ++readingReviewContextSequenceRef.current,
          initialItemCount: 1,
        });
        setReviewSessionId(nextSessionId);
        setReviewActivityItem({
          reviewKind: "article",
          reviewItemId: responseItemId,
          reviewMode: "due",
          sourceType: responseSourceType,
          sourceId: responseSourceId,
          reviewSessionId: String(nextSessionId),
        });
        setReviewSignals(
          Object.fromEntries(
            (response.signals || []).map((signal) => [
              signal.signal_key,
              signal,
            ]),
          ),
        );
        setReviewTargets(response.review_targets || []);
        const evidenceSentenceIndexes =
          getReadingReviewHighlightSentenceIndexes(
            (response.highlight_sentence_indexes || []).map(
              (sentenceIndex) => ({ sentenceIndex }),
            ),
            selectedArticleSentenceCount,
          );
        const rawResumeSentenceIndex = response.progress?.sentence_index;
        const progressSentenceIndex =
          typeof rawResumeSentenceIndex === "number" &&
          Number.isFinite(rawResumeSentenceIndex) &&
          rawResumeSentenceIndex >= 0 &&
          rawResumeSentenceIndex < selectedArticleSentenceCount
            ? Math.floor(rawResumeSentenceIndex)
            : null;
        const explicitIndex = explicitChapterSentenceIndex;
        const initialSentenceIndex =
          explicitIndex != null &&
          evidenceSentenceIndexes.includes(explicitIndex)
            ? explicitIndex
            : getReadingReviewResumeSentenceIndex({
                sentenceIndexes: evidenceSentenceIndexes,
                progressSentenceIndex,
              });
        setReviewEvidenceSentenceIndexes(evidenceSentenceIndexes);
        setReviewHighlightCursor(
          initialSentenceIndex !== null &&
            evidenceSentenceIndexes.includes(initialSentenceIndex)
            ? initialSentenceIndex
            : null,
        );
        setReviewResumeSentenceIndex(
          initialSentenceIndex !== null && initialSentenceIndex > 0
            ? initialSentenceIndex
            : null,
        );
      })
      .catch((error) => {
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "reading:feedback.reviewUnavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "reading:feedback.reviewUnavailableMessage",
            ),
          },
          { operation: "reading_review.session.start" },
        );
        if (
          !cancelled &&
          requestEpoch === reviewSessionRequestEpochRef.current
        ) {
          setReviewActivityItem(null);
          setReviewTargets([]);
          setReviewEvidenceSentenceIndexes([]);
          setReviewHighlightCursor(null);
          setReviewResumeSentenceIndex(null);
          addToast(formatMessage(feedback.messageDescriptor), "error");
        }
      })
      .finally(() => {
        if (
          !isUnmountedRef.current &&
          requestEpoch === reviewSessionRequestEpochRef.current
        ) {
          setIsReviewSessionLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    addToast,
    activeReviewItemId,
    chapterUnitId,
    explicitChapterSentenceIndex,
    formatMessage,
    hasChapter,
    isContentReviewMode,
    reviewContentRevision,
    reviewItemId,
    reviewSessionId,
    runtimeSettings,
    selectedArticleId,
    selectedArticleSentenceCount,
  ]);

  useEffect(() => {
    if (
      !isContentReviewMode ||
      reviewSessionId === null ||
      reviewResumeSentenceIndex !== null ||
      !selectedArticleId
    ) {
      return;
    }
    const visibleRange = activityVisibleRange;
    const sentenceIndex =
      reviewHighlightCursor !== null &&
      visibleRange !== null &&
      reviewHighlightCursor >= visibleRange.start &&
      reviewHighlightCursor <= visibleRange.end
        ? reviewHighlightCursor
        : (visibleRange?.start ?? null);
    const timeoutId = window.setTimeout(() => {
      void saveReadingReviewProgress(
        reviewSessionId,
        sentenceIndex,
        runtimeSettings,
        selectedArticleId,
      ).catch((error) => {
        reportWebActionFailure(error, {
          operation: "reading_review.progress.save",
          severity: "warning",
        });
      });
    }, 800);
    return () => window.clearTimeout(timeoutId);
  }, [
    isContentReviewMode,
    activityVisibleRange,
    reviewHighlightCursor,
    reviewResumeSentenceIndex,
    reviewSessionId,
    runtimeSettings,
    selectedArticleId,
  ]);

  const recordPronunciationStarted = useCallback(
    (text: string, trigger: "explicit" | "auto") => {
      if (!isContentReviewMode) return;
      recordReviewInteraction();
      if (
        activeReviewItemId !== null &&
        reviewSessionId !== null &&
        selectedArticle?.id
      ) {
        reviewActivity.audioPlayed({
          sourceId: "web:reading-review",
          resource: {
            type: "article",
            id: selectedArticle.id,
            title: selectedArticle.title,
          },
          reviewItemId: String(activeReviewItemId),
          reviewMode: "reading",
          reviewSessionId: String(reviewSessionId),
          sequence: ++readingReviewContextSequenceRef.current,
          target: "lookup_term",
          trigger,
          sentence: text,
        });
      }
    },
    [
      activeReviewItemId,
      isContentReviewMode,
      recordReviewInteraction,
      reviewSessionId,
      selectedArticle,
    ],
  );

  const jumpToSentence = useCallback(
    (sentenceIndex: number) => {
      const targetIndex = Math.max(0, Math.floor(sentenceIndex));
      if (readerHandleRef.current) {
        readerHandleRef.current.scrollToSentence(targetIndex, "center");
        return;
      }

      setVisibleCount((prev) => Math.max(prev, targetIndex + 1));

      const tryScroll = () => {
        const target = document.querySelector<HTMLElement>(
          `[data-sentence-idx="${targetIndex}"]`,
        );
        if (!target) {
          return false;
        }
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        return true;
      };

      if (tryScroll()) {
        return;
      }

      if (jumpRetryTimerRef.current !== null) {
        window.clearInterval(jumpRetryTimerRef.current);
      }

      let attempts = 0;
      jumpRetryTimerRef.current = window.setInterval(() => {
        attempts += 1;
        if (tryScroll() || attempts >= 20) {
          if (jumpRetryTimerRef.current !== null) {
            window.clearInterval(jumpRetryTimerRef.current);
            jumpRetryTimerRef.current = null;
          }
        }
      }, 120);
    },
    [setVisibleCount],
  );

  const jumpToReviewHighlight = useCallback(
    (sentenceIndex: number) => {
      setReviewHighlightCursor(sentenceIndex);
      jumpToSentence(sentenceIndex);
    },
    [jumpToSentence],
  );

  const rebuildContentReviewStudySets = useCallback(
    (items: ReadingLookupItem[]) => {
      setSelectedArticle((prev) => {
        if (!prev) return prev;
        const knownWords = prev.knownWords || new Set<string>();
        const baseline = contentReviewBaselineStudySetsRef.current;
        const nextWordSet = new Set(
          Array.from(baseline.wordSet).filter((text) => !knownWords.has(text)),
        );
        const nextPhraseSet = new Set(
          Array.from(baseline.phraseSet).filter(
            (text) => !knownWords.has(text),
          ),
        );

        items.forEach((item) => {
          const normalized = normalizeLookupText(item.text);
          if (!normalized || knownWords.has(normalized)) return;
          if (normalized.includes(" ")) {
            nextPhraseSet.add(normalized);
          } else {
            nextWordSet.add(normalized);
          }
        });

        return {
          ...prev,
          studyWordSet: nextWordSet,
          studyPhraseSet: nextPhraseSet,
        };
      });
    },
    [],
  );

  useEffect(() => {
    if (!isContentReviewMode || !selectedArticleId) return;
    const restoredItems: ReadingLookupItem[] = reviewSignalsList.map(
      (signal) => ({
        key: signal.signal_key,
        text: signal.normalized_query,
        sentence: signal.sentence_text,
        sentenceIndex: signal.sentence_index,
        sourceId: selectedArticleId,
        createdAt: signal.observed_at,
        count: 1,
      }),
    );
    const targetItems: ReadingLookupItem[] = reviewTargets.map((target) => ({
      key: `review-target:${target.query_type}:${target.sentence_index}:${target.normalized_query}`,
      text: target.normalized_query,
      sentence: target.sentence_text,
      sentenceIndex: target.sentence_index,
      sourceId: selectedArticleId,
      createdAt: "",
      count: 1,
    }));
    setLookupItems(restoredItems);
    rebuildContentReviewStudySets([...targetItems, ...restoredItems]);
  }, [
    isContentReviewMode,
    rebuildContentReviewStudySets,
    reviewSignalsList,
    reviewTargets,
    selectedArticleId,
  ]);

  useEffect(() => {
    if (
      reviewResumeSentenceIndex !== null &&
      activityVisibleRange?.start === reviewResumeSentenceIndex
    ) {
      setReviewResumeSentenceIndex(null);
    }
  }, [activityVisibleRange?.start, reviewResumeSentenceIndex]);

  const removeLookupItem = useCallback(
    async (item: ReadingLookupItem) => {
      if (isContentReviewMode) return;
      const previousItems = lookupItems;
      const nextItems = lookupItems.filter((it) => it.key !== item.key);
      setLookupItems(nextItems);

      setSelectedArticle((prev) => {
        if (!prev) return prev;
        const lower = normalizeLookupText(item.text);
        const nextWordSet = new Set(prev.studyWordSet || []);
        const nextPhraseSet = new Set(prev.studyPhraseSet || []);
        nextWordSet.delete(lower);
        nextPhraseSet.delete(lower);
        return {
          ...prev,
          studyWordSet: nextWordSet,
          studyPhraseSet: nextPhraseSet,
        };
      });

      if (!item.id) {
        return;
      }

      try {
        const currentSentenceIndex = findUniqueSentenceIndex(
          selectedArticle,
          item.sentence,
        );
        await deleteVocabularyLookup(
          item.id,
          selectedArticle?.id,
          currentSentenceIndex ?? undefined,
        );
      } catch (error) {
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "reading:feedback.lookupNotRemovedTitle",
            ),
            messageDescriptor: describeMessage(
              "reading:feedback.lookupNotRemovedMessage",
            ),
          },
          { operation: "reading.lookup.delete" },
        );
        setLookupItems(previousItems);
        setSelectedArticle((prev) => {
          if (!prev) return prev;
          const nextWordSet = new Set(prev.studyWordSet || []);
          const nextPhraseSet = new Set(prev.studyPhraseSet || []);
          if (item.text.includes(" ")) {
            nextPhraseSet.add(item.text);
          } else {
            nextWordSet.add(item.text);
          }
          return {
            ...prev,
            studyWordSet: nextWordSet,
            studyPhraseSet: nextPhraseSet,
          };
        });
        addToast(formatMessage(feedback.messageDescriptor), "error");
      }
    },
    [
      addToast,
      findUniqueSentenceIndex,
      formatMessage,
      isContentReviewMode,
      lookupItems,
      selectedArticle,
    ],
  );

  const currentChapterEntry = chapter?.session.data.current;
  const chapterLocator = chapter?.locator;
  const sentenceLocatorReady = Boolean(
    chapter?.sentence &&
    selectedArticle &&
    chapterLocator?.locator_status === "exact" &&
    chapterLocator.source_id === selectedArticle.id &&
    chapterLocator.sentence_index != null &&
    collectArticleSentences(selectedArticle)[chapterLocator.sentence_index] ===
      chapter.sentence.currentItem?.sentence_text &&
    (!chapterLocator.content_revision ||
      chapterLocator.content_revision ===
        learningContentRevision(selectedArticle)),
  );
  const lookupSelectionGeneration = useRef(0);
  const handleWordClick = useCallback(
    async (
      word: string,
      sentence: string,
      keyWord?: string,
      lookupOrigin?: LookupOrigin,
      quickHighlight = false,
    ) => {
      const generation = ++lookupSelectionGeneration.current;
      const expectedTask = reviewTaskRef.current;
      if (chapter) {
        setSelectedHelpSentence(null);
        setHelpOpen(false);
      }
      if (
        chapter?.sentence &&
        chapter.session.data.current?.task.eligible &&
        sentence === chapter.sentence.currentItem?.sentence_text
      ) {
        if (!sentenceLocatorReady) return;
        const current = authService.captureLocalAdmissionGuard();
        if (
          !(await chapter.sentence.ensureForgotBeforeAnswerHelp("lookup")) ||
          !current() ||
          isUnmountedRef.current ||
          reviewTaskRef.current !== expectedTask ||
          lookupSelectionGeneration.current !== generation
        )
          return;
      }
      const normalizedLookupText = word.toLowerCase().trim();
      const sourceId = (selectedArticle?.id || "").trim();
      const sentenceIndex = resolveSentenceIndex(selectedArticle, sentence);

      if (normalizedLookupText && sourceId) {
        const lookupContext: LookupSelectionActivityState = {
          term: normalizedLookupText,
          keyWord,
          sentenceIndex,
          sentenceText: sentence,
          sourceId,
          createdAt: new Date().toISOString(),
        };
        setActivitySelectedLookup(lookupContext);
        readingActivity.lookupOpened({
          sourceId: "web:reading-mode",
          resource: {
            type: "article",
            id: sourceId,
            title: selectedArticle?.title,
          },
          term: normalizedLookupText,
          sentenceIndex,
          sentence,
          keyWord,
        });
      }

      if (
        effectiveMarkerModeEnabled ||
        (quickHighlight && !isContentReviewMode)
      ) {
        const normalizedText = normalizedLookupText;
        if (!normalizedText || !sourceId) {
          return;
        }
        const sourceType = selectedArticle?.source_type || "epub";
        wordWise.reveal(normalizedText, sentence);

        const fallbackKey = `${sourceId}:${sentenceIndex}:${normalizedText}`;
        const optimisticKey = `temp:${fallbackKey}:${Date.now()}`;

        setLookupItems((prev) =>
          upsertLookupItem(prev, {
            key: optimisticKey,
            text: normalizedText,
            sentence,
            sentenceIndex,
            sourceId,
          }),
        );

        setSelectedArticle((prev) => {
          if (!prev) return prev;
          if (prev.knownWords?.has(normalizedText)) {
            return prev;
          }
          const nextSets = applyLookupToStudySets(
            prev.studyWordSet || new Set<string>(),
            prev.studyPhraseSet || new Set<string>(),
            normalizedText,
          );
          return {
            ...prev,
            studyWordSet: nextSets.wordSet,
            studyPhraseSet: nextSets.phraseSet,
          };
        });

        void vocabularyApi
          .logLookup({
            word: normalizedText,
            context_sentence: sentence,
            source_type: sourceType,
            source_id: sourceId,
            content_revision: selectedArticle
              ? learningContentRevision(selectedArticle)
              : undefined,
            sentence_index: sentenceIndex,
            ...(lookupSourceTitle ? { source_title: lookupSourceTitle } : {}),
            ...(selectedArticle?.title
              ? { chapter_title: selectedArticle.title }
              : {}),
          })
          .then((logRes) => {
            const lookupId =
              logRes && "id" in logRes && typeof logRes.id === "number"
                ? logRes.id
                : undefined;
            if (lookupId)
              setLookupItems((prev) =>
                attachLookupId(prev, optimisticKey, lookupId),
              );
          })
          .catch((error) => {
            reportWebActionFailure(error, {
              operation: "reading.lookup.save",
              severity: "warning",
            });
            addToast(t("reading:feedback.lookupNotSaved"), "warning");
          });

        if (settings.markerModePrefetchExplanation) {
          prefetchContextExplanation(normalizedText, sentence, "default");
        }
        return;
      }

      const articleSentences = collectArticleSentences(selectedArticle);
      const contextWindow = articleSentences
        .slice(Math.max(0, sentenceIndex - 4), sentenceIndex + 6)
        .map((text, offset) => ({
          text,
          index: Math.max(0, sentenceIndex - 4) + offset,
        }));
      hookOpenLookup({
        text: word,
        sentence,
        keyWord,
        sceneKind: isContentReviewMode ? "review" : "reading",
        source: {
          sourceType: selectedArticle?.source_type || "epub",
          resourceId: selectedArticle?.id || null,
          sourceId: selectedArticle?.id
            ? `${selectedArticle.id}:${sentenceIndex}`
            : null,
          sourceTitle: lookupSourceTitle,
          chapterTitle: selectedArticle?.title || null,
        },
        location: { sentenceIndex },
        contextWindow,
        lookupOrigin,
      });
      if (
        isContentReviewMode &&
        !chapter?.sentence &&
        reviewItemId !== null &&
        !articleAccepted.current &&
        selectedArticle?.id
      ) {
        const normalizedText = normalizeLookupText(word);
        if (!normalizedText) {
          return;
        }
        const sentenceIndex = resolveSentenceIndex(selectedArticle, sentence);
        const sourceId = selectedArticle.id;
        if (reviewSessionId === null) {
          addToast(t("reading:feedback.reviewStarting"), "warning");
          return;
        }
        const nextSignals = addReadingReviewSignal(
          {},
          {
            sourceId,
            sentenceIndex,
            sentence: sentence || normalizedText,
            text: normalizedText,
          },
        );
        const signal = Object.values(nextSignals)[0];
        if (!signal) return;

        setLookupItems((prev) =>
          upsertLookupItem(prev, {
            key: signal.signal_key,
            text: normalizedText,
            sentence,
            sentenceIndex,
            sourceId,
          }),
        );

        setSelectedArticle((prev) => {
          if (!prev || prev.knownWords?.has(normalizedText)) {
            return prev;
          }
          const nextSets = applyLookupToStudySets(
            prev.studyWordSet || new Set<string>(),
            prev.studyPhraseSet || new Set<string>(),
            normalizedText,
          );
          return {
            ...prev,
            studyWordSet: nextSets.wordSet,
            studyPhraseSet: nextSets.phraseSet,
          };
        });

        setReviewSignals((prev) => ({
          ...prev,
          [signal.signal_key]: signal,
        }));
        setPendingReviewSignalWrites((count) => count + 1);
        const expectedTask = reviewTaskRef.current;
        void recordReadingReviewSignal(
          reviewSessionId,
          sourceId,
          signal,
          runtimeSettings,
        )
          .then((persisted) => {
            if (reviewTaskRef.current !== expectedTask) return;
            setReviewSignals((prev) =>
              replaceReadingReviewSignal(prev, signal.signal_key, persisted),
            );
          })
          .catch((error) => {
            if (reviewTaskRef.current !== expectedTask) return;
            const feedback = resolveWebActionFailure(
              error,
              {
                titleDescriptor: describeMessage(
                  "reading:feedback.reviewNoteNotSavedTitle",
                ),
                messageDescriptor: describeMessage(
                  "reading:feedback.reviewNoteNotSavedMessage",
                ),
              },
              { operation: "reading_review.signal.save" },
            );
            setReviewSignals((prev) =>
              removeReadingReviewSignal(prev, signal.signal_key),
            );
            addToast(formatMessage(feedback.messageDescriptor), "error");
          })
          .finally(() => {
            if (reviewTaskRef.current !== expectedTask) return;
            setPendingReviewSignalWrites((count) => Math.max(0, count - 1));
          });
      }
    },
    [
      collectArticleSentences,
      chapter,
      sentenceLocatorReady,
      reviewItemId,
      effectiveMarkerModeEnabled,
      formatMessage,
      hookOpenLookup,
      isContentReviewMode,
      lookupSourceTitle,
      resolveSentenceIndex,
      selectedArticle,
      settings.markerModePrefetchExplanation,
      wordWise,
      addToast,
      prefetchContextExplanation,
      reviewSessionId,
      runtimeSettings,
      t,
    ],
  );

  const masteryInFlight = useRef(new Set<string>());
  const masteryOwner = useRef(0);
  useLayoutEffect(() => {
    masteryOwner.current += 1;
    return () => {
      masteryOwner.current += 1;
    };
  }, [selectedArticle?.id]);
  const handleMarkAsKnown = useCallback(
    async (word: string, forceKnown = false) => {
      const runtimeCurrent = authService.captureRuntimeGuard();
      const owner = masteryOwner.current;
      const isCurrent = () =>
        runtimeCurrent() && owner === masteryOwner.current;
      const lowerWord = normalizeLookupText(word);
      if (!lowerWord || masteryInFlight.current.has(lowerWord)) return;
      masteryInFlight.current.add(lowerWord);
      const isCurrentlyKnown = !forceKnown && readerKnownWords.has(lowerWord);
      closeInspector();
      try {
        await setLexicalMastery({ text: word, mastered: !isCurrentlyKnown });
        if (!isCurrent()) return;

        if (selectedArticle) {
          setSelectedArticle((prev) => {
            if (!prev) return prev;
            const newHighlightSet = new Set(prev.highlightSet || []);
            const newStudyWordSet = new Set(prev.studyWordSet || []);
            const newStudyPhraseSet = new Set(prev.studyPhraseSet || []);
            const newKnownWords = new Set(prev.knownWords || []);

            if (isCurrentlyKnown) {
              newKnownWords.delete(lowerWord);
              if (lowerWord.includes(" ")) {
                newStudyPhraseSet.add(lowerWord);
              } else {
                newStudyWordSet.add(lowerWord);
              }
            } else {
              newHighlightSet.delete(lowerWord);
              newStudyWordSet.delete(lowerWord);
              newStudyPhraseSet.delete(lowerWord);
              newKnownWords.add(lowerWord);
            }

            return {
              ...prev,
              highlightSet: newHighlightSet,
              studyWordSet: newStudyWordSet,
              studyPhraseSet: newStudyPhraseSet,
              knownWords: newKnownWords,
            };
          });
        }

        if (!isCurrentlyKnown && !isContentReviewMode) {
          setLookupItems((items) =>
            items.filter(
              (item) => normalizeLookupText(item.text) !== lowerWord,
            ),
          );
        }

        recordLookupInteraction({
          type: "vocabulary_mastery_changed",
          mastered: !isCurrentlyKnown,
        });
        addToast(
          t(
            isCurrentlyKnown
              ? "reading:feedback.markedLearning"
              : "reading:feedback.markedKnown",
            { word },
          ),
          "success",
        );
      } catch (e) {
        if (!isCurrent()) return;
        const feedback = resolveWebActionFailure(
          e,
          {
            titleDescriptor: describeMessage(
              "reading:feedback.wordStatusNotUpdatedTitle",
            ),
            messageDescriptor: describeMessage(
              "reading:feedback.wordStatusNotUpdatedMessage",
            ),
          },
          { operation: "reading.vocabulary_mastery.update" },
        );
        addToast(formatMessage(feedback.messageDescriptor), "error", 0, {
          label: t("common:actions.retry"),
          onClick: () => {
            if (isCurrent()) void handleMarkAsKnown(word, forceKnown);
          },
        });
      } finally {
        masteryInFlight.current.delete(lowerWord);
      }
    },
    [
      addToast,
      closeInspector,
      formatMessage,
      isContentReviewMode,
      readerKnownWords,
      recordLookupInteraction,
      selectedArticle,
      t,
    ],
  );

  const exitContentReviewTo = useCallback(
    async (href: string) => {
      articleLoadEpochRef.current += 1;
      const contextSessionId =
        reviewSessionId === null ? null : String(reviewSessionId);
      await stopReviewActivity("route_exit");
      if (
        contextSessionId &&
        readingReviewExitedSessionRef.current !== contextSessionId
      ) {
        readingReviewExitedSessionRef.current = contextSessionId;
        reviewActivity.sessionExited({
          sourceId: "web:reading-review",
          reviewSessionId: contextSessionId,
          reviewMode: "reading",
          sequence: ++readingReviewContextSequenceRef.current,
          reviewedItemCount: 0,
          reason: "route_exit",
        });
      }
      setReviewActivityItem(null);
      await shutdownTracker();
      setIsLoading(false);
      setSelectedArticle(null);
      setLookupItems([]);
      setReviewSignals({});
      setReviewSessionId(null);
      setReviewTargets([]);
      setReviewEvidenceSentenceIndexes(null);
      setReviewHighlightCursor(null);
      setReviewResumeSentenceIndex(null);
      setLookupSidebarMobileOpen(false);
      closeInspector();
      navigate(href);
    },
    [
      closeInspector,
      navigate,
      reviewSessionId,
      shutdownTracker,
      stopReviewActivity,
    ],
  );

  const retireReader = useCallback(async () => {
    const epoch = ++articleLoadEpochRef.current;
    readAbortRef.current?.abort();
    requestedReadingSourceRef.current = null;
    await shutdownTracker();
    if (isUnmountedRef.current || articleLoadEpochRef.current !== epoch) {
      return false;
    }
    activeReadingDocumentRef.current = null;
    return true;
  }, [shutdownTracker]);

  const handleBookComplete = useCallback(async () => {
    if (!(await retireReader())) return;
    // Keep the completed cover mounted until the whole Reading route exits.
    // Clearing selectedArticle here would briefly reveal the chapter list.
    exitReading();
  }, [exitReading, retireReader]);

  const handleBackToLibrary = useCallback(async () => {
    if (isContentReviewMode) {
      await exitContentReviewTo(
        chapter?.route.returnTo ?? "/review?tab=reading",
      );
      return;
    }

    if (!(await retireReader())) return;
    setIsLoading(false);
    setArticleLoadFailure(null);
    setSelectedArticle(null);
    setCachedReadingPreview(null);
    setLookupItems([]);
    setReviewSignals({});
    setReviewSessionId(null);
    setReviewActivityItem(null);
    setReviewTargets([]);
    setReviewEvidenceSentenceIndexes(null);
    setReviewHighlightCursor(null);
    setReviewResumeSentenceIndex(null);
    setLookupSidebarMobileOpen(false);
    closeInspector();
    await refreshReadingLibraryAfterExit({
      isContentReviewMode,
      selectedBookFilename,
      refreshArticleList: fetchArticleList,
    });
  }, [
    closeInspector,
    chapter?.route.returnTo,
    exitContentReviewTo,
    fetchArticleList,
    isContentReviewMode,
    retireReader,
    selectedBookFilename,
  ]);

  const handleCompleteContentReview = useCallback(async () => {
    if (
      !isContentReviewMode ||
      activeReviewItemId === null ||
      reviewSessionId === null
    ) {
      return;
    }
    if (pendingReviewSignalWrites > 0) {
      addToast(t("reading:feedback.waitForSignal"), "warning");
      return;
    }

    setIsReviewSubmitting(true);
    try {
      if (!articleAccepted.current) {
        const current = authService.captureRuntimeGuard();
        await completeReadingReviewSession(reviewSessionId, runtimeSettings);
        if (!current() || reviewTaskRef.current !== reviewTaskKey) return;
        articleAccepted.current = true;
        const contextSessionId = String(reviewSessionId);
        readingReviewExitedSessionRef.current = contextSessionId;
        reviewActivity.sessionCompleted({
          sourceId: "web:reading-review",
          reviewSessionId: contextSessionId,
          reviewMode: "reading",
          sequence: ++readingReviewContextSequenceRef.current,
          reviewedItemCount: 1,
        });
        await stopReviewActivity("route_exit");
        setReviewActivityItem(null);
        addToast(t("reading:feedback.reviewScheduled"), "success");
        requestReviewWorkspaceRefresh();
      }
      try {
        if (chapter) {
          await chapter.session.actions.advance();
          return;
        }
        const queue = await getReadingReviewQueue(2, runtimeSettings);
        const nextItem = (queue.items || []).find(
          (item) => String(item.id) !== String(activeReviewItemId),
        );
        if (nextItem) {
          setActiveReviewItemId(nextItem.id);
          navigate(buildReadingContentReviewUrl(nextItem));
          await loadArticle(nextItem.unit_source_id, {
            reviewItemId: nextItem.id,
          });
        } else {
          navigate("/review?tab=reading");
        }
      } catch (error) {
        reportWebActionFailure(error, {
          operation: "reading_review.next.load",
          severity: "warning",
        });
        addToast(t("reading:feedback.nextReviewUnavailable"), "warning");
        if (!chapter) navigate("/review?tab=reading");
      }
    } catch (error) {
      const feedback = resolveWebActionFailure(
        error,
        {
          titleDescriptor: describeMessage(
            "reading:feedback.reviewNotCompletedTitle",
          ),
          messageDescriptor: describeMessage(
            "reading:feedback.reviewNotCompletedMessage",
          ),
        },
        { operation: "reading_review.session.complete" },
      );
      addToast(formatMessage(feedback.messageDescriptor), "error");
    } finally {
      setIsReviewSubmitting(false);
    }
  }, [
    addToast,
    activeReviewItemId,
    chapter,
    formatMessage,
    isContentReviewMode,
    loadArticle,
    navigate,
    pendingReviewSignalWrites,
    reviewSessionId,
    reviewTaskKey,
    runtimeSettings,
    stopReviewActivity,
    t,
  ]);

  const handleImageClick = useCallback(
    (src: string, alt?: string, caption?: string) => {
      setLightboxImage({ src, alt, caption });
    },
    [],
  );

  const handleReaderNavigateToSource = useCallback(
    (sourceId: string, fragment?: string | null, depth?: number) => {
      const previous = activeReadingDocumentRef.current;
      const article = selectedArticleRef.current;
      const runtimeCurrent = authService.captureRuntimeGuard();
      // Only a user's next-unit action can annotate this foreground demand.
      // Entry, resume, refresh, retry and review all call loadArticle without it.
      const navigationIntent =
        !isContentReviewMode &&
        !readingRequestBusyRef.current &&
        previous?.binding.isCurrent() &&
        previous.id === article?.id &&
        previous.revision === article?.core_revision
          ? createReadingNavigationIntent({
              cache,
              previousSourceId: previous.id,
              previousRevision: previous.revision,
              nextSourceId: getAdjacentNavigableEpubTocItems(
                article?.metadata?.toc,
                previous.id,
              ).next?.sourceId,
              targetSourceId: sourceId,
              isCurrent: () =>
                runtimeCurrent() &&
                !isUnmountedRef.current &&
                !document.hidden &&
                navigator.onLine !== false,
            })
          : undefined;
      const normalizedFragment = fragment?.trim() || null;
      setPendingTocFragmentTarget(
        normalizedFragment
          ? { sourceId, fragment: normalizedFragment, depth }
          : null,
      );
      if (!isContentReviewMode) openChapter(sourceId);
      void loadArticle(sourceId, { navigationIntent });
    },
    [cache, isContentReviewMode, loadArticle, openChapter],
  );

  const initialTocFragment =
    selectedArticle && pendingTocFragmentTarget?.sourceId === selectedArticle.id
      ? pendingTocFragmentTarget.fragment
      : null;
  const initialTocDepth =
    selectedArticle && pendingTocFragmentTarget?.sourceId === selectedArticle.id
      ? pendingTocFragmentTarget.depth
      : null;
  const readerArticle = useMemo(() => {
    if (!selectedArticle) {
      return null;
    }

    const metadata = { ...(selectedArticle.metadata || {}) };
    if (isContentReviewMode) {
      delete metadata.resume_anchor;
    }
    const rawToc = Array.isArray(metadata.toc) ? metadata.toc : [];
    const tocUnits = readerTocUnits.length > 0 ? readerTocUnits : articles;
    if (rawToc.length > 0 || tocUnits.length > 0) {
      metadata.toc = buildEnrichedEpubToc(rawToc, tocUnits, {
        formatter,
        t,
      });
    }
    const studyWordSet = new Set([
      ...(selectedArticle.studyWordSet || []),
      ...highlightState.studyWordSet,
    ]);
    const studyPhraseSet = new Set([
      ...(selectedArticle.studyPhraseSet || []),
      ...highlightState.studyPhraseSet,
    ]);
    highlightState.masteredWordSet.forEach((word) => studyWordSet.delete(word));
    highlightState.masteredPhraseSet.forEach((phrase) =>
      studyPhraseSet.delete(phrase),
    );
    return {
      ...selectedArticle,
      metadata,
      studyWordSet,
      studyPhraseSet,
      wordbookPhraseSet: highlightState.wordbookPhraseSet,
      knownWords: readerKnownWords,
    };
  }, [
    articles,
    formatter,
    highlightState.masteredPhraseSet,
    highlightState.masteredWordSet,
    highlightState.studyPhraseSet,
    highlightState.studyWordSet,
    highlightState.wordbookPhraseSet,
    isContentReviewMode,
    readerKnownWords,
    readerTocUnits,
    selectedArticle,
    t,
  ]);

  const handleReaderInitialPositionReady = useCallback(
    (articleId: string) => {
      if (articleId === selectedArticle?.id) {
        setActivityReadyArticle(articleId);
        setIsDirectArticlePositionPending(false);
        if (isContentReviewMode) {
          setReviewResumeSentenceIndex(null);
        }
      }
    },
    [isContentReviewMode, selectedArticle?.id],
  );
  const isWaitingForDirectArticlePosition =
    isDirectArticlePositionPending && selectedArticle !== null;
  const isWaitingForReviewSessionPosition =
    isContentReviewMode &&
    activeReviewItemId !== null &&
    (reviewEvidenceSentenceIndexes === null ||
      reviewResumeSentenceIndex !== null);
  const isWaitingForInitialPosition =
    isWaitingForDirectArticlePosition || isWaitingForReviewSessionPosition;
  // Background loading does not hide an already rendered, usable reader.
  useActiveLearning(
    Boolean(
      selectedArticle &&
      activityReadyArticle === selectedArticle.id &&
      !cachedReadingPreview &&
      !articleLoadFailure &&
      !finaleActive &&
      !isWaitingForInitialPosition,
    ),
    selectedArticle?.id,
  );

  const tocProgressSourceItemId = useMemo(() => {
    const value =
      selectedArticle?.metadata?.source_item_id ||
      selectedArticle?.metadata?.filename ||
      selectedBookFilename;
    return typeof value === "string" ? value.trim() : "";
  }, [selectedArticle?.metadata, selectedBookFilename]);

  const tocProgressSourceItemIdRef = useRef(tocProgressSourceItemId);
  useLayoutEffect(() => {
    tocProgressSourceItemIdRef.current = tocProgressSourceItemId;
  }, [tocProgressSourceItemId]);
  const readerTocProgressRequestsRef = useRef(new Map<string, Promise<void>>());

  useEffect(() => {
    setReaderTocRequested(false);
    setReaderTocUnits([]);
    setReaderTocProgressBySourceId({});
  }, [tocProgressSourceItemId]);

  const refreshReaderTocProgress = useCallback(async () => {
    if (!tocProgressSourceItemId) return;
    const existing = readerTocProgressRequestsRef.current.get(
      tocProgressSourceItemId,
    );
    if (existing) return existing;

    const sourceItemId = tocProgressSourceItemId;
    let request: Promise<void>;
    request = (async () => {
      const allUnits: ArticleListItem[] = [];
      let offset = 0;

      while (true) {
        const data = (await getReadingUnitsWithStatus(
          sourceItemId,
          { limit: READING_TOC_UNITS_PAGE_SIZE, offset },
          runtimeSettings,
        )) as ArticleListResponse;
        const page = Array.isArray(data.units) ? data.units : [];
        allUnits.push(...page);

        const responseOffset = Number.isFinite(Number(data.offset))
          ? Number(data.offset)
          : offset;
        const nextOffset = responseOffset + page.length;
        const totalUnits = Number.isFinite(Number(data.total_units))
          ? Number(data.total_units)
          : nextOffset;
        const hasMore = Boolean(data.has_more ?? nextOffset < totalUnits);
        if (!hasMore || page.length === 0 || nextOffset <= offset) break;
        offset = nextOffset;
      }

      if (tocProgressSourceItemIdRef.current !== sourceItemId) return;
      const sortedUnits = sortReadingArticleListItems(allUnits);
      setReaderTocUnits(sortedUnits);
      setReaderTocProgressBySourceId(
        buildReadingTocProgressBySourceId(sortedUnits),
      );
    })()
      .catch((error) => {
        reportWebActionFailure(error, {
          operation: "reading.toc_progress.load",
          severity: "warning",
        });
      })
      .finally(() => {
        if (
          readerTocProgressRequestsRef.current.get(sourceItemId) === request
        ) {
          readerTocProgressRequestsRef.current.delete(sourceItemId);
        }
      });
    readerTocProgressRequestsRef.current.set(sourceItemId, request);
    return request;
  }, [runtimeSettings, tocProgressSourceItemId]);

  const handleReaderTocOpen = useCallback(() => {
    setReaderTocRequested(true);
    void refreshReaderTocProgress();
  }, [refreshReaderTocProgress]);

  useEffect(() => {
    return subscribeContentProgressChanged((event) => {
      if (!readerTocRequested) return;
      if (event.sourceType !== "epub") return;
      const sourceId = event.sourceId?.trim();
      if (!sourceId || !selectedArticle?.id) return;
      const tocItems = Array.isArray(selectedArticle.metadata?.toc)
        ? selectedArticle.metadata.toc
        : [];
      const sourceBelongsToReader =
        sourceId === selectedArticle.id ||
        flattenEpubToc(tocItems).some(
          ({ item }) => item.source_id === sourceId,
        );
      if (!sourceBelongsToReader) return;
      void refreshReaderTocProgress();
    });
  }, [readerTocRequested, refreshReaderTocProgress, selectedArticle]);

  const tocProgressBySourceId = useMemo<Record<string, ReadingTocProgress>>(
    () => ({
      ...buildReadingTocProgressBySourceId(articles),
      ...readerTocProgressBySourceId,
    }),
    [articles, readerTocProgressBySourceId],
  );

  const handleTocFragmentHandled = useCallback(() => {
    setPendingTocFragmentTarget((prev) => {
      if (!prev || prev.sourceId !== selectedArticle?.id) {
        return prev;
      }
      return null;
    });
  }, [selectedArticle?.id]);

  const handleLoadMoreArticles = useCallback(() => {
    if (
      !selectedBookFilename ||
      isLoadingMoreArticles ||
      !articleListPage.hasMore
    ) {
      return;
    }
    void fetchArticleList(selectedBookFilename, {
      append: true,
      offset: articleListPage.nextOffset,
    });
  }, [
    articleListPage.hasMore,
    articleListPage.nextOffset,
    fetchArticleList,
    isLoadingMoreArticles,
    selectedBookFilename,
  ]);

  const selectHelpSentence = useCallback(
    (text: string, index: number, reveal = false) => {
      const selectedArticle = selectedArticleRef.current;
      if (!selectedArticle || !Number.isSafeInteger(index) || index < 0) return;
      const sentences = collectArticleSentences(selectedArticle);
      if (sentences[index] !== text) return;
      lookupSelectionGeneration.current += 1;
      setSelectedHelpSentence({
        key: `${selectedArticle.id}:${learningContentRevision(selectedArticle)}:${index}`,
        text,
        sourceId: selectedArticle.id,
        sourceType: selectedArticle.source_type,
        revision: learningContentRevision(selectedArticle),
        sentenceIndex: index,
        previousSentence: sentences[index - 1],
        nextSentence: sentences[index + 1],
      });
      if (reveal) setHelpOpen(true);
    },
    [collectArticleSentences],
  );
  useEffect(() => {
    if (!hasChapter) return;
    lookupSelectionGeneration.current += 1;
    setHelpOpen(false);
    setSelectedHelpSentence(null);
    closeInspector();
  }, [hasChapter, reviewTaskKey, closeInspector]);
  const chapterSentenceMode = Boolean(chapter?.sentence);
  const chapterEntryId = currentChapterEntry?.id;
  const chapterEntryKind = currentChapterEntry?.kind;
  const selectedChapterSentenceIndex = chapterSentenceMode
    ? chapterLocator?.sentence_index
    : currentChapterEntry?.sentence_index;
  const selectedChapterSentenceText = chapterSentenceMode
    ? chapterLocator?.target_sentence
    : currentChapterEntry?.context;
  const explicitChapterSelection = Boolean(
    chapter?.session.data.explicitSelection,
  );
  useEffect(() => {
    const article = selectedArticleRef.current;
    const index = selectedChapterSentenceIndex;
    if (!article || !chapterEntryId || index == null) return;
    if (chapterSentenceMode && !sentenceLocatorReady) return;
    const sentences = collectArticleSentences(article);
    if (sentences[index] !== selectedChapterSentenceText) return;
    if (chapterEntryKind === "sentence")
      selectHelpSentence(sentences[index], index);
    else {
      setSelectedHelpSentence(null);
      setHelpOpen(false);
    }
    if (chapterSentenceMode || explicitChapterSelection) jumpToSentence(index);
  }, [
    selectedArticleId,
    selectedArticleSentenceCount,
    reviewContentRevision,
    chapterEntryId,
    chapterEntryKind,
    chapterSentenceMode,
    selectedChapterSentenceIndex,
    selectedChapterSentenceText,
    sentenceLocatorReady,
    explicitChapterSelection,
    selectHelpSentence,
    jumpToSentence,
    collectArticleSentences,
  ]);
  const closeSentenceHelp = useCallback(() => setHelpOpen(false), []);
  const beforeSentenceReveal = useCallback(async () => {
    if (
      !chapter?.sentence ||
      !currentChapterEntry?.task.eligible ||
      selectedHelpSentence?.text !==
        chapter.sentence.currentItem?.sentence_text ||
      selectedHelpSentence?.sentenceIndex !== chapterLocator?.sentence_index
    )
      return true;
    if (!sentenceLocatorReady) return false;
    return chapter.sentence.ensureForgotBeforeAnswerHelp();
  }, [
    chapter?.sentence,
    currentChapterEntry?.task.eligible,
    selectedHelpSentence,
    chapterLocator,
    sentenceLocatorReady,
  ]);

  // --- Views ---
  if (cachedReadingPreview) {
    return (
      <ReadingEntryState
        error={articleLoadFailure?.message}
        onRetry={() => {
          return loadArticle(
            articleLoadFailure?.targetId ??
              cachedReadingPreview.requested_source_id,
          );
        }}
        onBack={() => {
          void handleBackToLibrary();
        }}
      />
    );
  }
  const loadFailure = articleLoadFailure || articleListFailure;
  if (!selectedArticle && loadFailure) {
    const retryLoad = () => {
      if (articleLoadFailure) {
        void loadArticle(articleLoadFailure.targetId);
        return;
      }
      void fetchArticleList(loadFailure.targetId);
    };
    return (
      <ReadingLoadState
        message={loadFailure.message}
        onRetry={retryLoad}
        onBack={() => navigate(-1)}
      />
    );
  }

  if (!selectedArticle && isDirectArticleBootstrapPending) {
    return <ReadingOpeningState />;
  }

  if (!selectedArticle) {
    return (
      <ArticleListView
        articles={articles}
        toc={articleListToc}
        totalArticleCount={articleListPage.total}
        isLoading={isLoading}
        onArticleClick={(sourceId) => {
          // Preserve the library selection while making the chosen chapter
          // addressable on reload/share. Bootstrap only owns the first entry;
          // this explicit click remains the sole load owner for this navigation.
          openChapter(sourceId);
          return loadArticle(sourceId);
        }}
        onArticleMarkRead={handleMarkArticleRead}
        markingReadSourceIds={markingReadSourceIds}
        books={books}
        selectedBookFilename={selectedBookFilename}
        onBookSelect={setSelectedBookFilename}
        onBack={exitReading}
        hasMore={articleListPage.hasMore}
        isLoadingMore={isLoadingMoreArticles}
        onLoadMore={handleLoadMoreArticles}
      />
    );
  }

  return (
    <>
      {chapter && selectedArticle ? (
        <ReviewChapterAgenda
          title={selectedArticle.title}
          articleBusy={
            isReviewSubmitting ||
            pendingReviewSignalWrites > 0 ||
            isReviewSessionLoading
          }
          articleReady={reviewSessionId !== null}
          articleTargets={reviewSessionId !== null ? reviewTargets : undefined}
          sentenceReady={sentenceLocatorReady}
          savedLookupCount={Math.max(
            0,
            reviewSignalsList.length - pendingReviewSignalWrites,
          )}
          previous={reviewHighlightNavigationTargets.previous}
          next={reviewHighlightNavigationTargets.next}
          onJump={jumpToReviewHighlight}
          onComplete={() => void handleCompleteContentReview()}
          onHelp={() => {
            const index = chapterLocator?.sentence_index;
            if (sentenceLocatorReady && index != null && selectedArticle)
              selectHelpSentence(
                collectArticleSentences(selectedArticle)[index],
                index,
                true,
              );
          }}
        />
      ) : null}
      {isContentReviewMode && !chapter && selectedArticle && (
        <ReadingContentReviewSidebar
          isMobileOpen={lookupSidebarMobileOpen}
          isReviewSessionLoading={isReviewSessionLoading}
          isReviewSubmitting={
            isReviewSubmitting || pendingReviewSignalWrites > 0
          }
          reviewSessionId={reviewSessionId}
          savedLookupCount={reviewSignalsList.length}
          title={selectedArticle.title}
          targets={reviewAgendaItems}
          previousTarget={reviewHighlightNavigationTargets.previous}
          nextTarget={reviewHighlightNavigationTargets.next}
          onComplete={() => void handleCompleteContentReview()}
          onJumpToSentence={jumpToReviewHighlight}
          onMobileOpenChange={setLookupSidebarMobileOpen}
        />
      )}

      <div
        className={isContentReviewMode ? "review-study-highlights" : undefined}
        style={
          isWaitingForInitialPosition ? { visibility: "hidden" } : undefined
        }
        aria-hidden={isWaitingForInitialPosition || undefined}
      >
        <ReadingWordWiseContext.Provider
          value={isContentReviewMode ? null : wordWise}
        >
          <ReaderView
            terminalBookSection={terminalBookSection}
            finaleBook={finaleBook}
            onFinaleActiveChange={setFinaleActive}
            article={readerArticle || selectedArticle}
            visibleCount={visibleCount}
            setVisibleCount={setVisibleCount}
            showWordlistHighlights={showWordlistHighlights}
            setShowWordlistHighlights={setShowWordlistHighlights}
            wordbookSize={highlightState.wordbookWordSet.size}
            selectedWord={selectedWord}
            onWordClick={handleWordClick}
            onVisibleSentenceRangeChange={setActivityVisibleRange}
            markerModeEnabled={effectiveMarkerModeEnabled}
            wordWiseEnabled={settings.readingWordWiseEnabled === true}
            onToggleWordWise={() =>
              updateSetting(
                "readingWordWiseEnabled",
                !settings.readingWordWiseEnabled,
              )
            }
            onMarkKnown={
              isContentReviewMode
                ? undefined
                : (word) => void handleMarkAsKnown(word, true)
            }
            onQuickHighlight={(word, sentence, keyWord) =>
              handleWordClick(word, sentence, keyWord, undefined, true)
            }
            setMarkerModeEnabled={
              isContentReviewMode ? () => {} : setMarkerModeEnabled
            }
            selectedHelpSentenceIndex={
              chapter
                ? (selectedHelpSentence?.sentenceIndex ?? null)
                : undefined
            }
            onSentenceSelect={chapter ? selectHelpSentence : undefined}
            onSentenceClick={(sentence, info) => {
              if (chapter) {
                const index = Number(info?.sentence_index);
                selectHelpSentence(sentence, index, true);
                return;
              }
              setSelectedSentence(sentence);
              setSelectedSentenceInfo(
                (info || null) as UnclearSentenceInfo | null,
              );
            }}
            onBackToLibrary={handleBackToLibrary}
            onBookComplete={handleBookComplete}
            onNavigateToSource={handleReaderNavigateToSource}
            onImageClick={handleImageClick}
            trackerRef={
              isContentReviewMode
                ? undefined
                : (trackerRef as unknown as RefObject<
                    import("../content/types").ReadingTrackerRef | null
                  >)
            }
            customWordbookBanner={customWordbookBanner}
            onDismissCustomWordbookBanner={handleDismissCustomWordbookBanner}
            getCollocations={getFilteredCollocations}
            loadCollocations={loadCollocations}
            prefetchCollocations={prefetchCollocations}
            readerHandleRef={readerHandleRef}
            initialTocFragment={initialTocFragment}
            initialTocDepth={initialTocDepth}
            onTocFragmentHandled={handleTocFragmentHandled}
            reviewWorkspaceHeader={null}
            suppressReadingControls={isContentReviewMode}
            reviewTitle={
              chapterSentenceMode
                ? t("learning:sentenceReview.title")
                : undefined
            }
            tocProgressBySourceId={tocProgressBySourceId}
            onTocOpen={handleReaderTocOpen}
            onInitialPositionReady={handleReaderInitialPositionReady}
            resumeSentenceIndexOverride={
              isContentReviewMode ? reviewResumeSentenceIndex : undefined
            }
            emphasizedStudyWordSet={reviewTargetStudySets.wordSet}
            emphasizedStudyPhraseSet={reviewTargetStudySets.phraseSet}
            interactiveLookupScope={isContentReviewMode ? "highlighted" : "all"}
          />
        </ReadingWordWiseContext.Provider>
      </div>

      {!isContentReviewMode ? (
        <div hidden={finaleActive} inert={finaleActive}>
          <ReadingLookupPanel
            isDesktopOpen={lookupSidebarOpen}
            isMobileOpen={lookupSidebarMobileOpen}
            lookupItems={lookupItems}
            orderedLookupItems={orderedLookupItems}
            lookupCountHint={selectedArticle.reader_bootstrap?.lookup.count}
            lookupCountCapped={selectedArticle.reader_bootstrap?.lookup.capped}
            isLoading={lookupLogsLoading}
            hasMore={lookupLogsHasMore}
            loadFailed={lookupLogsLoadFailed}
            onLoadMore={() => {
              void loadLookupLogsForOpenPanel({ append: true });
            }}
            onRetry={() => {
              void loadLookupLogsForOpenPanel({ force: true });
            }}
            onCloseDesktop={() => setLookupSidebarOpen(false)}
            onCloseMobile={() => setLookupSidebarMobileOpen(false)}
            onJumpToSentence={jumpToSentence}
            onOpenDesktop={() => setLookupSidebarOpen(true)}
            onOpenMobile={() => setLookupSidebarMobileOpen(true)}
            onRemoveLookupItem={removeLookupItem}
          />
        </div>
      ) : null}

      <WordInspector
        selectedWord={selectedWord}
        inspectorData={inspectorData}
        isInspecting={isInspecting}
        onRetryDictionary={retryDictionary}
        onClose={closeInspector}
        autoPronounce={settings.autoPronounce && automaticLookupAudioAllowed}
        onPronunciationStarted={recordPronunciationStarted}
        onLookupInteraction={recordLookupInteraction}
        onMarkAsKnown={handleMarkAsKnown}
        onAddToReview={addToReview}
        onLookupTerm={(term, origin) =>
          handleWordClick(term, currentSentenceContext || "", term, origin)
        }
        onUserActivity={() => {
          if (isContentReviewMode) {
            recordReviewInteraction();
          } else {
            trackerRef.current?.onInteraction();
          }
        }}
        currentSentenceContext={currentSentenceContext}
        contextExplanation={contextExplanation}
        isExplaining={isExplaining}
        onExplainStyle={changeExplainStyle}
        currentStyle={explainStyle}
        generatedImage={generatedImage}
        isGeneratingImage={isGeneratingImage}
        canGenerateImage={!!imagePrompt}
        onGenerateImage={generateImage}
        isWordKnown={Boolean(
          selectedWord &&
          readerKnownWords.has(normalizeLookupText(selectedWord)),
        )}
        lookupSourceMeta={{
          sourceType: selectedArticle?.source_type || "epub",
          sourceId: selectedArticle?.id || null,
          sourceTitle: lookupSourceTitle,
          chapterTitle: selectedArticle?.title || null,
        }}
        reserveReviewSidebarSpace={isContentReviewMode}
        showVocabularyActions={!isContentReviewMode}
        contextualLookupSessionKey={contextualLookupSession?.key}
        conversation={contextualLookupSession ? conversation : undefined}
      />

      {chapter && helpOpen && selectedHelpSentence ? (
        <ReviewSentenceHelpPanel
          key={selectedHelpSentence.key}
          target={selectedHelpSentence}
          beforeReveal={beforeSentenceReveal}
          onClose={closeSentenceHelp}
        />
      ) : null}

      {lightboxImage && (
        <Lightbox
          src={lightboxImage.src}
          alt={lightboxImage.alt}
          caption={lightboxImage.caption}
          onClose={() => setLightboxImage(null)}
        />
      )}

      <SentenceInspector
        sentence={selectedSentence}
        unclearInfo={selectedSentenceInfo}
        isOpen={!!selectedSentence}
        onClose={() => {
          setSelectedSentence(null);
          setSelectedSentenceInfo(null);
        }}
        onAssistanceRequested={handleSentenceAssistanceRequested}
      />

      <ReadingConfirmDialog
        action={confirmAction}
        onClose={() => setConfirmAction(null)}
      />

      {isWaitingForInitialPosition ? <ReadingOpeningState overlay /> : null}
    </>
  );
};

export default ReadingMode;
