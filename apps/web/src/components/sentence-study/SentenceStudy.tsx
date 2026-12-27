/**
 * SentenceStudy - Adaptive Sentence Learning Mode (ASL)
 *
 * Refactored: Orchestrates view components and manages shared state.
 * Views are in ./views/, API calls in ./api.ts, constants in ./constants.js
 */
import { getWebReadingProgressStorage } from "../../utils/webReadingProgressStorage";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  canonicalizeText,
  identifyLexicalItem,
  materialLanguage,
} from "@noquitlingo/language-core";
import { X } from "lucide-react";
import {
  useActiveLearning,
  useLearningAttempt,
} from "../../telemetry/useActiveLearning";
import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
  useMemo,
  useSyncExternalStore,
} from "react";
import {
  authService,
  isUsageErrorCode,
  runWithRequestDeadline,
  subscribeApiMutations,
} from "@noquitlingo/api";
import {
  CacheReadError,
  epubStudyCatalogResource,
  type ReadingCore,
} from "@noquitlingo/shared/client-cache";
import { authFetch } from "../../api/auth";
import { getWebClientCache } from "../../lib/webClientCache";
import { createWebChapterDelivery } from "../../lib/webChapterDelivery";
import { contentProgressAdapter } from "../../utils/contentProgressAdapter";
import { ReadingEntryState } from "../reading/ReadingEntryState";
import type { Collocation } from "../content/types";
import { useNavigate } from "react-router-dom";

// Local imports
import sentenceStudyApi, { getSentenceStudySourceType } from "./api";
import { VIEW_STATES, extractSentencesFromBlocks } from "./constants";
import WordInspector from "../reading/WordInspector";
import { useWebSentenceHelp } from "../reading/SentenceHelpPanel";
import {
  ContentActivityBuffer,
  getSentenceStudySentenceCount,
  isPreparedSentenceStudyComplete,
  isSentenceStudyCapableArticle,
  isSentenceStudyCapableBundle,
  type LookupOrigin,
  loadSentenceStudyContent,
  reopenContinueBook,
  parseResumeAnchor,
  createReadingProgressBinding,
  createReadingBookmarkController,
  readingBookmarkIdentity,
  createReadingProgressPreparer,
  readReadingProgressOutbox,
  type ReadingProgressBinding,
  type ReadingBookmarkController,
  useSentenceStudyCompletion,
  useSentenceStudyHelp,
  type SentenceHelpMode,
  useLocalDataResource,
  ReadingTextContext,
} from "@noquitlingo/shared";
import { useGlobalState } from "../../context/GlobalContext";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { useHighlightState } from "../../hooks/useHighlightState";
import {
  getLocalDataRuntime,
  LocalDataError,
  snapshotLocalResource,
} from "@noquitlingo/shared/local-data";
import { useToast } from "../../components/ui/Toast";
import { RetryIconButton } from "../ui/RetryIconButton";
import { useAiFeaturePermission } from "../../hooks/useAiPermissions";
import { navigateBackOr } from "../../utils/navigation";
import { parseEpubItemIdFromSourceId } from "../../utils/epubSourceId";
import { resolveSentenceStudyBootstrapTarget } from "./bootstrap";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";
import { extractCustomWordbookHighlights } from "../../utils/customWordbook";
import {
  resolveSentenceStudyInitialIndex,
  type SentenceStudyContentProgress,
} from "./progressSync";
import { getUnifiedArticleActivityTimestamp } from "../shared/articleMetricLabel";
import { useActivitySource } from "../../utils/currentActivity";
import {
  buildSentenceStudyObservationAnalyticsEvent,
  createFocusedSentenceActivityContribution,
  recordSentenceStudyObservationActivity,
  sentenceStudyActivity,
  type SentenceStudyObservation,
  type SentenceStudyObservationDetail,
} from "@noquitlingo/shared/current-activity";
import { getActivityPlatform } from "../../currentActivity/platform";
import { trackEvent } from "../../utils/analyticsTracker";

// View components
import {
  BookShelfView,
  ArticleListView,
  StudyingView,
  CompletedView,
} from "./views";

interface BookItem {
  filename?: string;
  id?: string;
  title: string;
  size_bytes: number;
}

interface ArticleItem {
  source_id: string;
  title: string;
  sentence_count: number;
  content_progress?: {
    anchor?: { kind: "sentence" | "page"; index: number } | null;
    current_index: number;
    total: number;
    updated_at?: string | null;
  };
  content_profile?: string;
  progress_unit?: string;
  capabilities?: { supports_sentence_study?: boolean };
}

interface SentenceObj {
  text: string;
}

interface ArticleBlock {
  type?: string;
  sentences?: string[];
}

interface CurrentArticle {
  id: string;
  core_revision?: string;
  content_revision?: string;
  title: string;
  full_text?: string;
  sentence_count?: number;
  sentences?: Array<string | SentenceObj>;
  blocks?: ArticleBlock[];
  metadata?: Record<string, unknown> & {
    capabilities?: { supports_sentence_study?: boolean };
    filename?: string;
  };
  highlightSet?: Set<string>;
}

interface ProgressState {
  studied_count: number;
  clear_count: number;
  unclear_count: number;
  current_index: number;
}

interface AcceptedStudyAdvance {
  result: "clear" | "unclear";
  progress?: ProgressState;
}

interface LastSession {
  source_id?: string;
}

// A retry must retain whether this was a chosen chapter or a passive restore.
interface StudyTarget {
  sourceId: string;
  intent: "open" | "restore" | "refresh";
  initialIndex?: number;
}

interface CollocationResponse {
  collocations?: Collocation[];
}

interface FlatSentence {
  text: string;
  blockIndex: number;
  sentenceIndex: number;
}

const createSentenceStudySessionId = () => {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `sentence-study-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

const SentenceStudy = () => {
  const cache = getWebClientCache();
  const scope = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    () => cache.getScope(),
    () => null,
  );
  return scope ? <ScopedSentenceStudy key={scope} /> : null;
};

const noHelpToReveal = async () => false;

const ScopedSentenceStudy = () => {
  const navigate = useNavigate();
  const { t, formatMessage, locale } = useI18n();
  const cache = getWebClientCache();
  const [cachedPreview, setCachedPreview] = useState<ReadingCore | null>(null);
  const readAbortRef = useRef<AbortController | null>(null);
  const studyTargetRef = useRef<StudyTarget | null>(null);
  const studyReadBusyRef = useRef(false);
  const studyRefreshQueuedRef = useRef(false);
  const studyOwnerRef = useRef<{
    id: string;
    sourceType: "epub" | "plain_text";
    revision: string;
    index: number;
    binding: ReadingProgressBinding;
    activity: ContentActivityBuffer;
    activityCurrent: () => boolean;
    writer: ReadingBookmarkController;
    unsubscribe: () => void;
    localWrite?: Promise<void>;
    answering: boolean;
    pendingAdvance: AcceptedStudyAdvance | null;
  } | null>(null);

  // View state
  const [view, setView] = useState(VIEW_STATES.BOOK_SHELF);
  const [books, setBooks] = useState<BookItem[]>([]);
  const [selectedBook, setSelectedBook] = useState<BookItem | null>(null);
  const [articles, setArticles] = useState<ArticleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<MessageDescriptor | null>(null);
  const [progressError, setProgressError] = useState<MessageDescriptor | null>(
    null,
  );
  const progressRetryRef = useRef<(() => Promise<void>) | null>(null);
  const [initialReloadVersion, setInitialReloadVersion] = useState(0);

  // Article & sentence state
  const [currentArticle, setCurrentArticle] = useState<CurrentArticle | null>(
    null,
  );
  const [currentIndex, setCurrentIndex] = useState(0);
  const [progress, setProgress] = useState<ProgressState>({
    studied_count: 0,
    clear_count: 0,
    unclear_count: 0,
    current_index: 0,
  });

  // Interaction state
  const [wordClicks, setWordClicks] = useState<string[]>([]);
  const [phraseClicks, setPhraseClicks] = useState<string[]>([]);
  const [startTime, setStartTime] = useState<number | null>(null);
  const [isStudyContextVisible, setIsStudyContextVisible] = useState(false);

  // Global difficult words (for highlighting)
  const [sessionDifficultItems, setSessionDifficultItems] = useState<
    Set<string>
  >(new Set());
  // Session known words explicitly remove highlights from the generated study set.
  const [sessionKnownWords, setSessionKnownWords] = useState<Set<string>>(
    new Set(),
  );

  // Study highlights state (for COMPLETED view)
  const {
    state: completion,
    start: loadCompletion,
    reset: resetCompletion,
    retry: retryCompletion,
  } = useSentenceStudyCompletion(sentenceStudyApi.getStudyHighlights);

  const {
    state: { settings },
  } = useGlobalState();
  const { learningLanguage, contentLanguage } = materialLanguage(
    currentArticle?.metadata,
    settings.learningLanguage,
  );
  const readingText = useMemo(
    () => ({ learningLanguage, revision: currentArticle?.core_revision }),
    [learningLanguage, currentArticle?.core_revision],
  );
  const studyHelp = useSentenceStudyHelp(learningLanguage);
  const {
    selectedWord,
    inspectorData,
    isInspecting,
    retryDictionary,
    contextExplanation,
    isExplaining,
    explainStyle,
    contextualLookupSession,
    conversation,
    openLookup: baseOpenLookup,
    closeInspector,
    changeExplainStyle,
    setExtraContext,
    recordLookupInteraction,
    addToReview,
  } = useWordExplainer({
    contentLanguage,
    contentRevision: currentArticle?.content_revision,
  });

  // Collocations
  const [collocations, setCollocations] = useState<Collocation[]>([]);
  const collocationSentence = useRef<string | null>(null);
  const { allowed: phraseAllowed, canUse: canGeneratePhrases } =
    useAiFeaturePermission("phrase", view === VIEW_STATES.STUDYING);

  const highlightState = useHighlightState(learningLanguage);
  const catalogResource = useMemo(
    () => snapshotLocalResource("library", epubStudyCatalogResource(authFetch)),
    [],
  );
  const localRuntime = getLocalDataRuntime(cache);
  if (!localRuntime) throw new Error("Local data unavailable");
  // Bootstrap owns acquisition; observe its committed refreshes without starting
  // another request. Local-Only keeps its separate catalog adapter.
  const catalog = useLocalDataResource({
    runtime: localRuntime,
    resource: catalogResource,
    enabled: settings.desktopRuntimeMode !== "local-only",
    synchronize: false,
  });
  const displayedBooks = catalog.data?.items ?? books;

  const activeWordbookSet = highlightState.wordbookWordSet;
  const globalDifficultWords = useMemo(() => {
    const next = new Set(highlightState.studyWordSet);
    sessionDifficultItems.forEach((item) => {
      if (
        learningLanguage &&
        identifyLexicalItem(item, learningLanguage).itemType === "word"
      )
        next.add(item);
    });
    sessionKnownWords.forEach((item) => next.delete(item));
    return next;
  }, [
    highlightState.studyWordSet,
    learningLanguage,
    sessionDifficultItems,
    sessionKnownWords,
  ]);
  const globalDifficultPhrases = useMemo(() => {
    const next = new Set(highlightState.studyPhraseSet);
    sessionDifficultItems.forEach((item) => {
      if (
        learningLanguage &&
        identifyLexicalItem(item, learningLanguage).itemType === "phrase"
      )
        next.add(item);
    });
    sessionKnownWords.forEach((item) => next.delete(item));
    return next;
  }, [
    highlightState.studyPhraseSet,
    learningLanguage,
    sessionDifficultItems,
    sessionKnownWords,
  ]);
  const effectiveKnownWords = useMemo(
    () =>
      new Set([
        ...sessionKnownWords,
        ...highlightState.masteredWordSet,
        ...highlightState.masteredPhraseSet,
      ]),
    [
      highlightState.masteredPhraseSet,
      highlightState.masteredWordSet,
      sessionKnownWords,
    ],
  );

  const { addToast } = useToast();

  // Refs
  const [studySessionId, setStudySessionId] = useState(
    createSentenceStudySessionId,
  );
  const studySessionIdRef = useRef(studySessionId);
  const studyObservationSequenceRef = useRef(0);
  const startedStudySessionRef = useRef<string | null>(null);
  const completedStudySessionRef = useRef<string | null>(null);
  const exitedStudySessionRef = useRef<string | null>(null);

  const sentenceContainerRef = useRef<HTMLDivElement | null>(null);
  const contentProgressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const activityTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activityLastMarkRef = useRef<number | null>(null);
  const currentArticleIdRef = useRef<string | null>(null);
  const viewRef = useRef(view);
  const initialLoadDoneRef = useRef(false);
  const isUnmountedRef = useRef(false);
  const sessionEpochRef = useRef(0);
  const collocationEpochRef = useRef(0);
  const collocationOwner = useRef<{ sourceId: string; paused: boolean } | null>(
    null,
  );
  const startStudyingRef = useRef<typeof startStudying>(async () => {});
  const advanceToNextRef = useRef<
    (
      result: "clear" | "unclear",
      savedProgress?: ProgressState,
    ) => Promise<void>
  >(async () => {});

  useEffect(() => {
    currentArticleIdRef.current = currentArticle?.id || null;
  }, [currentArticle?.id]);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  const flushContentProgress = useCallback(async () => {
    if (contentProgressTimerRef.current) {
      clearTimeout(contentProgressTimerRef.current);
      contentProgressTimerRef.current = null;
    }

    const owner = studyOwnerRef.current;
    if (!owner) return;

    try {
      // Navigation already committed its canonical bookmark. Entry/background/
      // exit must only replay that head, never re-save a stale visible cursor.
      await owner.writer.sync();
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "sentence_study.progress.sync",
        severity: "warning",
      });
    }
  }, []);

  const saveStudyBookmark = useCallback(
    async (owner: NonNullable<typeof studyOwnerRef.current>, index: number) => {
      if (studyOwnerRef.current !== owner || !owner.binding.isCurrent())
        throw new CacheReadError("obsolete");
      const saving = owner.writer
        .save({
          source_type: owner.sourceType,
          source_id: owner.id,
          document_revision: owner.writer.documentRevision,
          anchor: { kind: "sentence", index },
        })
        .then(() => {
          if (studyOwnerRef.current !== owner || !owner.binding.isCurrent())
            throw new CacheReadError("obsolete");
          // The controller catches disk errors: fulfillment alone is not proof
          // that this navigation was durably accepted.
          const state = owner.writer.getSnapshot();
          if (state.restriction) throw state.restriction;
          if (!state.ready || state.localFailure)
            throw new CacheReadError("unavailable");
        });
      owner.localWrite = saving;
      try {
        await saving;
      } finally {
        if (owner.localWrite === saving) owner.localWrite = undefined;
      }
    },
    [],
  );

  const showStudyProgressFailure = useCallback((error: unknown) => {
    const feedback = resolveWebActionFailure(
      error,
      {
        messageDescriptor: describeMessage(
          "learning:sentenceStudy.errors.progressNotSaved",
        ),
      },
      { operation: "sentence_study.progress.save" },
    );
    setProgressError(feedback.messageDescriptor);
  }, []);

  const scheduleContentProgressSync = useCallback(() => {
    if (contentProgressTimerRef.current) {
      clearTimeout(contentProgressTimerRef.current);
    }
    contentProgressTimerRef.current = setTimeout(() => {
      void flushContentProgress();
    }, 1000);
  }, [flushContentProgress]);

  const recordStudyActivity = useCallback(() => {
    if (
      viewRef.current !== VIEW_STATES.STUDYING ||
      !studyOwnerRef.current?.binding.isCurrent()
    ) {
      activityLastMarkRef.current = null;
      return;
    }

    const now = Date.now();
    if (activityLastMarkRef.current === null) {
      activityLastMarkRef.current = now;
      return;
    }

    studyOwnerRef.current?.activity.record(activityLastMarkRef.current, now);
    activityLastMarkRef.current = now;
  }, []);

  const flushStudyActivity = useCallback(async () => {
    recordStudyActivity();
    const owner = studyOwnerRef.current;
    if (!owner?.binding.isCurrent()) return;
    try {
      await owner.activity.flush(
        {
          source_type: owner.sourceType,
          source_id: owner.id,
          mode: "sentence_study",
          update_resume: false,
        },
        (request) =>
          runWithRequestDeadline(
            (signal) =>
              contentProgressAdapter.postActivity(request, null, { signal }),
            15_000,
          ),
        owner.activityCurrent,
      );
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "sentence_study.activity.sync",
        severity: "warning",
      });
    }
  }, [recordStudyActivity]);

  const retireStudyOwner = useCallback(() => {
    resetCompletion();
    // Accepted short local writes may finish under their frozen identity. A new
    // entry waits for those writes only, never a slow old HTTP receipt.
    const owner = studyOwnerRef.current;
    const writing = owner?.localWrite ?? Promise.resolve();
    void flushStudyActivity();
    studyOwnerRef.current = null;
    studyHelp.reset();
    owner?.unsubscribe();
    owner?.writer.dispose();
    progressRetryRef.current = null;
    setProgressError(null);
    activityLastMarkRef.current = null;
    if (contentProgressTimerRef.current)
      clearTimeout(contentProgressTimerRef.current);
    contentProgressTimerRef.current = null;
    return writing.catch(() => undefined);
  }, [flushStudyActivity, resetCompletion, studyHelp.reset]);

  const nextSessionEpoch = useCallback(() => {
    sessionEpochRef.current += 1;
    return sessionEpochRef.current;
  }, []);

  // Compute flat sentence list from blocks
  const flatSentences = useMemo(() => {
    if (!currentArticle?.blocks?.length) return [];
    return extractSentencesFromBlocks(currentArticle.blocks) as FlatSentence[];
  }, [currentArticle]);
  const completeOptionalStudy = useLearningAttempt("study", studySessionId);
  useActiveLearning(
    view === VIEW_STATES.STUDYING && Boolean(flatSentences[currentIndex]?.text),
    studySessionId,
    "study",
  );
  const publishSentenceStudyObservation = useCallback(
    (detail: SentenceStudyObservationDetail, sentenceIndex = currentIndex) => {
      if (!currentArticle?.id || flatSentences.length === 0) return;
      const observation = {
        studySessionId: studySessionIdRef.current,
        sequence: ++studyObservationSequenceRef.current,
        observedAt: new Date().toISOString(),
        sourceType: getSentenceStudySourceType(currentArticle.id),
        resourceId: currentArticle.id,
        resourceTitle: currentArticle.title,
        sentenceIndex,
        totalSentences: flatSentences.length,
        ...detail,
      } as SentenceStudyObservation;
      recordSentenceStudyObservationActivity(observation, "web:sentence-study");
      if (detail.type === "session_completed")
        completeOptionalStudy(observation.studySessionId);
      trackEvent(
        buildSentenceStudyObservationAnalyticsEvent(
          observation,
          getActivityPlatform(),
        ),
      );
    },
    [currentArticle, currentIndex, flatSentences.length, completeOptionalStudy],
  );
  const onHelpModeRequested = useCallback(
    (mode: SentenceHelpMode) => {
      studyHelp.noteMode(mode);
      publishSentenceStudyObservation({
        type: "assistance_requested",
        mode,
        reason: mode === "default" ? "unclear" : "mode_selected",
      });
    },
    [studyHelp.noteMode, publishSentenceStudyObservation],
  );
  const help = useWebSentenceHelp({
    target: studyHelp.popup?.target ?? null,
    sceneKind: "sentence_study",
    isCurrent: studyHelp.popup?.isCurrent,
    beforeReveal: studyHelp.popup?.beforeReveal ?? noHelpToReveal,
    onModeRequested: onHelpModeRequested,
    onClose: studyHelp.close,
  });
  const helpActive = Boolean(studyHelp.popup && !help.hideForPermission);
  const helpMode = helpActive ? help.mode : undefined;
  const helpLoading = helpActive && (help.gating || help.loading);
  const sentenceStudyActivityContribution = useMemo(
    () =>
      currentArticle?.id &&
      view === VIEW_STATES.STUDYING &&
      flatSentences.length > 0
        ? createFocusedSentenceActivityContribution({
            id: "web:sentence-study",
            platform: getActivityPlatform(),
            kind: "sentence_study",
            title: currentArticle.title,
            priority: 50,
            resource: {
              learningLanguage,
              type: "article",
              id: currentArticle.id,
              title: currentArticle.title,
              revision: currentArticle.core_revision,
            },
            sentences: flatSentences.map((sentence, index) => ({
              index,
              text: sentence.text,
            })),
            currentSentenceIndex: currentIndex,
            contextVisible: isStudyContextVisible,
            session: {
              id: studySessionId,
              current: currentIndex + 1,
              total: flatSentences.length,
              completed: progress.studied_count,
              mode: view,
            },
            help: { active: helpActive, kind: helpMode, loading: helpLoading },
            selectedLookup: selectedWord
              ? {
                  term: selectedWord,
                  sentenceIndex: currentIndex,
                  sentenceText: flatSentences[currentIndex]?.text,
                  sourceId: currentArticle.id,
                }
              : undefined,
          })
        : null,
    [
      learningLanguage,
      currentArticle,
      currentIndex,
      flatSentences,
      helpActive,
      helpLoading,
      helpMode,
      isStudyContextVisible,
      progress.studied_count,
      selectedWord,
      studySessionId,
      view,
    ],
  );
  const sentenceStudyActivitySignature = useMemo(
    () =>
      [
        currentArticle?.id || "",
        currentArticle?.core_revision || "",
        studySessionId,
        currentIndex,
        selectedWord || "",
        flatSentences.length,
        progress.studied_count,
        view,
        helpMode || "",
        helpLoading ? "loading-help" : "",
        isStudyContextVisible ? "context-visible" : "",
      ].join(":"),
    [
      currentArticle?.id,
      currentIndex,
      flatSentences.length,
      helpLoading,
      helpMode,
      isStudyContextVisible,
      progress.studied_count,
      selectedWord,
      studySessionId,
      view,
    ],
  );

  useActivitySource(
    "web:sentence-study",
    sentenceStudyActivityContribution
      ? {
          contribution: sentenceStudyActivityContribution,
          role: "primary",
          attention: "focused",
          signature: sentenceStudyActivitySignature,
        }
      : null,
  );

  useEffect(() => {
    if (
      view !== VIEW_STATES.STUDYING ||
      !currentArticle?.id ||
      startedStudySessionRef.current === studySessionIdRef.current
    ) {
      return;
    }
    startedStudySessionRef.current = studySessionIdRef.current;
    publishSentenceStudyObservation({
      type: "session_started",
      resume: currentIndex > 0,
    });
  }, [currentArticle?.id, currentIndex, publishSentenceStudyObservation, view]);

  const collectArticleSentences = useCallback((article: CurrentArticle) => {
    if (Array.isArray(article.sentences) && article.sentences.length > 0) {
      return article.sentences
        .map((sentence) =>
          typeof sentence === "string" ? sentence : sentence?.text || "",
        )
        .filter((sentence) => sentence.trim().length > 0);
    }

    if (Array.isArray(article.blocks) && article.blocks.length > 0) {
      return extractSentencesFromBlocks(article.blocks)
        .map((sentence) => sentence.text)
        .filter((sentence) => sentence.trim().length > 0);
    }

    return [];
  }, []);

  const buildHighlightSetForArticle = useCallback(
    (article: CurrentArticle | null): Set<string> => {
      if (!article || activeWordbookSet.size === 0) {
        return new Set<string>();
      }

      const sourceText =
        article.full_text || collectArticleSentences(article).join(" ");
      return extractCustomWordbookHighlights(sourceText, activeWordbookSet);
    },
    [activeWordbookSet, collectArticleSentences],
  );
  const buildCurrentHighlightsRef = useRef(buildHighlightSetForArticle);
  useLayoutEffect(() => {
    buildCurrentHighlightsRef.current = buildHighlightSetForArticle;
  }, [buildHighlightSetForArticle]);

  // === Helper: Sort articles by recent activity (status already in API response) ===
  const sortArticlesByActivity = useCallback((articlesList: ArticleItem[]) => {
    return [...articlesList].sort((a, b) => {
      const timeA = getUnifiedArticleActivityTimestamp(a);
      const timeB = getUnifiedArticleActivityTimestamp(b);
      return timeB - timeA;
    });
  }, []);

  const refreshArticleList = useCallback(
    async (bookId: string, epoch = sessionEpochRef.current) => {
      const isCurrent = () =>
        !isUnmountedRef.current && sessionEpochRef.current === epoch;
      setLoading(true);
      setLoadError(null);
      try {
        const data = await sentenceStudyApi.getArticles(bookId);
        if (!isCurrent()) return;
        const refreshed = ((data.units || []) as ArticleItem[]).filter(
          isSentenceStudyCapableArticle,
        );
        setArticles(sortArticlesByActivity(refreshed));
      } catch (error) {
        if (!isCurrent()) return;
        const feedback = resolveWebActionFailure(
          error,
          {
            title: t("learning:sentenceStudy.errors.articlesUnavailableTitle"),
            message: t(
              "learning:sentenceStudy.errors.articlesUnavailableMessage",
            ),
            titleDescriptor: describeMessage(
              "learning:sentenceStudy.errors.articlesUnavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "learning:sentenceStudy.errors.articlesUnavailableMessage",
            ),
          },
          { operation: "sentence_study.articles.load" },
        );
        setLoadError(feedback.messageDescriptor);
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [sortArticlesByActivity, t],
  );

  // === Book Selection ===
  const selectBook = async (bookId: string) => {
    setLoading(true);
    setLoadError(null);
    // Find full book object from id/filename
    const book = books.find((b) => b.id === bookId || b.filename === bookId);
    if (!book) {
      setLoading(false);
      return;
    }

    setSelectedBook(book);
    try {
      const itemId = book.id || book.filename || bookId;
      const data = await sentenceStudyApi.getArticles(itemId);
      const articlesList = ((data.units || []) as ArticleItem[]).filter(
        isSentenceStudyCapableArticle,
      );
      const sorted = sortArticlesByActivity(articlesList);
      setArticles(sorted);
      setView(VIEW_STATES.ARTICLE_LIST);
    } catch (e) {
      const feedback = resolveWebActionFailure(
        e,
        {
          title: t("learning:sentenceStudy.errors.articlesUnavailableTitle"),
          message: t(
            "learning:sentenceStudy.errors.articlesUnavailableMessage",
          ),
          titleDescriptor: describeMessage(
            "learning:sentenceStudy.errors.articlesUnavailableTitle",
          ),
          messageDescriptor: describeMessage(
            "learning:sentenceStudy.errors.articlesUnavailableMessage",
          ),
        },
        { operation: "sentence_study.articles.load" },
      );
      setLoadError(feedback.messageDescriptor);
    } finally {
      setLoading(false);
    }
  };

  // Establish lifetime before bootstrap, including StrictMode's replacement pass.
  useEffect(() => {
    isUnmountedRef.current = false;
    return () => {
      isUnmountedRef.current = true;
      initialLoadDoneRef.current = false;
      readAbortRef.current?.abort();
      retireStudyOwner();
      if (activityTimerRef.current) clearInterval(activityTimerRef.current);
      activityTimerRef.current = null;
      sessionEpochRef.current++;
      collocationEpochRef.current++;
    };
  }, [retireStudyOwner]);

  // === Initial Load ===
  useEffect(() => {
    if (initialLoadDoneRef.current) {
      return;
    }
    initialLoadDoneRef.current = true;
    let cancelled = false;

    const load = async () => {
      setLoadError(null);
      try {
        const {
          sourceId: urlSourceId,
          preferredBookId,
          sentenceIndex,
        } = resolveSentenceStudyBootstrapTarget(window.location.search);

        // A direct unit can display cached content before catalogs are available.
        if (urlSourceId) {
          if (preferredBookId) {
            setSelectedBook({
              id: preferredBookId,
              title: preferredBookId,
              size_bytes: 0,
            });
            void sentenceStudyApi
              .getBooks()
              .then((data) => {
                if (cancelled) return;
                const booksList = (data.items || []) as BookItem[];
                setBooks(booksList);
                const book = booksList.find(
                  (item) =>
                    item.id === preferredBookId ||
                    item.filename === preferredBookId,
                );
                if (book) setSelectedBook(book);
              })
              .catch((error) => {
                if (!cancelled)
                  reportWebActionFailure(error, {
                    operation: "sentence_study.catalog.load",
                    severity: "warning",
                  });
              });
          }
          await startStudyingRef.current({
            sourceId: urlSourceId,
            intent: "open",
            initialIndex: sentenceIndex ?? undefined,
          });
          return;
        }

        const [booksData, lastSession] = (await Promise.all([
          sentenceStudyApi.getBooks({ refresh: initialReloadVersion > 0 }),
          sentenceStudyApi.getLastSession(settings.learningLanguage),
        ])) as [{ items?: BookItem[] }, LastSession | null];
        if (cancelled) return;

        const booksList = (booksData.items || []) as BookItem[];
        setBooks(booksList);

        const lastSourceId = lastSession?.source_id;
        if (
          !preferredBookId &&
          lastSourceId &&
          getSentenceStudySourceType(lastSourceId) === "plain_text"
        ) {
          await startStudyingRef.current({
            sourceId: lastSourceId,
            intent: "restore",
          });
          return;
        }

        const findBook = (reference: string) =>
          booksList.find((book) => book.id === reference) ??
          booksList.find((book) => book.filename === reference);
        // Standalone entry may have a stale saved source. Only use it to pick
        // an owned catalog book, and resume only an exact unit match below.
        const resumeItemId =
          !preferredBookId && lastSourceId
            ? parseEpubItemIdFromSourceId(lastSourceId)
            : null;
        const resumeBook = resumeItemId ? findBook(resumeItemId) : undefined;
        const book = preferredBookId
          ? (findBook(preferredBookId) ?? {
              id: preferredBookId,
              title: preferredBookId,
              size_bytes: 0,
            })
          : (resumeBook ?? booksList[0]);
        if (!book) return;

        setSelectedBook(book);
        const articlesData = await sentenceStudyApi.getArticles(
          book.id || book.filename || "",
        );
        if (cancelled) return;
        const filtered = ((articlesData.units || []) as ArticleItem[]).filter(
          isSentenceStudyCapableArticle,
        );
        const sorted = sortArticlesByActivity(filtered);
        setArticles(sorted);
        setView(VIEW_STATES.ARTICLE_LIST);
        if (
          resumeBook &&
          lastSourceId &&
          sorted.some((article) => article.source_id === lastSourceId)
        ) {
          await startStudyingRef.current({
            sourceId: lastSourceId,
            intent: "restore",
          });
        }
      } catch (e) {
        if (cancelled) return;
        const feedback = resolveWebActionFailure(
          e,
          {
            title: t("learning:sentenceStudy.errors.unavailableTitle"),
            message: t("learning:sentenceStudy.errors.unavailableMessage"),
            titleDescriptor: describeMessage(
              "learning:sentenceStudy.errors.unavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "learning:sentenceStudy.errors.unavailableMessage",
            ),
          },
          { operation: "sentence_study.bootstrap.load" },
        );
        setLoadError(feedback.messageDescriptor);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [
    initialReloadVersion,
    settings.learningLanguage,
    sortArticlesByActivity,
    t,
  ]);

  // Update extra context for explain-word API when sentence changes
  useEffect(() => {
    const prevSentence =
      currentIndex > 0 ? flatSentences[currentIndex - 1]?.text : null;
    const nextSentence =
      currentIndex < flatSentences.length - 1
        ? flatSentences[currentIndex + 1]?.text
        : null;
    setExtraContext({ prevSentence, nextSentence });
  }, [currentIndex, flatSentences, setExtraContext]);

  useEffect(() => {
    setCurrentArticle((prev) => {
      if (!prev) {
        return prev;
      }

      const nextHighlightSet = buildHighlightSetForArticle(prev);
      const prevHighlightSet = prev.highlightSet || new Set<string>();
      if (
        prevHighlightSet.size === nextHighlightSet.size &&
        Array.from(nextHighlightSet).every((word) => prevHighlightSet.has(word))
      ) {
        return prev;
      }

      return {
        ...prev,
        highlightSet: nextHighlightSet,
      };
    });
  }, [buildHighlightSetForArticle]);

  // === Collocations Effect ===
  useEffect(() => {
    if (view !== VIEW_STATES.STUDYING || !currentArticle?.id) {
      activityLastMarkRef.current = null;
      if (activityTimerRef.current) {
        clearInterval(activityTimerRef.current);
        activityTimerRef.current = null;
      }
      return;
    }

    scheduleContentProgressSync();
    activityLastMarkRef.current = Date.now();
    if (activityTimerRef.current) {
      clearInterval(activityTimerRef.current);
    }
    activityTimerRef.current = setInterval(() => {
      void flushStudyActivity();
    }, 30000);

    return () => {
      if (activityTimerRef.current) {
        clearInterval(activityTimerRef.current);
        activityTimerRef.current = null;
      }
      void flushStudyActivity();
    };
  }, [
    currentArticle?.id,
    flushStudyActivity,
    scheduleContentProgressSync,
    view,
  ]);

  useEffect(() => {
    if (view !== VIEW_STATES.STUDYING || !currentArticle?.id) {
      return;
    }
    scheduleContentProgressSync();
  }, [currentArticle?.id, currentIndex, scheduleContentProgressSync, view]);

  useEffect(() => {
    const flushOnInactive = () => {
      if (document.hidden) {
        void flushContentProgress();
        void flushStudyActivity();
      }
    };
    const flushOnPageHide = () => {
      void flushContentProgress();
      void flushStudyActivity();
    };

    document.addEventListener("visibilitychange", flushOnInactive);
    window.addEventListener("pagehide", flushOnPageHide);
    return () => {
      document.removeEventListener("visibilitychange", flushOnInactive);
      window.removeEventListener("pagehide", flushOnPageHide);
    };
  }, [flushContentProgress, flushStudyActivity]);

  useEffect(() => {
    const sourceId = currentArticle?.id;
    const currentSentenceText = flatSentences[currentIndex]?.text;
    if (
      learningLanguage !== "en" ||
      !sourceId ||
      !currentSentenceText ||
      view !== VIEW_STATES.STUDYING
    ) {
      collocationSentence.current = null;
      setCollocations([]);
      return;
    }

    // The parent is keyed by account admission. Keep the pause across cursor
    // changes and same-source refreshes, but not across another study source.
    const owner =
      collocationOwner.current?.sourceId === sourceId
        ? collocationOwner.current
        : { sourceId, paused: false };
    collocationOwner.current = owner;
    const collocationEpoch = ++collocationEpochRef.current;
    const controller = new AbortController();
    const stillAdmitted = authService.captureLocalAdmissionGuard();
    const isCurrent = () =>
      !controller.signal.aborted &&
      !isUnmountedRef.current &&
      collocationEpoch === collocationEpochRef.current &&
      stillAdmitted();
    if (collocationSentence.current !== currentSentenceText) {
      collocationSentence.current = currentSentenceText;
      setCollocations([]);
    }

    const cacheOnly = owner.paused || !phraseAllowed || !canGeneratePhrases();
    void (async () => {
      try {
        const data = (await sentenceStudyApi.detectCollocations(
          currentSentenceText,
          { cacheOnly, signal: controller.signal },
        )) as CollocationResponse;
        if (!isCurrent()) return;
        setCollocations(data.collocations || []);
        // Do not launch speculative work until the visible sentence is admitted.
        if (!cacheOnly && canGeneratePhrases()) {
          const upcoming = flatSentences
            .slice(currentIndex + 1, currentIndex + 4)
            .map((sentence) => sentence?.text)
            .filter((text): text is string => Boolean(text));
          sentenceStudyApi.prefetchCollocations(upcoming, controller.signal);
        }
      } catch (error) {
        if (!isCurrent() || cacheOnly) return;
        const code = (error as { code?: unknown } | null)?.code;
        if (isUsageErrorCode(code)) owner.paused = true;
        if (code !== "ai.consent.required") {
          reportWebActionFailure(error, {
            operation: "sentence_study.collocations.detect",
            severity: "warning",
          });
        }
      }
    })();

    return () => {
      controller.abort();
      if (collocationEpoch === collocationEpochRef.current) {
        collocationEpochRef.current += 1;
      }
    };
  }, [
    currentArticle?.id,
    currentIndex,
    view,
    flatSentences,
    learningLanguage,
    canGeneratePhrases,
    phraseAllowed,
  ]);

  async function startStudying(
    target: StudyTarget,
    options: { forcePreparation?: boolean } = {},
  ) {
    const { sourceId, intent } = target;
    const background = intent === "refresh";
    const sessionEpoch = nextSessionEpoch();
    readAbortRef.current?.abort();
    const controller = new AbortController();
    readAbortRef.current = controller;
    studyTargetRef.current = target;
    studyReadBusyRef.current = true;
    if (!background) studyRefreshQueuedRef.current = false;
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
        sessionEpoch === sessionEpochRef.current,
      );
    setLoading(true);
    setLoadError(null);
    // The read controller belongs to acquisition only. Once handed off, this
    // actual bookmark survives a same-revision foreground read and is retired
    // by the running owner's exact admission/auth guard and disposal.
    const lifetime = new AbortController();
    const cancelAcquisition = () => lifetime.abort();
    controller.signal.addEventListener("abort", cancelAcquisition, {
      once: true,
    });
    let bookmarkCurrent = readCurrent;
    let acquiredBookmark: ReadingBookmarkController | undefined;
    let handedOff = false;

    try {
      if (!scope || !readCurrent()) throw new CacheReadError("obsolete");
      const pendingBinding = createReadingProgressBinding(scope, readCurrent);
      let retired = false;
      let stoppingPrevious: Promise<void> | undefined;
      const loaded = await loadSentenceStudyContent({
        cache,
        forcePreparation: options.forcePreparation,
        retainBookmark: true,
        createBookmark: async (core) => {
          await stoppingPrevious;
          if (!readCurrent()) throw new CacheReadError("obsolete");
          acquiredBookmark = createReadingBookmarkController({
            storage: getWebReadingProgressStorage(),
            binding: createReadingProgressBinding(scope, () =>
              bookmarkCurrent(),
            ),
            identity: readingBookmarkIdentity(core),
            signal: lifetime.signal,
          });
          return acquiredBookmark;
        },
        delivery: createWebChapterDelivery(readCurrent),
        sourceId,
        locale,
        signal: controller.signal,
        request: async (path, init) => {
          if (!readCurrent()) throw new CacheReadError("obsolete");
          const response = await authFetch(path, init);
          if (!readCurrent()) throw new CacheReadError("obsolete");
          return response;
        },
        onCore: (snapshot) => {
          if (!readCurrent()) return;
          const owner = studyOwnerRef.current;
          if (
            background &&
            owner?.id === snapshot.data.id &&
            owner.revision === snapshot.data.core_revision &&
            owner.binding.isCurrent()
          )
            return;
          if (!retired) {
            stoppingPrevious = retireStudyOwner();
            collocationEpochRef.current++;
            closeInspector();
            retired = true;
          }
          setCurrentArticle(null);
          setCachedPreview(snapshot.data);
          setIsStudyContextVisible(false);
        },
        readPendingProgress: async (source, signal) => {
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
        prepareProgress: async (source, signal) => {
          if (background && !retired) return false;
          await stoppingPrevious;
          return createReadingProgressPreparer({
            storage: getWebReadingProgressStorage(),
            binding: pendingBinding,
          })(source, signal);
        },
      });
      const article: CurrentArticle = {
        ...loaded.article,
        sentences: loaded.article.sentences ?? undefined,
        content_revision: String(
          loaded.core.metadata.artifact_key ??
            loaded.core.metadata.document_revision ??
            loaded.core.core_revision,
        ),
      };
      const progressData = loaded.progress;
      const contentProgress: SentenceStudyContentProgress = {
        source_type: loaded.core.source_type,
        source_id: loaded.core.id,
        anchor: parseResumeAnchor(loaded.article),
        updated_at: null,
      };

      if (!readCurrent()) {
        return;
      }

      const totalSentences = getSentenceStudySentenceCount(article);
      if (!isSentenceStudyCapableBundle(article)) {
        retireStudyOwner();
        setCachedPreview(null);
        setCurrentArticle(null);
        setCurrentIndex(0);
        setWordClicks([]);
        setView(VIEW_STATES.ARTICLE_LIST);
        addToast(
          t("learning:sentenceStudy.errors.notSupportedMessage"),
          "warning",
        );
        return;
      }

      article.highlightSet = buildCurrentHighlightsRef.current(article);
      if (
        background &&
        !retired &&
        studyOwnerRef.current?.id === article.id &&
        studyOwnerRef.current.binding.isCurrent()
      ) {
        setCurrentArticle((previous) =>
          previous?.id === article.id
            ? { ...previous, highlightSet: article.highlightSet }
            : previous,
        );
        // These are the running session's counters. A background snapshot may
        // have started before a newer answer/completion; it is not a new seed.
        return;
      }
      const nextStudySessionId = createSentenceStudySessionId();
      studySessionIdRef.current = nextStudySessionId;
      setStudySessionId(nextStudySessionId);
      studyObservationSequenceRef.current = 0;
      startedStudySessionRef.current = null;
      completedStudySessionRef.current = null;
      exitedStudySessionRef.current = null;
      setIsStudyContextVisible(false);
      setCurrentArticle(article);
      setProgress({
        studied_count: progressData.studied_count ?? 0,
        clear_count: progressData.clear_count ?? 0,
        unclear_count: progressData.unclear_count ?? 0,
        current_index: progressData.current_index ?? 0,
      });
      setWordClicks([]);
      setPhraseClicks([]);

      const initialIndex =
        target.initialIndex !== undefined
          ? Math.max(
              0,
              Math.min(
                Math.floor(target.initialIndex),
                Math.max(0, totalSentences - 1),
              ),
            )
          : resolveSentenceStudyInitialIndex({
              totalSentences,
              learningProgressIndex: progressData.current_index ?? 0,
              contentProgress,
            });
      const owner = {
        id: loaded.core.id,
        sourceType: loaded.core.source_type,
        revision: loaded.core.core_revision,
        index: initialIndex,
        binding: pendingBinding,
        activity: new ContentActivityBuffer(),
        activityCurrent: () =>
          runtimeCurrent() &&
          cache.getScope() === scope &&
          authService.getSessionScope() === scope,
        writer: loaded.bookmark!,
        unsubscribe: () => {},
        localWrite: undefined as Promise<void> | undefined,
        answering: false,
        pendingAdvance: null as AcceptedStudyAdvance | null,
      };
      if (!owner.writer) throw new CacheReadError("unavailable");
      owner.binding = createReadingProgressBinding(
        scope,
        () =>
          runtimeCurrent() &&
          cache.getAdmission() === admission &&
          authService.getSessionScope() === scope &&
          studyOwnerRef.current === owner,
      );
      studyOwnerRef.current = owner;
      bookmarkCurrent = owner.binding.isCurrent;
      handedOff = true;
      controller.signal.removeEventListener("abort", cancelAcquisition);
      owner.unsubscribe = owner.writer.subscribe(() => {
        if (!owner.binding.isCurrent()) return;
        const code = owner.writer.getSnapshot().restriction?.code;
        if (
          code === "unauthorized" ||
          code === "forbidden" ||
          code === "not-found"
        )
          void cache.invalidateScope(scope, ["reading-core"], code);
        else if (code === "revision-changed") {
          retireStudyOwner();
          setCurrentArticle(null);
          setCachedPreview(null);
          setLoadError(
            describeMessage(
              "learning:sentenceStudy.errors.articleUnavailableMessage",
            ),
          );
        }
      });
      setProgressError(null);
      progressRetryRef.current = null;
      setCachedPreview(null);

      if (
        isPreparedSentenceStudyComplete(
          progressData,
          article.id,
          totalSentences,
        )
      ) {
        setCurrentIndex(0);
        setView(VIEW_STATES.COMPLETED);
        void loadCompletion({
          learningLanguage: materialLanguage(
            article.metadata,
            settings.learningLanguage,
          ).learningLanguage,
          sourceId: article.id,
          totalSentences,
          isCurrent: owner.binding.isCurrent,
          onDenied: (status) => {
            void cache.invalidateScope(
              scope,
              ["reading-core"],
              status === 401
                ? "unauthorized"
                : status === 403
                  ? "forbidden"
                  : "not-found",
            );
          },
        });
        return;
      }

      setCurrentIndex(initialIndex);
      setStartTime(Date.now());
      setView(VIEW_STATES.STUDYING);
      if (intent === "open" && owner.sourceType === "epub") {
        void reopenContinueBook(owner.id).catch((error) => {
          reportWebActionFailure(error, {
            operation: "sentence_study.continue.reopen",
            severity: "warning",
          });
        });
      }
    } catch (e) {
      if (!readCurrent()) {
        return;
      }
      if (e instanceof CacheReadError && e.code === "obsolete") return;
      const withdrawal =
        e instanceof CacheReadError &&
        ["unauthorized", "forbidden", "not-found", "revision-changed"].includes(
          e.code,
        );
      if (background && studyOwnerRef.current && !withdrawal) return;
      if (withdrawal) {
        retireStudyOwner();
        closeInspector();
        setCurrentArticle(null);
        setCachedPreview(null);
      }
      const feedback = resolveWebActionFailure(
        e,
        {
          title: t("learning:sentenceStudy.errors.articleUnavailableTitle"),
          message: t("learning:sentenceStudy.errors.articleUnavailableMessage"),
          titleDescriptor: describeMessage(
            "learning:sentenceStudy.errors.articleUnavailableTitle",
          ),
          messageDescriptor: describeMessage(
            "learning:sentenceStudy.errors.articleUnavailableMessage",
          ),
        },
        { operation: "sentence_study.article.open" },
      );
      setLoadError(feedback.messageDescriptor);
      if (!studyOwnerRef.current) setView(VIEW_STATES.ARTICLE_LIST);
    } finally {
      controller.signal.removeEventListener("abort", cancelAcquisition);
      if (!handedOff) {
        acquiredBookmark?.dispose();
        lifetime.abort();
      }
      if (sessionEpoch === sessionEpochRef.current && !isUnmountedRef.current) {
        studyReadBusyRef.current = false;
        setLoading(false);
        if (studyRefreshQueuedRef.current) {
          studyRefreshQueuedRef.current = false;
          queueMicrotask(() => {
            const owner = studyOwnerRef.current;
            if (owner)
              void startStudyingRef.current({
                sourceId: owner.id,
                intent: "refresh",
              });
          });
        }
      }
    }
  }

  useLayoutEffect(() => {
    startStudyingRef.current = startStudying;
  });

  useEffect(() => {
    const scope = cache.getScope();
    const refresh = () => {
      const owner = studyOwnerRef.current;
      if (!owner?.binding.isCurrent()) return;
      if (studyReadBusyRef.current) {
        studyRefreshQueuedRef.current = true;
        return;
      }
      void startStudyingRef.current({ sourceId: owner.id, intent: "refresh" });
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
        readAbortRef.current?.abort();
        sessionEpochRef.current++;
        retireStudyOwner();
        closeInspector();
        studyReadBusyRef.current = false;
        studyRefreshQueuedRef.current = false;
        setCachedPreview(null);
        setCurrentArticle(null);
        setView(VIEW_STATES.ARTICLE_LIST);
        setLoading(false);
        setLoadError(
          describeMessage(
            "learning:sentenceStudy.errors.articleUnavailableMessage",
          ),
        );
      } else refresh();
    });
    let lastForeground = 0;
    const foreground = () => {
      if (
        document.visibilityState !== "visible" ||
        Date.now() - lastForeground < 30_000
      )
        return;
      lastForeground = Date.now();
      refresh();
    };
    const unsubscribeMutations = subscribeApiMutations((event) => {
      if (
        event.scope === scope &&
        /^\/api\/(?:sentence-study\/(?:record|review-evidence)|vocabulary\/(?:log|mastery))$/.test(
          event.path,
        )
      )
        refresh();
    });
    window.addEventListener("online", foreground);
    document.addEventListener("visibilitychange", foreground);
    return () => {
      unsubscribe();
      unsubscribeMutations();
      window.removeEventListener("online", foreground);
      document.removeEventListener("visibilitychange", foreground);
    };
  }, [cache, closeInspector, retireStudyOwner]);

  // Track word/phrase clicks and delegate to hook
  const handleWordClick = useCallback(
    (
      word: string,
      sentence: string,
      keyWord?: string,
      lookupOrigin?: LookupOrigin,
    ) => {
      const owner = studyOwnerRef.current;
      if (!word || !owner?.binding.isCurrent() || studyHelp.isOpen()) return;
      const index = owner.index;
      const activeView = viewRef.current;
      const current = () =>
        studyOwnerRef.current === owner &&
        owner.binding.isCurrent() &&
        owner.index === index &&
        viewRef.current === activeView &&
        !owner.answering &&
        !owner.pendingAdvance &&
        !studyHelp.isOpen();
      if (
        !current() ||
        (activeView === VIEW_STATES.STUDYING && index !== currentIndex)
      )
        return;
      if (!learningLanguage || !word.trim()) return;
      const { canonicalText: cleanWord, itemType } = identifyLexicalItem(
        word,
        learningLanguage,
      );
      if (cleanWord.length < 2) return;
      const hasMultipleWords = itemType === "phrase";

      // Immediately mark as "difficult"/highlighted for this session
      setSessionDifficultItems((prev) => {
        const next = new Set(prev);
        next.add(cleanWord);
        return next;
      });

      // Track for study metrics

      if (hasMultipleWords) {
        if (!phraseClicks.includes(cleanWord))
          setPhraseClicks((prev) => [...prev, cleanWord]);
      } else {
        if (!wordClicks.includes(cleanWord))
          setWordClicks((prev) => [...prev, cleanWord]);
      }

      // Delegate with an explicit frozen three-sentence study window.
      const sentenceText = sentence || flatSentences[currentIndex]?.text || "";
      if (!currentArticle?.id || !sentenceText) return;

      void (async () => {
        try {
          await sentenceStudyApi.recordReviewEvidence({
            learning_language: learningLanguage,
            content_language: contentLanguage,
            source_id: currentArticle.id,
            content_revision: currentArticle.content_revision,
            sentence_index: currentIndex,
            sentence_text: sentenceText,
            reason: "lookup",
            highlighted_items: [cleanWord],
            difficulty_type: "vocabulary",
          });
          if (!current()) return;
        } catch (error) {
          if (!current()) return;
          const feedback = resolveWebActionFailure(
            error,
            {
              title: t("learning:sentenceStudy.errors.reviewItemNotSavedTitle"),
              message: t(
                "learning:sentenceStudy.errors.reviewItemNotSavedMessage",
              ),
              titleDescriptor: describeMessage(
                "learning:sentenceStudy.errors.reviewItemNotSavedTitle",
              ),
              messageDescriptor: describeMessage(
                "learning:sentenceStudy.errors.reviewItemNotSavedMessage",
              ),
            },
            { operation: "sentence_study.lookup_evidence.save" },
          );
          addToast(formatMessage(feedback.messageDescriptor), "error");
          return;
        }

        sentenceStudyActivity.lookupOpened({
          sourceId: "web:sentence-study",
          resource: {
            type: "article",
            id: currentArticle.id,
            title: currentArticle.title,
          },
          sentenceIndex: currentIndex,
          sentence: sentenceText,
          term: cleanWord,
          keyWord,
        });
        const contextWindow = flatSentences
          .slice(Math.max(0, currentIndex - 1), currentIndex + 2)
          .map((item, offset) => ({
            text: item.text,
            index: Math.max(0, currentIndex - 1) + offset,
          }));
        baseOpenLookup({
          text: word,
          sentence: sentenceText,
          keyWord,
          sceneKind: "sentence_study",
          source: {
            sourceType: getSentenceStudySourceType(currentArticle.id),
            resourceId: currentArticle.id,
            sourceId: `${currentArticle.id}:${currentIndex}`,
            sourceTitle: currentArticle.title || null,
          },
          location: { sentenceIndex: currentIndex },
          contextWindow,
          lookupOrigin,
        });
      })();
    },
    [
      wordClicks,
      phraseClicks,
      baseOpenLookup,
      learningLanguage,
      contentLanguage,
      flatSentences,
      currentIndex,
      currentArticle?.id,
      currentArticle?.title,
      currentArticle?.content_revision,
      addToast,
      formatMessage,
      studyHelp.isOpen,
      t,
    ],
  );

  const handleClear = useCallback(async (): Promise<void> => {
    const owner = studyOwnerRef.current;
    if (
      !currentArticle ||
      !owner?.binding.isCurrent() ||
      viewRef.current !== VIEW_STATES.STUDYING ||
      owner.index !== currentIndex ||
      owner.answering ||
      studyHelp.isOpen()
    )
      return;
    owner.answering = true;
    setProgressError(null);
    try {
      if (!owner.pendingAdvance) {
        const { record, helpMode } = studyHelp.getAnswer();
        const dwellTime = Date.now() - (startTime ?? Date.now());
        const currentSentence = flatSentences[currentIndex];
        if (!learningLanguage) return;
        const saved = await sentenceStudyApi.recordLearning({
          learning_language: learningLanguage,
          content_language: contentLanguage,
          source_type: getSentenceStudySourceType(currentArticle.id),
          source_id: currentArticle.id,
          content_revision: currentArticle.content_revision,
          sentence_index: currentIndex,
          sentence_text: currentSentence?.text,
          ...record,
          word_clicks: wordClicks,
          phrase_clicks: phraseClicks,
          dwell_time_ms: dwellTime,
          word_count:
            currentSentence?.text?.split(/\s+/).filter(Boolean).length || 0,
        });
        if (studyOwnerRef.current !== owner || !owner.binding.isCurrent())
          return;
        // A failed bookmark retries navigation only, not the accepted response.
        owner.pendingAdvance = {
          result: record.initial_response === "unclear" ? "unclear" : "clear",
          progress: saved?.progress,
        };
        publishSentenceStudyObservation({
          type: "response_recorded",
          response: "got_it",
          initialResponse:
            record.initial_response === "unclear" ? "unclear" : "clear",
          helpMode,
        });
      }
      const accepted = owner.pendingAdvance;
      await advanceToNextRef.current(accepted.result, accepted.progress);
    } catch (error) {
      if (studyOwnerRef.current !== owner || !owner.binding.isCurrent()) return;
      progressRetryRef.current = () => handleClear();
      showStudyProgressFailure(error);
    } finally {
      owner.answering = false;
    }
  }, [
    currentArticle,
    learningLanguage,
    contentLanguage,
    currentIndex,
    wordClicks,
    phraseClicks,
    startTime,
    flatSentences,
    publishSentenceStudyObservation,
    showStudyProgressFailure,
    studyHelp.getAnswer,
    studyHelp.isOpen,
  ]);

  const handleUnclear = () => {
    const owner = studyOwnerRef.current;
    const sentence = flatSentences[currentIndex]?.text;
    if (!currentArticle || !owner || !sentence || selectedWord) return;
    studyHelp.open(
      {
        key: `${studySessionId}:${currentIndex}`,
        text: sentence,
        contentLanguage,
        sourceId: currentArticle.id,
        sourceType: owner.sourceType,
        revision: currentArticle.content_revision,
        sentenceIndex: currentIndex,
        previousSentence: flatSentences[currentIndex - 1]?.text,
        nextSentence: flatSentences[currentIndex + 1]?.text,
      },
      () =>
        studyOwnerRef.current === owner &&
        owner.binding.isCurrent() &&
        owner.index === currentIndex &&
        viewRef.current === VIEW_STATES.STUDYING &&
        !owner.answering &&
        !owner.pendingAdvance,
      [...wordClicks, ...phraseClicks],
      (error) => {
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "learning:sentenceStudy.errors.reviewItemNotSavedTitle",
            ),
            messageDescriptor: describeMessage(
              "learning:sentenceStudy.errors.reviewItemNotSavedMessage",
            ),
          },
          { operation: "sentence_study.unclear_evidence.save" },
        );
        addToast(formatMessage(feedback.messageDescriptor), "error");
      },
    );
  };

  async function advanceToNext(
    result: "clear" | "unclear",
    savedProgress?: ProgressState,
  ) {
    const owner = studyOwnerRef.current;
    if (!currentArticle || !owner?.binding.isCurrent()) return;

    await saveStudyBookmark(
      owner,
      Math.min(currentIndex + 1, flatSentences.length - 1),
    );
    if (studyOwnerRef.current !== owner || !owner.binding.isCurrent()) return;

    const updateProgress = (prev: ProgressState): ProgressState =>
      savedProgress ?? {
        ...prev,
        studied_count: prev.studied_count + 1,
        current_index: (prev.current_index || 0) + 1,
        clear_count:
          result === "clear" ? (prev.clear_count || 0) + 1 : prev.clear_count,
        unclear_count:
          result === "unclear"
            ? (prev.unclear_count || 0) + 1
            : prev.unclear_count,
      };

    studyHelp.reset();
    closeInspector();
    if (currentIndex < flatSentences.length - 1) {
      owner.index = currentIndex + 1;
      setCurrentIndex((prev) => prev + 1);
      setWordClicks([]);
      setPhraseClicks([]);
      setStartTime(Date.now());
      setIsStudyContextVisible(false);
      setProgress(updateProgress);
      publishSentenceStudyObservation({
        type: "item_advanced",
        toSentenceIndex: currentIndex + 1,
        reason: "got_it",
        completed: false,
      });
    } else {
      // Completion belongs to the successful answer, not to this secondary read.
      setProgress(updateProgress);
      viewRef.current = VIEW_STATES.COMPLETED;
      setView(VIEW_STATES.COMPLETED);
      void loadCompletion({
        learningLanguage,
        sourceId: currentArticle.id,
        totalSentences: flatSentences.length,
        isCurrent: owner.binding.isCurrent,
        onDenied: (status) => {
          void cache.invalidateScope(
            owner.binding.scope,
            ["reading-core"],
            status === 401
              ? "unauthorized"
              : status === 403
                ? "forbidden"
                : "not-found",
          );
        },
      });
      publishSentenceStudyObservation({
        type: "item_advanced",
        reason: "got_it",
        completed: true,
      });
      if (completedStudySessionRef.current !== studySessionIdRef.current) {
        completedStudySessionRef.current = studySessionIdRef.current;
        publishSentenceStudyObservation({
          type: "session_completed",
          studiedCount:
            savedProgress?.studied_count ?? progress.studied_count + 1,
        });
      }
    }
    owner.pendingAdvance = null;
    progressRetryRef.current = null;
    setProgressError(null);
  }

  useLayoutEffect(() => {
    advanceToNextRef.current = advanceToNext;
  });

  const handleBack = useCallback(async () => {
    readAbortRef.current?.abort();
    studyTargetRef.current = null;
    studyRefreshQueuedRef.current = false;
    setCachedPreview(null);
    const exitEpoch = nextSessionEpoch();
    if (view === VIEW_STATES.STUDYING || view === VIEW_STATES.COMPLETED) {
      const shouldPublishExit =
        view === VIEW_STATES.STUDYING &&
        completedStudySessionRef.current !== studySessionIdRef.current &&
        exitedStudySessionRef.current !== studySessionIdRef.current;
      if (shouldPublishExit) {
        exitedStudySessionRef.current = studySessionIdRef.current;
      }
      retireStudyOwner();
      if (shouldPublishExit) {
        publishSentenceStudyObservation({
          type: "session_exited",
          studiedCount: progress.studied_count,
          reason: "manual_exit",
        });
      }
      setView(VIEW_STATES.ARTICLE_LIST);
      setCurrentArticle(null);
      setCurrentIndex(0);
      // Refresh article status to update completed status
      if (selectedBook?.id || selectedBook?.filename) {
        const bookId = selectedBook.id || selectedBook.filename || "";
        await refreshArticleList(bookId, exitEpoch);
      }
    } else if (view === VIEW_STATES.ARTICLE_LIST) {
      navigateBackOr(navigate);
    } else {
      navigateBackOr(navigate);
    }
  }, [
    view,
    navigate,
    selectedBook,
    refreshArticleList,
    nextSessionEpoch,
    retireStudyOwner,
    progress.studied_count,
    publishSentenceStudyObservation,
  ]);

  const handleUndo = useCallback(async (): Promise<void> => {
    const owner = studyOwnerRef.current;
    if (
      !owner?.binding.isCurrent() ||
      currentIndex <= 0 ||
      owner.index !== currentIndex ||
      owner.answering ||
      owner.pendingAdvance ||
      studyHelp.isOpen()
    )
      return;
    owner.answering = true;
    setProgressError(null);
    try {
      const toSentenceIndex = currentIndex - 1;
      await saveStudyBookmark(owner, toSentenceIndex);
      if (studyOwnerRef.current !== owner || !owner.binding.isCurrent()) return;
      owner.index = toSentenceIndex;
      setCurrentIndex(toSentenceIndex);
      setWordClicks([]);
      setPhraseClicks([]);
      setStartTime(Date.now());
      studyHelp.reset();
      closeInspector();
      setIsStudyContextVisible(false);
      progressRetryRef.current = null;
      publishSentenceStudyObservation({
        type: "item_revisited",
        toSentenceIndex,
        reason: "undo",
      });
    } catch (error) {
      if (studyOwnerRef.current !== owner || !owner.binding.isCurrent()) return;
      progressRetryRef.current = () => handleUndo();
      showStudyProgressFailure(error);
    } finally {
      owner.answering = false;
    }
  }, [
    currentIndex,
    publishSentenceStudyObservation,
    saveStudyBookmark,
    showStudyProgressFailure,
    studyHelp.isOpen,
    studyHelp.reset,
    closeInspector,
  ]);

  const handleStudyContextVisibilityChanged = useCallback(
    (visible: boolean) => {
      setIsStudyContextVisible(visible);
      if (visible) {
        publishSentenceStudyObservation({ type: "context_revealed" });
      }
    },
    [publishSentenceStudyObservation],
  );

  const handleMarkAsKnown = useCallback(
    async (word: string) => {
      const owner = studyOwnerRef.current;
      if (!learningLanguage || !owner?.binding.isCurrent()) return false;
      // Update the sentence highlight while the lookup remains open.
      const lowerWord = canonicalizeText(word, learningLanguage);

      setSessionDifficultItems((prev) => {
        const next = new Set(prev);
        next.delete(lowerWord);
        next.delete(word);
        return next;
      });

      setSessionKnownWords((prev) => {
        const next = new Set(prev);
        next.add(lowerWord);
        next.add(word);
        return next;
      });

      try {
        await sentenceStudyApi.markWordAsMastered(word, learningLanguage);
        if (studyOwnerRef.current !== owner || !owner.binding.isCurrent())
          return false;
        recordLookupInteraction({
          type: "vocabulary_mastery_changed",
          mastered: true,
        });
        addToast(
          t("learning:sentenceStudy.success.markedKnown", { word }),
          "success",
        );
        return true;
      } catch (e) {
        if (studyOwnerRef.current !== owner || !owner.binding.isCurrent())
          return false;
        setSessionKnownWords((prev) => {
          const next = new Set(prev);
          next.delete(lowerWord);
          next.delete(word);
          return next;
        });
        setSessionDifficultItems((prev) => new Set(prev).add(lowerWord));
        const feedback = resolveWebActionFailure(
          e,
          {
            title: t("learning:sentenceStudy.errors.statusNotSavedTitle"),
            message: t("learning:sentenceStudy.errors.statusNotSavedMessage"),
            titleDescriptor: describeMessage(
              "learning:sentenceStudy.errors.statusNotSavedTitle",
            ),
            messageDescriptor: describeMessage(
              "learning:sentenceStudy.errors.statusNotSavedMessage",
            ),
          },
          { operation: "sentence_study.word.mark_known" },
        );
        addToast(formatMessage(feedback.messageDescriptor), "error");
        return false;
      }
    },
    [addToast, formatMessage, learningLanguage, recordLookupInteraction, t],
  );

  const addLookupTermToReview = useCallback(
    async (word: string) => {
      const owner = studyOwnerRef.current;
      if (!learningLanguage || !owner?.binding.isCurrent()) return false;
      await addToReview(word);
      if (studyOwnerRef.current !== owner || !owner.binding.isCurrent())
        return false;
      setSessionKnownWords((prev) => {
        const next = new Set(prev);
        next.delete(word);
        next.delete(canonicalizeText(word, learningLanguage));
        return next;
      });
      return true;
    },
    [addToReview, learningLanguage],
  );

  const retryLoad = () => {
    if (studyTargetRef.current) {
      return startStudying(studyTargetRef.current, { forcePreparation: true });
    }
    setLoading(true);
    initialLoadDoneRef.current = false;
    setInitialReloadVersion((version) => version + 1);
  };

  // === Render ===
  const renderView = () => {
    if (cachedPreview)
      return (
        <ReadingEntryState
          error={loadError}
          onRetry={retryLoad}
          onBack={() => {
            void handleBack();
          }}
        />
      );
    const directoryView =
      view === VIEW_STATES.BOOK_SHELF || view === VIEW_STATES.ARTICLE_LIST;
    if (
      directoryView &&
      settings.desktopRuntimeMode !== "local-only" &&
      catalog.failure instanceof LocalDataError &&
      catalog.failure.code === "restricted"
    ) {
      return (
        <ReadingEntryState
          error={
            loading
              ? null
              : describeMessage(
                  "learning:sentenceStudy.errors.unavailableMessage",
                )
          }
          onRetry={retryLoad}
          onBack={() => {
            void handleBack();
          }}
        />
      );
    }
    if (
      directoryView &&
      !loading &&
      !loadError &&
      catalog.data?.items.length === 0 &&
      !resolveSentenceStudyBootstrapTarget(window.location.search)
        .preferredBookId
    ) {
      return (
        <BookShelfView books={[]} loading={false} onSelectBook={selectBook} />
      );
    }
    switch (view) {
      case VIEW_STATES.BOOK_SHELF:
        if (loadError) {
          return (
            <ReadingEntryState
              error={loadError}
              onRetry={retryLoad}
              onBack={() => {
                void handleBack();
              }}
            />
          );
        }
        return (
          <BookShelfView
            books={displayedBooks}
            loading={loading}
            onSelectBook={selectBook}
          />
        );
      case VIEW_STATES.ARTICLE_LIST:
        if (articles.length === 0 && (loading || loadError)) {
          return (
            <ReadingEntryState
              error={loadError}
              onRetry={() => {
                if (studyTargetRef.current) return retryLoad();
                const bookId = selectedBook?.id || selectedBook?.filename;
                if (bookId) return refreshArticleList(bookId);
              }}
              onBack={() => {
                void handleBack();
              }}
            />
          );
        }
        return (
          <ArticleListView
            selectedBook={selectedBook}
            articles={articles}
            loading={loading && articles.length === 0}
            onBack={handleBack}
            onSelectArticle={(sourceId) =>
              void startStudying({ sourceId, intent: "open" })
            }
            books={displayedBooks}
            onSelectBook={selectBook}
          />
        );
      case VIEW_STATES.COMPLETED:
        if (completion.status !== "ready")
          return (
            <div className="flex h-safe-viewport-titlebar flex-col items-center justify-center gap-4 bg-surface-canvas p-6 text-text-primary">
              <h1>{t("learning:sentenceStudy.completed.headline")}</h1>
              <p role="status">
                {completion.status === "error"
                  ? t("learning:sentenceStudy.errors.summaryUnavailableMessage")
                  : t("common:status.loading")}
              </p>
              {completion.status === "error" && (
                <button
                  type="button"
                  onClick={() => {
                    void retryCompletion();
                  }}
                  className="rounded bg-action-primary-bg px-4 py-2 text-action-primary-fg"
                >
                  {t("common:actions.retry")}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  void handleBack();
                }}
              >
                {t("learning:sentenceStudy.completed.back")}
              </button>
            </div>
          );
        return (
          <CompletedView
            article={currentArticle}
            contentLanguage={contentLanguage}
            sentences={currentArticle?.sentences || []}
            studyHighlights={completion.data}
            progress={completion.data}
            onBack={handleBack}
            onWordClick={handleWordClick}
            onAssistanceRequested={(sentenceIndex, stage, trigger) => {
              publishSentenceStudyObservation(
                {
                  type: "assistance_requested",
                  stage,
                  reason: trigger,
                },
                sentenceIndex,
              );
            }}
          />
        );
      case VIEW_STATES.STUDYING:
      default:
        return (
          <StudyingView
            currentSentence={flatSentences[currentIndex]}
            prevSentence={
              currentIndex > 0 ? flatSentences[currentIndex - 1] : null
            }
            currentIndex={currentIndex}
            totalSentences={flatSentences.length}
            analyticsSourceId={currentArticle?.id}
            highlightSet={currentArticle?.highlightSet}
            globalDifficultWords={globalDifficultWords}
            globalDifficultPhrases={globalDifficultPhrases}
            wordbookPhraseSet={highlightState.wordbookPhraseSet}
            knownWords={effectiveKnownWords}
            collocations={collocations}
            wordClicks={wordClicks}
            sentenceContainerRef={sentenceContainerRef}
            onBack={handleBack}
            onWordClick={handleWordClick}
            onClear={handleClear}
            onUnclear={handleUnclear}
            onUndo={handleUndo}
            contextVisible={isStudyContextVisible}
            onContextVisibilityChanged={handleStudyContextVisibilityChanged}
          />
        );
    }
  };

  const progressNotice = view === VIEW_STATES.STUDYING ? progressError : null;
  const loadNotice =
    !cachedPreview &&
    view !== VIEW_STATES.BOOK_SHELF &&
    (view !== VIEW_STATES.ARTICLE_LIST || articles.length > 0)
      ? loadError
      : null;
  const recoveryNoticeClass =
    "pointer-events-auto flex w-fit max-w-full items-center gap-2 rounded-3xl border border-border-default bg-surface-raised ps-4 pe-1 py-1 text-sm shadow-soft";
  const retryLabel = t("learning:sentenceStudy.actions.tryAgain");

  return (
    <>
      <ReadingTextContext.Provider value={readingText}>
        {renderView()}
      </ReadingTextContext.Provider>

      {progressNotice || loadNotice ? (
        <div className="pointer-events-none fixed inset-x-4 top-[calc(var(--noquitlingo-titlebar-height,0px)+5rem)] z-[70] mx-auto flex max-w-xl flex-col items-center gap-2">
          {progressNotice ? (
            <div role="alert" className={recoveryNoticeClass}>
              <span className="min-w-0 text-text-primary [overflow-wrap:anywhere] [text-wrap:pretty]">
                {formatMessage(progressNotice)}
              </span>
              <RetryIconButton
                label={retryLabel}
                description={formatMessage(progressNotice)}
                onClick={() => void progressRetryRef.current?.()}
              />
            </div>
          ) : null}
          {loadNotice ? (
            <div role="alert" className={recoveryNoticeClass}>
              <span className="min-w-0 text-text-primary [overflow-wrap:anywhere] [text-wrap:pretty]">
                {formatMessage(loadNotice)}
              </span>
              <RetryIconButton
                label={retryLabel}
                description={formatMessage(loadNotice)}
                onClick={retryLoad}
              />
              <button
                type="button"
                onClick={() => setLoadError(null)}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-text-muted hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                aria-label={t("learning:sentenceStudy.actions.dismiss")}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {studyHelp.popup && !help.hideForPermission && (
        <WordInspector
          sentence={studyHelp.popup.target.text}
          sentenceHelp={help}
          onClose={studyHelp.close}
        />
      )}
      {selectedWord && !studyHelp.popup && (
        <WordInspector
          selectedWord={selectedWord}
          inspectorData={inspectorData}
          isInspecting={isInspecting}
          onRetryDictionary={retryDictionary}
          onClose={closeInspector}
          autoPronounce={settings.autoPronounce}
          onLookupInteraction={recordLookupInteraction}
          onMarkAsKnown={handleMarkAsKnown}
          onAddToReview={addLookupTermToReview}
          onLookupTerm={(term, origin) =>
            handleWordClick(
              term,
              flatSentences[currentIndex]?.text || "",
              term,
              origin,
            )
          }
          currentSentenceContext={flatSentences[currentIndex]?.text || null}
          contextExplanation={contextExplanation}
          isExplaining={isExplaining}
          onExplainStyle={changeExplainStyle}
          currentStyle={explainStyle}
          contextualLookupSessionKey={contextualLookupSession?.key}
          conversation={contextualLookupSession ? conversation : undefined}
        />
      )}
    </>
  );
};

export default SentenceStudy;
