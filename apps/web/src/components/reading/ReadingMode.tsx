import { lexicalFields, materialLanguage } from "@lumoralingo/language-core";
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
import { useReaderNanoWarmup } from "@lumoralingo/shared/speech/nano/use-preparation";
import {
  warmWebNanoSpeech,
  webNanoPreparation,
} from "../../services/NanoSpeechService";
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
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import { createWebChapterDelivery } from "../../lib/webChapterDelivery";
import {
  CacheReadError,
  createReadingNavigationIntent,
  epubStudyCatalogResource,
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
import { ReadingConfirmDialog } from "./ReadingConfirmDialog";
import { ReadingLookupPanel } from "./ReadingLookupPanel";
import type {
  ReadingReviewPosition,
  ReadingVirtualizedRendererHandle,
} from "./ReadingVirtualizedRenderer";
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
  useLocalSnapshotQuery,
  getEpubClientReaderMode,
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
import {
  apiPost,
  apiPut,
  deleteVocabularyLookup,
  getVocabularyLookupLogs,
  setLexicalMastery,
  type VocabularyLookupLogItem,
} from "../../api/client";
import {
  getReadingCatalog,
  getReadingUnitsWithStatus,
  markReadingUnitCompleted,
} from "../../utils/readingContentAdapter";
import { vocabularyApi, runWithRequestDeadline } from "@lumoralingo/api";
import { learningContentRevision } from "@lumoralingo/shared/local-data";
import type { Target } from "@lumoralingo/shared/assistant";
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
import {
  buildEnrichedEpubToc,
  buildReadingTocProgressBySourceId,
  flattenEpubToc,
  getAdjacentNavigableEpubTocItems,
  getArticleReaderErrorCode,
  getArticleReaderErrorDescriptor,
  subscribeContentProgressChanged,
  useCollocationLoader,
  useReadingWordWise,
  getActionFailureFeedback,
  getReadingReviewTargetStudySets,
  ReadingTextContext,
  ReadingWordWiseContext,
  loadReadingContent,
  reopenContinueBook,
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
  type CollocationBootstrapSnapshot,
  parseResumeAnchor,
} from "@lumoralingo/shared";
import type { EpubTocItem } from "@lumoralingo/shared";
import { selectLatestReadingLookupHistory } from "@lumoralingo/shared/current-activity";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { useAiFeaturePermission } from "../../hooks/useAiPermissions";
import { useReviewActivityTracker } from "../../hooks/useReviewActivityTracker";
import { useHighlightState } from "../../hooks/useHighlightState";
import { createCollocationFilterCache } from "./collocationFilterCache";
import { readingCollocationSeeds } from "./readingCollocationSeeds";
import { extractCustomWordbookHighlights } from "../../utils/customWordbook";
import { refreshReadingLibraryAfterExit } from "./libraryRefresh";
import { buildReadingActivityContribution } from "../../currentActivity/buildReadingActivityContribution";
import { useActivitySource } from "../../utils/currentActivity";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";

import { useToast } from "../ui";
import { useScopedToast } from "../ui/Toast";
import {
  parseReviewChapterLocation,
  assertReadingLookupPage,
  canonicalizeLexicalText,
  normalizeContextualLookupSentence,
  resolveReadingReviewTarget,
  type SentenceHelpTarget,
} from "@lumoralingo/shared";
import {
  ReviewChapterWorkspace,
  ReviewChapterAgenda,
  useReviewChapterWorkspace,
} from "../../views/reviewWorkspace/ReviewChapterWorkspace";
import { SentenceHelpPanel } from "./SentenceHelpPanel";

// Minimal API shape consumed by ReadingTracker/content progress adapters.
const api = {
  post: apiPost,
  put: apiPut,
};

const normalizeLookupText = (value: string) => canonicalizeLexicalText(value);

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

interface ArticleListItem {
  source_id: string;
  directoryRevision?: string | null;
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
  document_revision?: string | null;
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
    content_profile?: string;
    progress_unit?: string;
    filename?: string;
    source_item_id?: string;
    resume_anchor?: unknown;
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
  collocation_bootstrap?: CollocationBootstrapSnapshot;
  collocationBootstrapPending?: boolean;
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
  const desktop = useOptionalDesktopRuntime();
  const connected =
    desktop?.isDesktop &&
    (desktop.desktopRuntimeMode === "cloud" ||
      desktop.desktopRuntimeMode === "self-hosted");
  const Reader = connected ? ConnectedReadingMode : ScopedReadingMode;
  const reader = (
    <Reader
      key={`${admission.scope ?? "unbound"}:${admission.epoch}:${location.state?.readingSessionKey ?? ""}`}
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

type ConnectedReadingCatalog = {
  books?: BookItem[];
  loading: boolean;
  error: unknown;
  request: () => void;
};

function ConnectedReadingMode() {
  const [requested, setRequested] = useState(false);
  const request = useCallback(() => setRequested(true), []);
  const catalog = useLocalSnapshotQuery({
    cache: getWebClientCache(),
    queryClient: getWebClientReadQueryClient(),
    feature: "library",
    resource: epubStudyCatalogResource(authFetch),
    enabled: requested,
  });
  return (
    <ScopedReadingMode
      connectedCatalog={{
        books: catalog.data?.items,
        loading: catalog.isLoading,
        error: requested && !catalog.data ? catalog.error : null,
        request,
      }}
    />
  );
}

const ScopedReadingMode = ({
  connectedCatalog,
}: {
  connectedCatalog?: ConnectedReadingCatalog;
}) => {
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
  const desktopReader = desktopRuntime?.isDesktop === true;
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
  const isContentReviewMode = Boolean(chapter);
  const assistantPassage = location.state?.assistantPassage as
    Extract<Target, { kind: "passage" }> | undefined;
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
    useState<SentenceHelpTarget | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const currentChapterEntry = chapter?.session.data.current;
  const reviewTaskKey = currentChapterEntry
    ? `${currentChapterEntry.task.key}@${currentChapterEntry.task.cycle ?? 0}`
    : undefined;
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
  const [directBooks, setBooks] = useState<BookItem[]>([]);
  const books = connectedCatalog?.books ?? directBooks;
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
    state: { settings, preferencesHydrated },
    actions: { updateSetting },
  } = useGlobalState();
  const activeAccount = getActiveAccountProfile();
  const { addToast } = useToast();
  const { learningLanguage, contentLanguage } = materialLanguage(
    selectedArticle?.metadata,
    settings.learningLanguage,
  );
  const wordWiseScopeKey = JSON.stringify([
    learningLanguage,
    activeAccount?.backendBaseUrl,
    activeAccount?.id,
    selectedArticle?.id,
  ]);
  const noticeScopeKey = JSON.stringify([
    wordWiseScopeKey,
    bootstrapTarget.sourceId,
    selectedArticle?.core_revision,
    reviewTaskKey,
  ]);
  const {
    showScopedToast: showWordWiseNotice,
    dismissScopedToast: clearWordWiseNotice,
  } = useScopedToast(noticeScopeKey);
  const {
    showScopedToast: showReadingWriteNotice,
    dismissScopedToast: clearReadingWriteNotice,
  } = useScopedToast(noticeScopeKey);
  const readingText = useMemo(
    () => ({
      learningLanguage,
      revision: selectedArticle?.core_revision ?? undefined,
    }),
    [learningLanguage, selectedArticle?.core_revision],
  );
  const wordWiseOwner = useMemo(() => Symbol(noticeScopeKey), [noticeScopeKey]);
  const [wordWiseRetry, setWordWiseRetry] = useState<{
    owner: symbol;
    run: () => void;
  } | null>(null);
  const retryWordWise =
    wordWiseRetry && wordWiseRetry.owner === wordWiseOwner
      ? () => {
          setWordWiseRetry(null);
          clearWordWiseNotice();
          wordWiseRetry.run();
        }
      : undefined;
  const [readerForeground, setReaderForeground] = useState(
    () => !document.hidden,
  );
  useEffect(() => {
    const update = () => setReaderForeground(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  const {
    data: { controller: wordWise },
  } = useReadingWordWise({
    scopeKey: wordWiseScopeKey,
    autoEnabled: settings.readingWordWiseEnabled === true,
    includeUnhighlightedCollocations:
      settings.readingWordWiseIncludeUnhighlightedCollocations === true,
    active:
      !!learningLanguage &&
      readerForeground &&
      !isContentReviewMode &&
      !!selectedArticle,
    learningLanguage,
    contentLanguage,
    onUsageDenied: (error, automatic) => {
      const reason = formatMessage(
        getActionFailureFeedback(error).messageDescriptor,
      );
      showWordWiseNotice(
        automatic ? t("reading:wordWise.automaticPaused", { reason }) : reason,
        "warning",
        4500,
      );
    },
    onFailure: (retry) => {
      const stillAdmitted = authService.captureLocalAdmissionGuard();
      setWordWiseRetry({
        owner: wordWiseOwner,
        run: () => {
          if (stillAdmitted()) retry();
        },
      });
      showWordWiseNotice(t("reading:wordWise.failed"), "warning", 5000);
    },
  });
  const highlightState = useHighlightState(learningLanguage);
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
  const studyHighlightsBaselineRef = useRef<{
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
    explanationResponseId,
    isExplaining,
    explainStyle,
    currentSentenceContext,
    contextualLookupSession,
    getReadingMasteryTarget,
    conversation,
    openLookup: hookOpenLookup,
    closeInspector,
    changeExplainStyle,
    recordLookupInteraction,
    prefetchContextExplanation,
  } = useWordExplainer({
    contentLanguage,
    logLookups: !!learningLanguage && !isContentReviewMode,
    contentRevision: selectedArticle
      ? learningContentRevision(selectedArticle)
      : undefined,
    onLookupLogged: (payload) => {
      if (isContentReviewMode) {
        return;
      }

      const normalizedText = normalizeLookupText(
        payload.selectedText || payload.lookupWord,
      );
      if (normalizedText.length < 2) return;

      const sourceId = (payload.sourceId || selectedArticle?.id || "").trim();
      if (!sourceId) return;

      const sentence = payload.contextSentence || "";
      const sentenceIndex = findUniqueSentenceIndex(selectedArticle, sentence);
      if (sentenceIndex === null) return;
      const key = payload.id
        ? `id:${payload.id}`
        : `${sourceId}:${sentenceIndex}:${normalizedText}`;

      setLookupItems((prev) =>
        upsertLookupItem(prev, {
          key,
          id: payload.id,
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
    },
  });

  // Progressive loading
  const [visibleCount, setVisibleCount] = useState<number>(BATCH_SIZE);
  const [activityVisibleRange, setActivityVisibleRange] = useState<{
    start: number;
    end: number;
  } | null>(null);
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
  const isUnmountedRef = useRef(false);

  const initializedRef = useRef(false);
  const reviewTargetStudySets = useMemo(
    () => ({
      wordSet: new Set(
        currentChapterEntry?.kind === "word"
          ? [currentChapterEntry.text.toLowerCase()]
          : [],
      ),
      phraseSet: new Set(
        currentChapterEntry?.kind === "phrase"
          ? [currentChapterEntry.text.toLowerCase()]
          : [],
      ),
    }),
    [currentChapterEntry?.kind, currentChapterEntry?.text],
  );
  const selectedArticleSentenceCount = useMemo(
    () => getReadingArticleSentenceCount(selectedArticle),
    [selectedArticle],
  );
  const reviewArticleSentences = useMemo(
    () => collectArticleSentences(selectedArticle),
    [selectedArticle, collectArticleSentences],
  );
  const reviewContentRevision = selectedArticle
    ? learningContentRevision(selectedArticle)
    : "";
  const preparedReviewTarget = chapter?.targetReview.data.target;
  const targetLocatorReady = Boolean(
    currentChapterEntry &&
    selectedArticle &&
    currentChapterEntry.task.unit_id === selectedArticle.id &&
    currentChapterEntry.sentence_index != null &&
    reviewArticleSentences[currentChapterEntry.sentence_index] ===
      currentChapterEntry.context &&
    (!currentChapterEntry.revision ||
      currentChapterEntry.revision ===
        learningContentRevision(selectedArticle)) &&
    (!currentChapterEntry.task.eligible ||
      (chapter?.targetReview.data.ready &&
        preparedReviewTarget?.id === String(currentChapterEntry.task.item_id) &&
        preparedReviewTarget.source_id === selectedArticle.id &&
        preparedReviewTarget.kind === currentChapterEntry.kind &&
        (preparedReviewTarget.kind === "sentence" ||
          canonicalizeLexicalText(preparedReviewTarget.text) ===
            canonicalizeLexicalText(currentChapterEntry.text)) &&
        preparedReviewTarget.sentence_index ===
          currentChapterEntry.sentence_index &&
        preparedReviewTarget.sentence_text === currentChapterEntry.context &&
        chapter.targetReview.data.contentRevision ===
          learningContentRevision(selectedArticle))),
  );
  const [positionedReviewTarget, setPositionedReviewTarget] =
    useState<ReadingReviewPosition | null>(null);
  const reviewPositionRef = useRef<ReadingReviewPosition | null>(null);
  const reviewPosition = useMemo(() => {
    if (
      !targetLocatorReady ||
      currentChapterEntry?.sentence_index == null ||
      currentChapterEntry.kind === "clip"
    )
      return null;
    const position: ReadingReviewPosition = {
      sentenceIndex: currentChapterEntry.sentence_index,
      target: resolveReadingReviewTarget(
        currentChapterEntry.context,
        currentChapterEntry.kind,
        currentChapterEntry.text,
      ),
      isVisible: () => false,
      onVisibilityChange: (visible) => {
        if (reviewPositionRef.current !== position) return;
        setPositionedReviewTarget(visible ? position : null);
      },
    };
    return position;
  }, [
    targetLocatorReady,
    reviewTaskKey,
    currentChapterEntry?.id,
    currentChapterEntry?.sentence_index,
    currentChapterEntry?.context,
    currentChapterEntry?.kind,
    currentChapterEntry?.text,
    selectedArticle?.id,
    reviewContentRevision,
    chapter?.targetReview.data.attemptId,
    chapter?.targetReview.data.helpExposureKey,
  ]);
  // State identity rejects stale readiness during render. Publish callback
  // ownership before paint, preserving the fence across A -> B -> A visits.
  useLayoutEffect(() => {
    reviewPositionRef.current = reviewPosition;
  }, [reviewPosition]);
  const targetPositionReady = Boolean(
    // eslint-disable-next-line react-hooks/refs -- Compares memo/state identities, not ref.current or mutable geometry.
    reviewPosition && positionedReviewTarget === reviewPosition,
  );
  const isTargetPositionReady = useCallback(
    () =>
      Boolean(
        reviewPosition &&
        reviewPositionRef.current === reviewPosition &&
        reviewPosition.isVisible(),
      ),
    [reviewPosition],
  );
  const reviewAttemptId = chapter?.targetReview.data.attemptId;
  const reviewActivityItem = useMemo<ReviewActivityItem | null>(
    () =>
      preparedReviewTarget && reviewAttemptId
        ? {
            reviewKind:
              preparedReviewTarget.kind === "sentence" ? "sentence" : "article",
            reviewItemId: preparedReviewTarget.id,
            reviewMode: "due",
            sourceType: preparedReviewTarget.source_type,
            sourceId: preparedReviewTarget.source_id,
            reviewSessionId: reviewAttemptId,
          }
        : null,
    [preparedReviewTarget, reviewAttemptId],
  );
  const reviewActivityEnabled = Boolean(
    currentChapterEntry?.task.eligible &&
    targetLocatorReady &&
    !cachedReadingPreview &&
    !articleLoadFailure &&
    !chapter?.targetReview.data.accepted &&
    !chapter?.session.data.currentCompleted &&
    !chapter?.session.data.advancing,
  );
  const {
    recordInteraction: recordReviewInteraction,
    stop: stopReviewActivity,
  } = useReviewActivityTracker({
    item: reviewActivityItem,
    enabled: reviewActivityEnabled,
  });
  const reviewActivitySequenceRef = useRef(0);
  useEffect(() => {
    reviewActivitySequenceRef.current = 0;
  }, [reviewAttemptId]);
  const selectedArticleId = selectedArticle?.id.trim() || null;
  const readingActivityContribution = useMemo(
    () =>
      buildReadingActivityContribution({
        learningLanguage,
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
      learningLanguage,
    ],
  );
  const readingActivitySignature = useMemo(
    () =>
      [
        selectedArticle?.id || "",
        selectedArticle?.core_revision || "",
        learningLanguage,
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
      selectedArticle?.core_revision,
      learningLanguage,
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
  const [selectedSentence, setSelectedSentence] = useState<{
    text: string;
    learningLanguage: NonNullable<typeof learningLanguage>;
    contentLanguage: string;
  } | null>(null);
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

  const phrasePermission = useAiFeaturePermission("phrase");
  const collocationBlocks = selectedArticle?.blocks;
  const collocationBootstrap = selectedArticle?.collocation_bootstrap;
  const initialCollocations = useMemo(
    () =>
      readingCollocationSeeds(collocationBlocks ?? [], collocationBootstrap),
    [collocationBlocks, collocationBootstrap],
  );
  const { getCollocations, loadCollocations, prefetchCollocations } =
    useCollocationLoader({
      learningLanguage,
      prefetchAhead: 5,
      generationPermission: phrasePermission,
      // Core/position can paint immediately. Only hint demand waits for the
      // optional cache read, so it doesn't request sentences about to be seeded.
      enabled: !selectedArticle?.collocationBootstrapPending,
      initialEntries: initialCollocations,
      cacheScopeKey: JSON.stringify([
        selectedArticle?.id,
        selectedArticle?.core_revision,
        isContentReviewMode,
        initialCollocations.length > 0,
      ]),
    });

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

  const reportCatalogFailure = useCallback(
    (error: unknown, optional: boolean) => {
      // Known directories and open articles own their required-content errors.
      if (optional || selectedArticleRef.current) {
        reportWebActionFailure(error, {
          operation: "reading.catalog.load",
          severity: "warning",
        });
        return;
      }
      const feedback = resolveWebActionFailure(
        error,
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
    },
    [addToast, formatMessage],
  );
  const requestConnectedCatalog = connectedCatalog?.request;
  const firstConnectedBook = connectedCatalog?.books?.[0];
  const firstConnectedBookId =
    firstConnectedBook?.id ?? firstConnectedBook?.filename;
  useEffect(() => {
    if (firstConnectedBookId)
      setSelectedBookFilename((current) => current ?? firstConnectedBookId);
  }, [firstConnectedBookId]);
  const connectedCatalogError = connectedCatalog?.error;
  const knownBook = Boolean(bootstrapTarget.preferredBookId);
  useEffect(() => {
    if (connectedCatalogError)
      reportCatalogFailure(connectedCatalogError, knownBook);
  }, [connectedCatalogError, knownBook, reportCatalogFailure]);

  const fetchBooks = useCallback(
    async (preferredBookId?: string) => {
      // A known Library/deep-link target can read its retained directory now.
      // Catalog refresh is independent and must not gate that local owner.
      if (preferredBookId) {
        setSelectedBookFilename((current) => current ?? preferredBookId);
      }
      if (requestConnectedCatalog) {
        requestConnectedCatalog();
        return;
      }
      setIsLoading(true);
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
      } catch (error) {
        reportCatalogFailure(error, Boolean(preferredBookId));
        if (selectedArticleRef.current) return;
      }
      if (!preferredBookId) setIsLoading(false);
    },
    [reportCatalogFailure, requestConnectedCatalog, runtimeSettings],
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
        const articlesData = Array.isArray(data.units)
          ? data.units.map((unit) => ({
              ...unit,
              directoryRevision: data.document_revision,
            }))
          : [];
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
      const isCurrent = authService.captureRuntimeGuard();
      setMarkingReadSourceIds((prev) => new Set(prev).add(sourceId));
      try {
        const progress = await markReadingUnitCompleted({
          sourceId,
          sourceType,
          anchorKind,
          total,
          directoryRevision: article.directoryRevision,
          settings: runtimeSettings,
        });
        if (!isCurrent()) return;
        setArticles((prev) =>
          prev.map((item) =>
            item.source_id === sourceId &&
            item.directoryRevision === article.directoryRevision
              ? {
                  ...item,
                  status: "completed",
                  content_progress: {
                    anchor: progress.anchor,
                    current_index: total,
                    total,
                    updated_at: progress.updated_at,
                  },
                }
              : item,
          ),
        );
        addToast(t("reading:feedback.markedRead"), "success");
      } catch (error) {
        if (!isCurrent()) return;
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

  const lookupScope = useRef({ source: selectedArticle?.id, learningLanguage });
  useLayoutEffect(() => {
    const previous = lookupScope.current;
    const source = selectedArticle?.id;
    if (
      previous.source === source &&
      previous.learningLanguage === learningLanguage
    )
      return;
    lookupScope.current = { source, learningLanguage };
    if (!source || previous.source !== source) return;
    // Reclassification can keep the source and reading anchor unchanged.
    cancelDeferredLookupLogHydration();
    lookupLogsRequestRef.current = null;
    lookupLogsNextOffsetRef.current = 0;
    setLookupItems([]);
    setLookupLogsLoadedSourceId("");
    setLookupLogsLoading(false);
    setLookupLogsHasMore(false);
    setLookupLogsLoadFailed(false);
    setSelectedArticle((article) =>
      article?.id === source
        ? { ...article, knownWords: new Set<string>() }
        : article,
    );
  }, [cancelDeferredLookupLogHydration, selectedArticle?.id, learningLanguage]);

  const fetchLookupLogsPageForSource = useCallback(
    async (
      sourceId: string,
      offset: number,
      language: typeof learningLanguage,
    ) => {
      if (!language) return [];
      const page = await getVocabularyLookupLogs(
        language,
        sourceId,
        LOOKUP_LOG_PAGE_SIZE,
        offset,
        getReadingLookupLogScope(sourceId),
      );
      assertReadingLookupPage(page, language);
      return page;
    },
    [],
  );

  const fetchRemainingLookupLogsForSource = useCallback(
    async (
      sourceId: string,
      initialOffset: number,
      language: typeof learningLanguage,
    ) => {
      let offset = initialOffset;
      const allLogs: VocabularyLookupLogItem[] = [];

      while (true) {
        const page = await fetchLookupLogsPageForSource(
          sourceId,
          offset,
          language,
        );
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
        const lookupLanguage = materialLanguage(
          data.metadata,
          settings.learningLanguage,
        ).learningLanguage;
        const studySets = (values: string[]) =>
          getReadingReviewTargetStudySets(
            values.map((normalized_query) => ({ normalized_query })),
            lookupLanguage,
          );
        const { wordSet: studyWordSet, phraseSet: studyPhraseSet } = studySets(
          data.study_highlights ?? [],
        );
        data.studyWordSet = studyWordSet;
        data.studyPhraseSet = studyPhraseSet;
        if (!loaded.bookmark || !options.background || stoppingPrevious) {
          studyHighlightsBaselineRef.current = {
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

        const includeCollocationBootstrap =
          desktopReader &&
          !options.background &&
          !isContentReviewMode &&
          Boolean(loaded.bookmark) &&
          loaded.core.source_type === "epub";
        if (includeCollocationBootstrap) {
          data.collocationBootstrapPending = true;
        }
        const refreshDecorations = () => {
          if (!loaded.bookmark) return;
          const owner = activeReadingDocumentRef.current;
          const anchor = parseResumeAnchor(data);
          void readReadingState(
            async (path, init) => {
              if (!readCurrent()) throw new CacheReadError("obsolete");
              const response = await authFetch(path, init);
              if (!readCurrent()) throw new CacheReadError("obsolete");
              return response;
            },
            {
              sourceId,
              includeCollocationBootstrap,
              // The reader opens at the bookmark's frozen position, not a
              // second, potentially newer server cursor.
              collocationAnchorIndex:
                anchor?.kind === "sentence" ? anchor.index : 0,
            },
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
              const previousBaseline = studyHighlightsBaselineRef.current;
              const { wordSet: words, phraseSet: phrases } = studySets(
                live.study_highlights,
              );
              studyHighlightsBaselineRef.current = {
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
                  collocationBootstrapPending: false,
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
            })
            .finally(() => {
              if (
                !includeCollocationBootstrap ||
                !owner?.binding.isCurrent() ||
                owner !== activeReadingDocumentRef.current
              )
                return;
              // Optional failures and a superseding state refresh must not
              // leave demand disabled for the already-visible document.
              setSelectedArticle((previous) =>
                previous?.id === owner.id &&
                previous.core_revision === owner.revision &&
                previous.collocationBootstrapPending
                  ? { ...previous, collocationBootstrapPending: false }
                  : previous,
              );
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

          if (!readCurrent()) {
            await tracker.end();
            return;
          }
          trackerRef.current = tracker;
        } else {
          trackerRef.current = null;
        }

        const lookupOwner = {
          source: data.id,
          learningLanguage: lookupLanguage,
        };
        lookupScope.current = lookupOwner;
        setSelectedArticle(data);
        if (
          !options.background &&
          !isContentReviewMode &&
          data.source_type === "epub"
        ) {
          void reopenContinueBook(data.id).catch((error) => {
            reportWebActionFailure(error, {
              operation: "reading.continue.reopen",
              severity: "warning",
            });
          });
        }
        refreshDecorations();
        setCachedReadingPreview(null);
        collocationFilterCacheRef.current.clear();
        setLookupItems([]);
        setLookupLogsLoadedSourceId("");
        setLookupLogsHasMore(false);
        setLookupLogsLoadFailed(false);
        lookupLogsNextOffsetRef.current = 0;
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
            setSelectedArticle((prev) => {
              if (!prev || prev.id !== data.id) return prev;
              const nextWordSet = new Set(prev.studyWordSet || []);
              const nextPhraseSet = new Set(prev.studyPhraseSet || []);
              const nextKnownWords = new Set(prev.knownWords || []);
              mappedItemsAll.forEach((item) => {
                if (item.isMastered) {
                  nextKnownWords.add(item.text);
                  return;
                }
                if (
                  lexicalFields(item.text, lookupLanguage).item_type ===
                  "phrase"
                ) {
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
          void fetchLookupLogsPageForSource(
            lookupLogSourceId,
            0,
            lookupLanguage,
          )
            .then((logs) => {
              if (
                isUnmountedRef.current ||
                lookupOwner !== lookupScope.current ||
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
                  lookupLanguage,
                )
                  .then((remainingLogs) => {
                    if (
                      isUnmountedRef.current ||
                      lookupOwner !== lookupScope.current ||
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
      desktopReader,
      fetchLookupLogsPageForSource,
      fetchRemainingLookupLogsForSource,
      findUniqueSentenceIndex,
      isContentReviewMode,
      readingTrackerApi,
      cache,
      locale,
      scheduleDeferredLookupLogHydration,
      settings.learningLanguage,
      shutdownTracker,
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

      const owner = lookupScope.current;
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
          const logs = await fetchLookupLogsPageForSource(
            sourceId,
            offset,
            learningLanguage,
          );
          if (
            isUnmountedRef.current ||
            owner !== lookupScope.current ||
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
            owner === lookupScope.current &&
            !isUnmountedRef.current &&
            loadEpoch === articleLoadEpochRef.current
          ) {
            setLookupLogsLoadFailed(true);
            setLookupLogsLoadedSourceId(sourceId);
          }
        } finally {
          if (
            owner === lookupScope.current &&
            loadEpoch === articleLoadEpochRef.current
          ) {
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
      learningLanguage,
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
    if (selectedArticle.source_type !== "plain_text") {
      void fetchBooks(bootstrapTarget.preferredBookId || undefined);
    }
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

  const recordPronunciationStarted = useCallback(
    (text: string, trigger: "explicit" | "auto") => {
      if (
        !reviewActivityEnabled ||
        !reviewActivityItem?.reviewSessionId ||
        !selectedArticle
      )
        return;
      recordReviewInteraction();
      reviewActivity.audioPlayed({
        sourceId: "web:reading-review",
        resource: {
          type: "article",
          id: selectedArticle.id,
          title: selectedArticle.title,
        },
        reviewItemId: reviewActivityItem.reviewItemId,
        reviewMode: "reading",
        reviewSessionId: reviewActivityItem.reviewSessionId,
        sequence: ++reviewActivitySequenceRef.current,
        target: "lookup_term",
        trigger,
        sentence: text,
      });
    },
    [
      recordReviewInteraction,
      reviewActivityEnabled,
      reviewActivityItem,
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

  const removeLookupItem = useCallback(
    async (item: ReadingLookupItem) => {
      if (isContentReviewMode || !learningLanguage) return;
      const owner = lookupScope.current;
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
          learningLanguage,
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
        if (lookupScope.current !== owner) return;
        setLookupItems(previousItems);
        setSelectedArticle((prev) => {
          if (!prev) return prev;
          const nextWordSet = new Set(prev.studyWordSet || []);
          const nextPhraseSet = new Set(prev.studyPhraseSet || []);
          if (
            lexicalFields(item.text, learningLanguage).item_type === "phrase"
          ) {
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
      learningLanguage,
      lookupItems,
      selectedArticle,
    ],
  );

  const masteryInFlight = useRef(new Set<string>());
  const masteryOwner = useRef(0);
  useLayoutEffect(() => {
    masteryOwner.current += 1;
    return () => {
      masteryOwner.current += 1;
    };
  }, [selectedArticle?.id, reviewContentRevision, learningLanguage]);
  const updateLookupMastery = useCallback(
    async (
      word: string,
      mastered: boolean,
      source: "lookup" | "quick-mark" | "marker" = "lookup",
    ) => {
      const runtimeCurrent = authService.captureLocalAdmissionGuard();
      const owner = masteryOwner.current;
      const epoch = articleLoadEpochRef.current;
      const isCurrent = () =>
        runtimeCurrent() &&
        epoch === articleLoadEpochRef.current &&
        owner === masteryOwner.current;
      if (!learningLanguage) return false;
      const lowerWord = normalizeLookupText(word);
      const term = canonicalizeLexicalText(word, learningLanguage);
      if (!term || masteryInFlight.current.has(term)) return false;
      masteryInFlight.current.add(term);
      if (source === "quick-mark") {
        clearReadingWriteNotice();
        closeInspector();
      }
      try {
        const readingTarget =
          !mastered &&
          source === "lookup" &&
          !isContentReviewMode &&
          selectedArticle
            ? getReadingMasteryTarget(
                selectedArticle.id,
                reviewContentRevision,
                reviewArticleSentences,
                word,
              )
            : undefined;
        await setLexicalMastery({
          ...lexicalFields(word, learningLanguage),
          text: word,
          mastered,
          ...(readingTarget ? { reading_target: readingTarget } : {}),
        });
        if (!isCurrent()) return false;
        if (mastered) wordWise.dismiss(word);

        if (selectedArticle) {
          setSelectedArticle((prev) => {
            if (!prev) return prev;
            const newHighlightSet = new Set(prev.highlightSet || []);
            const newStudyWordSet = new Set(prev.studyWordSet || []);
            const newStudyPhraseSet = new Set(prev.studyPhraseSet || []);
            const newKnownWords = new Set(prev.knownWords || []);

            if (!mastered) {
              newKnownWords.delete(lowerWord);
              newKnownWords.delete(term);
              // The marker owns its highlight after rechecking the tapped sentence.
              if (source !== "marker") {
                if (
                  lexicalFields(lowerWord, learningLanguage).item_type ===
                  "phrase"
                ) {
                  newStudyPhraseSet.add(lowerWord);
                } else {
                  newStudyWordSet.add(lowerWord);
                }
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

        if (mastered && !isContentReviewMode) {
          setLookupItems((items) =>
            items.filter(
              (item) => normalizeLookupText(item.text) !== lowerWord,
            ),
          );
        }

        if (source !== "marker") {
          recordLookupInteraction(
            mastered
              ? { type: "vocabulary_mastery_changed", mastered: true }
              : { type: "vocabulary_review_enrolled" },
          );
        }
        if (mastered) {
          addToast(t("reading:feedback.markedKnown", { word }), "success");
        }
        return true;
      } catch (e) {
        if (!isCurrent()) return false;
        if (!mastered) throw e;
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
        const message = formatMessage(feedback.messageDescriptor);
        if (source === "quick-mark") {
          showReadingWriteNotice(message, "error", undefined, {
            kind: "retry",
            label: t("common:actions.retry"),
            onClick: () => {
              if (isCurrent())
                void updateLookupMastery(word, true, "quick-mark");
            },
          });
        } else {
          addToast(message, "error");
        }
        return false;
      } finally {
        masteryInFlight.current.delete(term);
      }
    },
    [
      addToast,
      clearReadingWriteNotice,
      closeInspector,
      formatMessage,
      getReadingMasteryTarget,
      isContentReviewMode,
      learningLanguage,
      recordLookupInteraction,
      reviewArticleSentences,
      reviewContentRevision,
      selectedArticle,
      showReadingWriteNotice,
      t,
      wordWise,
    ],
  );

  const lookupSelectionGeneration = useRef(0);
  const handleWordClick = useCallback(
    async (
      word: string,
      sentence: string,
      keyWord?: string,
      lookupOrigin?: LookupOrigin,
      quickHighlight = false,
      sentenceIndexHint?: number,
    ) => {
      if (isUnmountedRef.current) return;
      if (chapter) {
        setSelectedHelpSentence(null);
        setHelpOpen(false);
      }
      if (
        currentChapterEntry?.task.eligible &&
        sentence === currentChapterEntry.context &&
        !targetLocatorReady
      )
        return;
      if (!learningLanguage) return;
      const normalizedLookupText = normalizeLookupText(word);
      const sourceId = (selectedArticle?.id || "").trim();
      const articleSentences = collectArticleSentences(selectedArticle);
      const sentenceIndex =
        typeof sentenceIndexHint === "number" &&
        Number.isSafeInteger(sentenceIndexHint) &&
        sentenceIndexHint >= 0 &&
        articleSentences[sentenceIndexHint] === sentence
          ? sentenceIndexHint
          : findUniqueSentenceIndex(selectedArticle, sentence);
      const isMarker =
        effectiveMarkerModeEnabled || (quickHighlight && !isContentReviewMode);
      const term = isMarker ? canonicalizeLexicalText(word) : "";
      if (
        isMarker &&
        (!term ||
          !sourceId ||
          sentenceIndex === null ||
          masteryInFlight.current.has(term))
      )
        return;

      clearReadingWriteNotice();
      const generation = ++lookupSelectionGeneration.current;
      const expectedTask = reviewTaskRef.current;
      const expectedEpoch = articleLoadEpochRef.current;
      const expectedOwner = masteryOwner.current;
      const runtimeCurrent = authService.captureLocalAdmissionGuard();
      const isCurrentReader = () =>
        !isUnmountedRef.current &&
        runtimeCurrent() &&
        expectedOwner === masteryOwner.current &&
        expectedEpoch === articleLoadEpochRef.current &&
        expectedTask === reviewTaskRef.current;
      const isCurrent = () =>
        isCurrentReader() && generation === lookupSelectionGeneration.current;
      if (
        isMarker &&
        (readerKnownWords.has(normalizedLookupText) ||
          readerKnownWords.has(term))
      ) {
        try {
          if (
            !(await updateLookupMastery(word, false, "marker")) ||
            !isCurrent()
          )
            return;
        } catch (error) {
          if (!isCurrent()) return;
          const feedback = resolveWebActionFailure(
            error,
            {
              titleDescriptor: describeMessage(
                "reading:feedback.wordStatusNotUpdatedTitle",
              ),
              messageDescriptor: describeMessage(
                "reading:feedback.wordStatusNotUpdatedMessage",
              ),
            },
            { operation: "reading.marker.keep_learning" },
          );
          showReadingWriteNotice(
            formatMessage(feedback.messageDescriptor),
            "error",
            undefined,
            {
              kind: "retry",
              label: t("common:actions.retry"),
              onClick: () => {
                if (isCurrent())
                  void handleWordClick(
                    word,
                    sentence,
                    keyWord,
                    lookupOrigin,
                    quickHighlight,
                    sentenceIndexHint,
                  );
              },
            },
          );
          return;
        }
      }

      if (normalizedLookupText && sourceId) {
        const lookupContext: LookupSelectionActivityState = {
          term: normalizedLookupText,
          keyWord,
          sentenceIndex: sentenceIndex ?? undefined,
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
          sentenceIndex: sentenceIndex ?? undefined,
          sentence,
          keyWord,
        });
      }

      if (isMarker && sentenceIndex !== null) {
        const normalizedText = normalizedLookupText;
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
            word,
            ...lexicalFields(word, learningLanguage),
            content_language: contentLanguage,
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
            if (lookupId && isCurrentReader())
              setLookupItems((prev) =>
                attachLookupId(prev, optimisticKey, lookupId),
              );
          })
          .catch((error) => {
            if (!isCurrentReader()) return;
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

      const contextWindow =
        sentenceIndex === null
          ? [{ text: sentence }]
          : articleSentences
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
          sourceId:
            selectedArticle?.id && sentenceIndex !== null
              ? `${selectedArticle.id}:${sentenceIndex}`
              : null,
          sourceTitle: lookupSourceTitle,
          chapterTitle: selectedArticle?.title || null,
        },
        location: sentenceIndex === null ? undefined : { sentenceIndex },
        contextWindow,
        lookupOrigin,
      });
    },
    [
      collectArticleSentences,
      chapter,
      currentChapterEntry,
      targetLocatorReady,
      effectiveMarkerModeEnabled,
      learningLanguage,
      contentLanguage,
      hookOpenLookup,
      isContentReviewMode,
      lookupSourceTitle,
      findUniqueSentenceIndex,
      selectedArticle,
      settings.markerModePrefetchExplanation,
      readerKnownWords,
      updateLookupMastery,
      wordWise,
      addToast,
      clearReadingWriteNotice,
      showReadingWriteNotice,
      formatMessage,
      prefetchContextExplanation,
      t,
    ],
  );

  const handleReaderWordClick = useCallback(
    (
      word: string,
      sentence: string,
      keyWord?: string,
      sentenceIndex?: number,
    ) =>
      handleWordClick(word, sentence, keyWord, undefined, false, sentenceIndex),
    [handleWordClick],
  );
  const handleReaderQuickHighlight = useCallback(
    (
      word: string,
      sentence: string,
      keyWord?: string,
      sentenceIndex?: number,
    ) =>
      handleWordClick(word, sentence, keyWord, undefined, true, sentenceIndex),
    [handleWordClick],
  );
  const handleRelatedTermLookup = useCallback(
    (term: string, origin?: LookupOrigin) => {
      const lookupContext = contextualLookupSession?.context;
      const sourceId = selectedArticleRef.current?.id;
      if (
        isContentReviewMode &&
        (!sourceId || lookupContext?.source?.id !== sourceId)
      )
        return;
      return handleWordClick(
        term,
        currentSentenceContext || "",
        term,
        origin,
        false,
        lookupContext?.source?.id === sourceId
          ? lookupContext?.selection.sentence_index
          : undefined,
      );
    },
    [
      contextualLookupSession,
      currentSentenceContext,
      handleWordClick,
      isContentReviewMode,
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
      await stopReviewActivity("route_exit");
      if (await retireReader()) {
        navigate(chapter?.route.returnTo ?? "/review?tab=reading");
      }
      return;
    }

    if (!(await retireReader())) return;
    if (bootstrapTarget.sourceId?.startsWith("plain_text:")) {
      exitReading();
      return;
    }
    setIsLoading(false);
    setArticleLoadFailure(null);
    setSelectedArticle(null);
    setCachedReadingPreview(null);
    setLookupItems([]);
    setLookupSidebarMobileOpen(false);
    closeInspector();
    await refreshReadingLibraryAfterExit({
      isContentReviewMode,
      selectedBookFilename,
      refreshArticleList: fetchArticleList,
    });
  }, [
    bootstrapTarget.sourceId,
    closeInspector,
    chapter?.route.returnTo,
    exitReading,
    fetchArticleList,
    isContentReviewMode,
    navigate,
    retireReader,
    selectedBookFilename,
    stopReviewActivity,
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
  const assistantSentenceIndex =
    assistantPassage?.kind === "passage" &&
    assistantPassage.source_id === selectedArticle?.id &&
    assistantPassage.revision === selectedArticle?.core_revision &&
    Number.isSafeInteger(assistantPassage.sentence_index) &&
    assistantPassage.sentence_index >= 0 &&
    collectArticleSentences(selectedArticle)[
      assistantPassage.sentence_index
    ] === assistantPassage.quote
      ? assistantPassage.sentence_index
      : undefined;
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
      }
    },
    [selectedArticle?.id],
  );
  const isWaitingForInitialPosition =
    isDirectArticlePositionPending && selectedArticle !== null;
  // Background loading does not hide an already rendered, usable reader.
  const readerUsable =
    selectedArticle !== null &&
    activityReadyArticle === selectedArticle.id &&
    !cachedReadingPreview &&
    !articleLoadFailure &&
    !finaleActive &&
    !isWaitingForInitialPosition;
  useActiveLearning(readerUsable, selectedArticle?.id);
  useReaderNanoWarmup(
    learningLanguage === "en" &&
      readerUsable &&
      readerForeground &&
      preferencesHydrated === true &&
      settings.lookupPronunciationSource === "client" &&
      settings.autoPronounce &&
      automaticLookupAudioAllowed &&
      (!isContentReviewMode || targetPositionReady) &&
      selectedArticleSentenceCount > 0 &&
      getEpubClientReaderMode(selectedArticle) === "prose",
    webNanoPreparation,
    warmWebNanoSpeech,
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
      if (
        !selectedArticle ||
        !learningLanguage ||
        !Number.isSafeInteger(index) ||
        index < 0
      )
        return;
      const sentences = collectArticleSentences(selectedArticle);
      if (sentences[index] !== text) return;
      lookupSelectionGeneration.current += 1;
      setSelectedHelpSentence({
        key: `${selectedArticle.id}:${learningContentRevision(selectedArticle)}:${index}:${reviewTaskRef.current}`,
        text,
        learningLanguage,
        contentLanguage,
        sourceId: selectedArticle.id,
        sourceType: selectedArticle.source_type,
        revision: learningContentRevision(selectedArticle),
        sentenceIndex: index,
        previousSentence: sentences[index - 1],
        nextSentence: sentences[index + 1],
      });
      if (reveal) setHelpOpen(true);
    },
    [collectArticleSentences, learningLanguage, contentLanguage],
  );
  useEffect(() => {
    if (!hasChapter) return;
    lookupSelectionGeneration.current += 1;
    setHelpOpen(false);
    setSelectedHelpSentence(null);
    closeInspector();
  }, [hasChapter, reviewTaskKey, closeInspector]);
  const chapterEntryId = currentChapterEntry?.id;
  const chapterEntryKind = currentChapterEntry?.kind;
  const selectedChapterSentenceIndex = currentChapterEntry?.sentence_index;
  const selectedChapterSentenceText = currentChapterEntry?.context;
  useEffect(() => {
    const article = selectedArticleRef.current;
    const index = selectedChapterSentenceIndex;
    if (!article || !chapterEntryId || index == null) return;
    const sentences = collectArticleSentences(article);
    if (sentences[index] !== selectedChapterSentenceText) return;
    if (chapterEntryKind === "sentence")
      selectHelpSentence(sentences[index], index);
    else {
      setSelectedHelpSentence(null);
      setHelpOpen(false);
    }
    jumpToSentence(index);
  }, [
    selectedArticleId,
    selectedArticleSentenceCount,
    reviewContentRevision,
    chapterEntryId,
    chapterEntryKind,
    reviewTaskKey,
    reviewPosition,
    selectedChapterSentenceIndex,
    selectedChapterSentenceText,
    selectHelpSentence,
    jumpToSentence,
    collectArticleSentences,
  ]);
  const closeSentenceHelp = useCallback(() => setHelpOpen(false), []);
  const validHelpSentence = useMemo(() => {
    if (
      !hasChapter ||
      !selectedArticle ||
      !selectedHelpSentence ||
      typeof selectedHelpSentence.sentenceIndex !== "number" ||
      !Number.isSafeInteger(selectedHelpSentence.sentenceIndex) ||
      selectedHelpSentence.sentenceIndex < 0 ||
      selectedHelpSentence.sourceId !== selectedArticle.id ||
      selectedHelpSentence.revision !== reviewContentRevision ||
      collectArticleSentences(selectedArticle)[
        selectedHelpSentence.sentenceIndex
      ] !== selectedHelpSentence.text ||
      selectedHelpSentence.key !==
        `${selectedArticle.id}:${reviewContentRevision}:${selectedHelpSentence.sentenceIndex}:${reviewTaskKey}`
    )
      return null;
    return selectedHelpSentence;
  }, [
    collectArticleSentences,
    hasChapter,
    reviewContentRevision,
    reviewTaskKey,
    selectedArticle,
    selectedHelpSentence,
  ]);
  const sentenceHelpTarget = useMemo(
    () =>
      validHelpSentence
        ? {
            ...validHelpSentence,
            key: JSON.stringify([
              validHelpSentence.key,
              chapter?.targetReview.data.helpExposureKey,
            ]),
          }
        : null,
    [validHelpSentence, chapter?.targetReview.data.helpExposureKey],
  );
  const sentenceHelpReadyRef = useRef(targetLocatorReady);
  useLayoutEffect(() => {
    sentenceHelpReadyRef.current = targetLocatorReady;
  }, [targetLocatorReady]);
  const currentHelpSentenceRef = useRef(validHelpSentence);
  useLayoutEffect(() => {
    currentHelpSentenceRef.current = validHelpSentence;
    return () => {
      currentHelpSentenceRef.current = null;
    };
  }, [validHelpSentence]);
  const isCurrentSentenceHelp = useCallback(
    () =>
      Boolean(
        validHelpSentence &&
        currentHelpSentenceRef.current === validHelpSentence &&
        reviewTaskRef.current === reviewTaskKey,
      ),
    [reviewTaskKey, validHelpSentence],
  );
  const isActiveTargetHelp = Boolean(
    currentChapterEntry?.task.eligible &&
    !chapter?.targetReview.data.accepted &&
    !chapter?.session.data.currentCompleted &&
    validHelpSentence?.text === currentChapterEntry.context &&
    validHelpSentence?.sentenceIndex === currentChapterEntry.sentence_index,
  );
  const beforeSentenceReveal = useCallback(
    async () =>
      isCurrentSentenceHelp() && (!isActiveTargetHelp || targetLocatorReady),
    [isActiveTargetHelp, isCurrentSentenceHelp, targetLocatorReady],
  );
  const recordReviewHelpExposure = useCallback(
    async (
      kind: "hint" | "full_meaning" | "follow_up" | "still_unclear",
      eventId: string,
    ) => {
      if (!isCurrentSentenceHelp()) return false;
      if (!isActiveTargetHelp) return true;
      if (!sentenceHelpReadyRef.current) return false;
      const recorded = await chapter?.targetReview.actions.recordHelp(
        kind,
        eventId,
      );
      return isCurrentSentenceHelp() && Boolean(recorded);
    },
    [
      chapter?.targetReview.actions.recordHelp,
      isActiveTargetHelp,
      isCurrentSentenceHelp,
    ],
  );
  const dictionaryExposureKey = JSON.stringify([
    chapter?.targetReview.data.helpExposureKey ?? null,
    reviewTaskKey,
    selectedArticle?.id,
    reviewContentRevision,
    contextualLookupSession?.key,
  ]);
  const dictionaryExposureRef = useRef<string | null>(dictionaryExposureKey);
  useLayoutEffect(() => {
    dictionaryExposureRef.current = dictionaryExposureKey;
    return () => {
      if (dictionaryExposureRef.current === dictionaryExposureKey)
        dictionaryExposureRef.current = null;
    };
  }, [dictionaryExposureKey]);
  const recordDictionaryExposure = useCallback(
    async (
      word: string,
      sentence: string | null,
      helpKind: "full_meaning" | "follow_up",
      eventId: string,
    ) => {
      const current = () =>
        reviewTaskRef.current === reviewTaskKey &&
        dictionaryExposureRef.current === dictionaryExposureKey;
      if (!current()) return false;
      const lookupContext = contextualLookupSession?.context;
      const lookupSentenceIndex = lookupContext?.selection.sentence_index;
      if (
        !selectedArticle ||
        !lookupContext ||
        lookupContext.source?.id !== selectedArticle.id ||
        typeof lookupSentenceIndex !== "number" ||
        !Number.isSafeInteger(lookupSentenceIndex) ||
        lookupSentenceIndex < 0 ||
        lookupContext.selection.sentence !==
          normalizeContextualLookupSentence(sentence) ||
        collectArticleSentences(selectedArticle)[lookupSentenceIndex] !==
          sentence ||
        canonicalizeLexicalText(lookupContext.target.text) !==
          canonicalizeLexicalText(word)
      )
        return false;
      if (
        !currentChapterEntry?.task.eligible ||
        chapter?.targetReview.data.accepted ||
        chapter?.session.data.currentCompleted ||
        sentence !== currentChapterEntry.context
      )
        return true;
      const kind =
        helpKind === "follow_up"
          ? "follow_up"
          : currentChapterEntry.kind === "sentence"
            ? "hint"
            : "full_meaning";
      if (
        currentChapterEntry.kind !== "sentence" &&
        canonicalizeLexicalText(word) !==
          canonicalizeLexicalText(currentChapterEntry.text)
      )
        return true;
      if (lookupSentenceIndex !== currentChapterEntry.sentence_index)
        return true;
      if (!targetLocatorReady) return false;
      const recorded = await chapter?.targetReview.actions.recordHelp(
        kind,
        eventId,
      );
      return current() && Boolean(recorded);
    },
    [
      currentChapterEntry,
      chapter?.targetReview,
      chapter?.session.data.currentCompleted,
      contextualLookupSession,
      collectArticleSentences,
      selectedArticle,
      reviewTaskKey,
      dictionaryExposureKey,
      targetLocatorReady,
    ],
  );

  // --- Views ---
  if (cachedReadingPreview) {
    return (
      <ReadingEntryState
        backToLibrary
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
        isLoading={
          isLoading || (!selectedBookFilename && connectedCatalog?.loading)
        }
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
          materialReady={targetLocatorReady}
          positionReady={targetPositionReady}
          isPositionReady={isTargetPositionReady}
          onRetryMaterial={() => void loadArticle(selectedArticle.id)}
        />
      ) : null}
      <div
        className={isContentReviewMode ? "review-study-highlights" : undefined}
        style={
          isWaitingForInitialPosition ? { visibility: "hidden" } : undefined
        }
        aria-hidden={isWaitingForInitialPosition || undefined}
      >
        <ReadingTextContext.Provider value={readingText}>
          <ReadingWordWiseContext.Provider
            value={!learningLanguage || isContentReviewMode ? null : wordWise}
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
              onWordClick={handleReaderWordClick}
              onVisibleSentenceRangeChange={setActivityVisibleRange}
              reviewPosition={reviewPosition}
              markerModeEnabled={effectiveMarkerModeEnabled}
              wordWiseEnabled={settings.readingWordWiseEnabled === true}
              onRetryWordWise={retryWordWise}
              onToggleWordWise={() =>
                updateSetting(
                  "readingWordWiseEnabled",
                  !settings.readingWordWiseEnabled,
                )
              }
              onMarkKnown={
                isContentReviewMode
                  ? undefined
                  : (word) => void updateLookupMastery(word, true, "quick-mark")
              }
              onQuickHighlight={handleReaderQuickHighlight}
              setMarkerModeEnabled={
                isContentReviewMode ? () => {} : setMarkerModeEnabled
              }
              selectedHelpSentenceIndex={
                chapter ? (validHelpSentence?.sentenceIndex ?? null) : undefined
              }
              onSentenceSelect={chapter ? selectHelpSentence : undefined}
              onSentenceClick={(sentence, info) => {
                if (chapter) {
                  const index = Number(info?.sentence_index);
                  selectHelpSentence(sentence, index, true);
                  return;
                }
                if (!learningLanguage) return;
                setSelectedSentence({
                  text: sentence,
                  learningLanguage,
                  contentLanguage,
                });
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
              desktopReader={desktopReader}
              readingGuideReady={
                activityReadyArticle === selectedArticle.id &&
                !isWaitingForInitialPosition
              }
              reviewTitle={undefined}
              tocProgressBySourceId={tocProgressBySourceId}
              onTocOpen={handleReaderTocOpen}
              onInitialPositionReady={handleReaderInitialPositionReady}
              resumeSentenceIndexOverride={
                isContentReviewMode ? null : assistantSentenceIndex
              }
              emphasizedStudyWordSet={reviewTargetStudySets.wordSet}
              emphasizedStudyPhraseSet={reviewTargetStudySets.phraseSet}
              interactiveLookupScope={
                isContentReviewMode ? "highlighted" : "all"
              }
            />
          </ReadingWordWiseContext.Provider>
        </ReadingTextContext.Provider>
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
        onMeaningExposure={chapter ? recordDictionaryExposure : undefined}
        meaningExposureKey={dictionaryExposureKey}
        onClose={closeInspector}
        autoPronounce={settings.autoPronounce && automaticLookupAudioAllowed}
        onPronunciationStarted={recordPronunciationStarted}
        onLookupInteraction={recordLookupInteraction}
        onMarkAsKnown={(word) => updateLookupMastery(word, true)}
        onAddToReview={(word) => updateLookupMastery(word, false)}
        onLookupTerm={handleRelatedTermLookup}
        onUserActivity={() => {
          if (isContentReviewMode) {
            recordReviewInteraction();
          } else {
            trackerRef.current?.onInteraction();
          }
        }}
        currentSentenceContext={currentSentenceContext}
        contextExplanation={contextExplanation}
        explanationResponseId={explanationResponseId}
        isExplaining={isExplaining}
        onExplainStyle={changeExplainStyle}
        currentStyle={explainStyle}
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

      {chapter && helpOpen && sentenceHelpTarget ? (
        <SentenceHelpPanel
          key={sentenceHelpTarget.key}
          target={sentenceHelpTarget}
          beforeReveal={beforeSentenceReveal}
          onHelpExposure={recordReviewHelpExposure}
          reviewTargetKind={
            isActiveTargetHelp
              ? chapter.targetReview.data.target?.kind
              : undefined
          }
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
        sentence={selectedSentence?.text ?? null}
        learningLanguage={selectedSentence?.learningLanguage}
        contentLanguage={selectedSentence?.contentLanguage}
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
