/**
 * SentenceStudy - Adaptive Sentence Learning Mode (ASL)
 *
 * Refactored: Orchestrates view components and manages shared state.
 * Views are in ./views/, API calls in ./api.ts, constants in ./constants.js
 */
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import React, {
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo,
} from "react";
import type { Collocation } from "../content/types";
import { useNavigate } from "react-router-dom";

// Local imports
import sentenceStudyApi, {
  getSentenceStudyItemId,
  getSentenceStudySourceType,
} from "./api";
import { VIEW_STATES, extractSentencesFromBlocks } from "./constants";
import WordInspector from "../reading/WordInspector";
import {
  getSentenceStudySentenceCount,
  isSentenceStudyCapableArticle,
  isSentenceStudyCapableBundle,
  type LookupOrigin,
} from "@lumoralingo/shared";
import { useGlobalState } from "../../context/GlobalContext";
import { useWordExplainer } from "../../hooks/useWordExplainer";
import { useHighlightState } from "../../hooks/useHighlightState";
import { parseJSONSSEStream } from "../../utils/sseParser";
import { useToast } from "../../components/ui/Toast";
import { navigateBackOr } from "../../utils/navigation";
import { resolveSentenceStudyBootstrapTarget } from "./bootstrap";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";
import { extractCustomWordbookHighlights } from "../../utils/customWordbook";
import { TtsPlaybackSession } from "../../utils/ttsAudio";
import {
  getLocalDateString,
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
} from "@lumoralingo/shared/current-activity";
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
  title: string;
  full_text?: string;
  sentence_count?: number;
  sentences?: Array<string | SentenceObj>;
  blocks?: ArticleBlock[];
  metadata?: { capabilities?: { supports_sentence_study?: boolean } };
  highlightSet?: Set<string>;
}

interface ProgressState {
  studied_count: number;
  clear_count: number;
  unclear_count: number;
  current_index: number;
}

interface StudyHighlights {
  word_clicks: string[];
  phrase_clicks: string[];
  unclear_sentences: Array<{ sentence_index: number; unclear_choice?: string }>;
  studied_count?: number;
  clear_count?: number;
}

interface LastSession {
  source_id?: string;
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
  const navigate = useNavigate();
  const { t, formatMessage } = useI18n();

  // View state
  const [view, setView] = useState(VIEW_STATES.BOOK_SHELF);
  const [books, setBooks] = useState<BookItem[]>([]);
  const [selectedBook, setSelectedBook] = useState<BookItem | null>(null);
  const [articles, setArticles] = useState<ArticleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<MessageDescriptor | null>(null);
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
  // showDiagnose is removed in favor of 4-stage flow
  const [simplifiedText, setSimplifiedText] = useState<string | null>(null);
  const [simplificationError, setSimplificationError] =
    useState<MessageDescriptor | null>(null);
  const [simplifyingType, setSimplifyingType] = useState<string | null>(null);
  const [simplifyStage, setSimplifyStage] = useState(1);
  const [isSimplifying, setIsSimplifying] = useState(false);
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
  const [studyHighlights, setStudyHighlights] = useState<StudyHighlights>({
    word_clicks: [],
    phrase_clicks: [],
    unclear_sentences: [],
  });

  const {
    selectedWord,
    inspectorData,
    isInspecting,
    contextExplanation,
    isExplaining,
    explainStyle,
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    generateImage,
    contextualLookupSession,
    conversation,
    openLookup: baseOpenLookup,
    closeInspector,
    changeExplainStyle,
    setExtraContext,
    recordLookupInteraction,
    addToReview,
  } = useWordExplainer();

  // Collocations
  const [collocations, setCollocations] = useState<Collocation[]>([]);

  const {
    state: { settings },
  } = useGlobalState();
  const highlightState = useHighlightState();

  const activeWordbookSet = highlightState.wordbookWordSet;
  const globalDifficultWords = useMemo(() => {
    const next = new Set(highlightState.studyWordSet);
    sessionDifficultItems.forEach((item) => {
      if (!item.includes(" ")) next.add(item);
    });
    sessionKnownWords.forEach((item) => next.delete(item));
    return next;
  }, [highlightState.studyWordSet, sessionDifficultItems, sessionKnownWords]);
  const globalDifficultPhrases = useMemo(() => {
    const next = new Set(highlightState.studyPhraseSet);
    sessionDifficultItems.forEach((item) => {
      if (item.includes(" ")) next.add(item);
    });
    sessionKnownWords.forEach((item) => next.delete(item));
    return next;
  }, [highlightState.studyPhraseSet, sessionDifficultItems, sessionKnownWords]);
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
  const ttsSessionRef = useRef(new TtsPlaybackSession());
  const studySessionIdRef = useRef(createSentenceStudySessionId());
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
  const activityPendingMsRef = useRef(0);
  const currentIndexRef = useRef(0);
  const currentArticleIdRef = useRef<string | null>(null);
  const viewRef = useRef(view);
  const initialLoadDoneRef = useRef(false);
  const isUnmountedRef = useRef(false);
  const sessionEpochRef = useRef(0);
  const simplifyEpochRef = useRef(0);
  const collocationEpochRef = useRef(0);
  const simplifyAbortRef = useRef<AbortController | null>(null);
  const startStudyingRef = useRef<(sourceId: string) => Promise<void>>(
    async () => {},
  );
  const advanceToNextRef = useRef<
    (
      result: "clear" | "unclear",
      reason: "clear" | "got_it" | "max_stage",
    ) => Promise<void>
  >(async () => {});

  const cancelSimplifyRequest = useCallback(() => {
    simplifyAbortRef.current?.abort();
    simplifyAbortRef.current = null;
  }, []);

  useEffect(() => {
    currentIndexRef.current = currentIndex;
  }, [currentIndex]);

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

    const sourceId = currentArticleIdRef.current;
    if (!sourceId) return;

    try {
      await sentenceStudyApi.putContentProgress(
        sourceId,
        currentIndexRef.current,
      );
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "sentence_study.progress.sync",
        severity: "warning",
      });
    }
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
      !currentArticleIdRef.current
    ) {
      activityLastMarkRef.current = null;
      return;
    }

    const now = Date.now();
    if (activityLastMarkRef.current === null) {
      activityLastMarkRef.current = now;
      return;
    }

    activityPendingMsRef.current += Math.max(
      0,
      now - activityLastMarkRef.current,
    );
    activityLastMarkRef.current = now;
  }, []);

  const flushStudyActivity = useCallback(async () => {
    recordStudyActivity();
    const sourceId = currentArticleIdRef.current;
    const seconds = Math.floor(activityPendingMsRef.current / 1000);
    if (!sourceId || seconds <= 0) return;

    const deltaSeconds = Math.min(seconds, 300);
    try {
      await sentenceStudyApi.postContentActivity(
        sourceId,
        getLocalDateString(),
        deltaSeconds,
      );
      activityPendingMsRef.current = Math.max(
        0,
        activityPendingMsRef.current - deltaSeconds * 1000,
      );
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "sentence_study.activity.sync",
        severity: "warning",
      });
    }
  }, [recordStudyActivity]);

  const nextSessionEpoch = useCallback(() => {
    sessionEpochRef.current += 1;
    return sessionEpochRef.current;
  }, []);

  const nextSimplifyEpoch = useCallback(() => {
    simplifyEpochRef.current += 1;
    cancelSimplifyRequest();
    return simplifyEpochRef.current;
  }, [cancelSimplifyRequest]);

  // Compute flat sentence list from blocks
  const flatSentences = useMemo(() => {
    if (!currentArticle?.blocks?.length) return [];
    return extractSentencesFromBlocks(currentArticle.blocks) as FlatSentence[];
  }, [currentArticle]);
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
      trackEvent(
        buildSentenceStudyObservationAnalyticsEvent(
          observation,
          getActivityPlatform(),
        ),
      );
    },
    [currentArticle, currentIndex, flatSentences.length],
  );
  const sentenceStudyActivityContribution = useMemo(
    () =>
      currentArticle?.id && flatSentences.length > 0
        ? createFocusedSentenceActivityContribution({
            id: "web:sentence-study",
            platform: getActivityPlatform(),
            kind: "sentence_study",
            title: currentArticle.title,
            priority: 50,
            resource: {
              type: "article",
              id: currentArticle.id,
              title: currentArticle.title,
            },
            sentences: flatSentences.map((sentence, index) => ({
              index,
              text: sentence.text,
            })),
            currentSentenceIndex: currentIndex,
            contextVisible: isStudyContextVisible,
            session: {
              id: studySessionIdRef.current,
              current: currentIndex + 1,
              total: flatSentences.length,
              completed: progress.studied_count,
              mode: view,
            },
            help: {
              active: Boolean(
                simplifyingType || simplifiedText || isSimplifying,
              ),
              stage: simplifyStage,
              kind: simplifyingType || undefined,
              loading: isSimplifying,
            },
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
      currentArticle,
      currentIndex,
      flatSentences,
      isSimplifying,
      isStudyContextVisible,
      progress.studied_count,
      selectedWord,
      simplifiedText,
      simplifyStage,
      simplifyingType,
      view,
    ],
  );
  const sentenceStudyActivitySignature = useMemo(
    () =>
      [
        currentArticle?.id || "",
        currentIndex,
        selectedWord || "",
        flatSentences.length,
        progress.studied_count,
        view,
        simplifyingType || "",
        simplifyStage,
        isSimplifying ? "loading-help" : "",
        isStudyContextVisible ? "context-visible" : "",
      ].join(":"),
    [
      currentArticle?.id,
      currentIndex,
      flatSentences.length,
      isSimplifying,
      isStudyContextVisible,
      progress.studied_count,
      selectedWord,
      simplifyStage,
      simplifyingType,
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

  // === Helper: Sort articles by recent activity (status already in API response) ===
  const sortArticlesByActivity = useCallback((articlesList: ArticleItem[]) => {
    return [...articlesList].sort((a, b) => {
      const timeA = getUnifiedArticleActivityTimestamp(a);
      const timeB = getUnifiedArticleActivityTimestamp(b);
      return timeB - timeA;
    });
  }, []);

  const fetchStatusAndSort = useCallback(
    async (bookId: string) => {
      const data = await sentenceStudyApi.getArticles(bookId);
      const refreshed = ((data.units || []) as ArticleItem[]).filter(
        isSentenceStudyCapableArticle,
      );
      return sortArticlesByActivity(refreshed);
    },
    [sortArticlesByActivity],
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

  // === Initial Load ===
  useEffect(() => {
    if (initialLoadDoneRef.current) {
      return;
    }
    initialLoadDoneRef.current = true;

    const load = async () => {
      setLoadError(null);
      try {
        const {
          sourceId: urlSourceId,
          preferredBookId,
          sentenceIndex,
        } = resolveSentenceStudyBootstrapTarget(window.location.search);

        const [booksData, lastSession] = (await Promise.all([
          sentenceStudyApi.getBooks(),
          sentenceStudyApi.getLastSession(),
        ])) as [{ items?: BookItem[] }, LastSession | null];

        const booksList = (booksData.items || []) as BookItem[];
        setBooks(booksList);

        if (preferredBookId && !urlSourceId) {
          const selected = booksList.find(
            (book) =>
              book.id === preferredBookId || book.filename === preferredBookId,
          );
          setSelectedBook(
            selected || {
              id: preferredBookId,
              title: preferredBookId,
              size_bytes: 0,
            },
          );
          const selectedBookId =
            selected?.id || selected?.filename || preferredBookId;
          const selectedArticles =
            await sentenceStudyApi.getArticles(selectedBookId);
          const filtered = (
            (selectedArticles.units || []) as ArticleItem[]
          ).filter(isSentenceStudyCapableArticle);
          const sorted = sortArticlesByActivity(filtered);
          setArticles(sorted);
          setView(VIEW_STATES.ARTICLE_LIST);
          return;
        }

        // Auto-select first book if available and no URL params
        if (
          !urlSourceId &&
          booksList.length > 0 &&
          (!preferredBookId ||
            !booksList.some(
              (book) =>
                book.id === preferredBookId ||
                book.filename === preferredBookId,
            ))
        ) {
          // We need to call selectBook, but we're inside useEffect.
          // We can set selectedBook directly and load articles, OR just call selectBook logic.
          const defaultBook = booksList[0];
          setSelectedBook(defaultBook);
          // Load articles for default book immediately
          const defaultBookId = defaultBook.id || defaultBook.filename || "";
          const articlesData =
            await sentenceStudyApi.getArticles(defaultBookId);
          const filtered = ((articlesData.units || []) as ArticleItem[]).filter(
            isSentenceStudyCapableArticle,
          );
          const sorted = sortArticlesByActivity(filtered);
          setArticles(sorted);
          setView(VIEW_STATES.ARTICLE_LIST);
        }

        // URL parameter navigation
        if (urlSourceId) {
          const itemId = getSentenceStudyItemId(urlSourceId);
          if (itemId) {
            const book = booksList.find(
              (b) => b.id === itemId || b.filename === itemId,
            );
            setSelectedBook(
              book || { id: itemId, title: itemId, size_bytes: 0 },
            );

            const articlesData = await sentenceStudyApi.getArticles(itemId);
            const filtered = (
              (articlesData.units || []) as ArticleItem[]
            ).filter(isSentenceStudyCapableArticle);
            const sorted = sortArticlesByActivity(filtered);
            setArticles(sorted);

            await startStudyingRef.current(urlSourceId);

            if (sentenceIndex !== null) {
              setCurrentIndex(sentenceIndex);
            }
            return;
          }
        }

        // Restore last session
        if (lastSession?.source_id) {
          const itemId = getSentenceStudyItemId(lastSession.source_id);
          if (itemId) {
            const book = booksList.find(
              (b) => b.id === itemId || b.filename === itemId,
            );
            setSelectedBook(
              book || { id: itemId, title: itemId, size_bytes: 0 },
            );

            const articlesData = await sentenceStudyApi.getArticles(itemId);
            const filtered = (
              (articlesData.units || []) as ArticleItem[]
            ).filter(isSentenceStudyCapableArticle);
            const sorted = sortArticlesByActivity(filtered);
            setArticles(sorted);

            if (sorted.find((a) => a.source_id === lastSession.source_id)) {
              await startStudyingRef.current(lastSession.source_id);
            } else {
              setView(VIEW_STATES.ARTICLE_LIST);
            }
          }
        }
      } catch (e) {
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
        setLoading(false);
      }
    };
    void load();
  }, [initialReloadVersion, sortArticlesByActivity, t]);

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
    isUnmountedRef.current = false;
    return () => {
      isUnmountedRef.current = true;
      if (contentProgressTimerRef.current) {
        clearTimeout(contentProgressTimerRef.current);
        contentProgressTimerRef.current = null;
      }
      if (activityTimerRef.current) {
        clearInterval(activityTimerRef.current);
        activityTimerRef.current = null;
      }
      void flushContentProgress();
      void flushStudyActivity();
      sessionEpochRef.current += 1;
      simplifyEpochRef.current += 1;
      collocationEpochRef.current += 1;
      cancelSimplifyRequest();
    };
  }, [cancelSimplifyRequest, flushContentProgress, flushStudyActivity]);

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
    const currentSentenceText = flatSentences[currentIndex]?.text;
    if (!currentSentenceText || view !== VIEW_STATES.STUDYING) {
      setCollocations([]);
      return;
    }

    const collocationEpoch = ++collocationEpochRef.current;

    setCollocations([]);

    const fetchCollocations = async () => {
      try {
        const data = (await sentenceStudyApi.detectCollocations(
          currentSentenceText,
        )) as CollocationResponse;
        if (
          !isUnmountedRef.current &&
          collocationEpoch === collocationEpochRef.current
        ) {
          setCollocations(data.collocations || []);
        }
      } catch (e) {
        reportWebActionFailure(e, {
          operation: "sentence_study.collocations.detect",
          severity: "warning",
        });
        if (
          !isUnmountedRef.current &&
          collocationEpoch === collocationEpochRef.current
        ) {
          setCollocations([]);
        }
      }
    };

    fetchCollocations();

    // Prefetch upcoming
    const upcoming = flatSentences
      .slice(currentIndex + 1, currentIndex + 4)
      .map((s) => s?.text)
      .filter((text): text is string => Boolean(text));
    if (upcoming.length > 0) sentenceStudyApi.prefetchCollocations(upcoming);

    return () => {
      if (collocationEpoch === collocationEpochRef.current) {
        collocationEpochRef.current += 1;
      }
    };
  }, [currentIndex, view, flatSentences]);

  const playAudio = useCallback(
    (text: string) => {
      if (!text) return;
      ttsSessionRef.current!.play(text).catch((error) => {
        if (error instanceof Error && error.name === "AbortError") return;
        const feedback = resolveWebActionFailure(
          error,
          {
            title: t("learning:sentenceStudy.errors.audioUnavailableTitle"),
            message: t("learning:sentenceStudy.errors.audioUnavailableMessage"),
            titleDescriptor: describeMessage(
              "learning:sentenceStudy.errors.audioUnavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "learning:sentenceStudy.errors.audioUnavailableMessage",
            ),
          },
          { operation: "sentence_study.pronunciation.play" },
        );
        addToast(formatMessage(feedback.messageDescriptor), "error");
      });
    },
    [addToast, formatMessage, t],
  );

  useEffect(() => {
    const ttsSession = ttsSessionRef.current;
    return () => {
      ttsSession.stop();
    };
  }, []);

  async function startStudying(sourceId: string) {
    const sessionEpoch = nextSessionEpoch();
    setLoading(true);
    setLoadError(null);
    setSimplificationError(null);

    try {
      const [article, progressData, contentProgress] = (await Promise.all([
        sentenceStudyApi.getArticle(sourceId),
        sentenceStudyApi.getProgress(sourceId),
        sentenceStudyApi.getContentProgress(sourceId).catch(() => null),
      ])) as [
        CurrentArticle,
        ProgressState,
        SentenceStudyContentProgress | null,
      ];

      if (isUnmountedRef.current || sessionEpoch !== sessionEpochRef.current) {
        return;
      }

      const totalSentences = getSentenceStudySentenceCount(article);
      if (!isSentenceStudyCapableBundle(article)) {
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

      article.highlightSet = buildHighlightSetForArticle(article);
      studySessionIdRef.current = createSentenceStudySessionId();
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
      setSimplifiedText(null);
      setSimplificationError(null);

      const initialIndex = resolveSentenceStudyInitialIndex({
        totalSentences,
        learningProgressIndex: progressData.current_index ?? 0,
        contentProgress,
      });
      const hasSentenceContentAnchor =
        contentProgress?.anchor?.kind === "sentence";
      const isLearningHistoryComplete =
        (progressData.current_index ?? 0) >= totalSentences &&
        totalSentences > 0;
      const isContentProgressComplete =
        hasSentenceContentAnchor && initialIndex >= totalSentences - 1;

      if (
        (!hasSentenceContentAnchor && isLearningHistoryComplete) ||
        (isContentProgressComplete && isLearningHistoryComplete)
      ) {
        const highlights = (await sentenceStudyApi.getStudyHighlights(
          sourceId,
          totalSentences,
        )) as StudyHighlights;
        setStudyHighlights(highlights);
        setCurrentIndex(0);
        setView(VIEW_STATES.COMPLETED);
        return;
      }

      setCurrentIndex(initialIndex);
      setStartTime(Date.now());
      setView(VIEW_STATES.STUDYING);
    } catch (e) {
      if (
        e instanceof Error &&
        e.name === "AbortError" &&
        sessionEpoch !== sessionEpochRef.current
      ) {
        return;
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
      setCurrentArticle(null);
      setView(VIEW_STATES.ARTICLE_LIST);
      addToast(formatMessage(feedback.messageDescriptor), "error");
    } finally {
      if (sessionEpoch === sessionEpochRef.current && !isUnmountedRef.current) {
        setLoading(false);
      }
    }
  }

  startStudyingRef.current = startStudying;

  // Track word/phrase clicks and delegate to hook
  const handleWordClick = useCallback(
    (
      word: string,
      sentence: string,
      keyWord?: string,
      lookupOrigin?: LookupOrigin,
    ) => {
      if (!word) return;
      const cleanWord = word.toLowerCase().trim();
      if (cleanWord.length < 2) return;

      const hasMultipleWords = cleanWord.includes(" ");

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
            source_id: currentArticle.id,
            sentence_index: currentIndex,
            sentence_text: sentenceText,
            reason: "lookup",
            highlighted_items: [cleanWord],
            difficulty_type: "vocabulary",
          });
        } catch (error) {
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

        if (settings.autoPronounce) {
          playAudio(cleanWord);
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
          text: cleanWord,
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
      flatSentences,
      currentIndex,
      currentArticle?.id,
      currentArticle?.title,
      playAudio,
      settings.autoPronounce,
      addToast,
      formatMessage,
      t,
    ],
  );

  const handleClear = useCallback(async () => {
    if (!currentArticle) return;
    const dwellTime = Date.now() - (startTime ?? Date.now());
    const currentSentence = flatSentences[currentIndex];
    const wordCount =
      currentSentence?.text?.split(/\s+/).filter((w) => w.length > 0).length ||
      0;

    await sentenceStudyApi.recordLearning({
      source_type: getSentenceStudySourceType(currentArticle.id),
      source_id: currentArticle.id,
      sentence_index: currentIndex,
      sentence_text: currentSentence?.text,
      initial_response: "clear",
      word_clicks: wordClicks,
      phrase_clicks: phraseClicks,
      dwell_time_ms: dwellTime,
      word_count: wordCount,
    });

    publishSentenceStudyObservation({
      type: "response_recorded",
      response: "clear",
      advances: true,
    });

    await advanceToNextRef.current("clear", "clear");
  }, [
    currentArticle,
    currentIndex,
    wordClicks,
    phraseClicks,
    startTime,
    flatSentences,
    publishSentenceStudyObservation,
    settings.learningLanguage,
    settings.explanationLocale,
  ]);

  const handleDifficultyChoice = useCallback(
    async (choice: string, stage = 1) => {
      const simplifyEpoch = nextSimplifyEpoch();
      const controller = new AbortController();
      simplifyAbortRef.current = controller;
      setIsSimplifying(true);
      // Default to 'meaning' if not specified, though backend mainly uses stage now
      const type = choice || "meaning";
      setSimplifyingType(type);
      setSimplifyStage(stage);
      setSimplifiedText("");
      setSimplificationError(null);

      const currentSentence = flatSentences[currentIndex]?.text || "";
      const prevSentence =
        currentIndex > 0 ? flatSentences[currentIndex - 1]?.text : null;
      const nextSentence =
        currentIndex < flatSentences.length - 1
          ? flatSentences[currentIndex + 1]?.text
          : null;

      try {
        const res = await sentenceStudyApi.simplifyStreaming(
          {
            sentence: currentSentence,
            simplify_type: type,
            workflow: "sentence_study",
            stage,
            learning_language: settings.learningLanguage,
            explanation_locale: settings.explanationLocale,
            prev_sentence: prevSentence,
            next_sentence: nextSentence,
          },
          controller.signal,
        );

        if (
          isUnmountedRef.current ||
          simplifyEpoch !== simplifyEpochRef.current
        ) {
          return;
        }

        if (!res.ok) throw new Error("Simplify request failed");

        let streamedText = "";
        await parseJSONSSEStream(res, {
          onChunk: (content) => {
            if (
              isUnmountedRef.current ||
              simplifyEpoch !== simplifyEpochRef.current
            ) {
              return;
            }
            streamedText += content;
            setSimplifiedText(streamedText);
          },
          onDone: (data) => {
            if (
              isUnmountedRef.current ||
              simplifyEpoch !== simplifyEpochRef.current
            ) {
              return;
            }
            setSimplifyStage(data.stage);
          },
        });
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") {
          return;
        }
        const feedback = resolveWebActionFailure(
          e,
          {
            title: t(
              "learning:sentenceStudy.errors.explanationUnavailableTitle",
            ),
            message: t(
              "learning:sentenceStudy.errors.explanationUnavailableMessage",
            ),
            titleDescriptor: describeMessage(
              "learning:sentenceStudy.errors.explanationUnavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "learning:sentenceStudy.errors.explanationUnavailableMessage",
            ),
          },
          { operation: "sentence_study.explanation.generate" },
        );
        setSimplificationError(feedback.messageDescriptor);
      } finally {
        if (
          simplifyEpoch === simplifyEpochRef.current &&
          !isUnmountedRef.current
        ) {
          setIsSimplifying(false);
        }
      }
    },
    [
      currentIndex,
      flatSentences,
      nextSimplifyEpoch,
      settings.explanationLocale,
      settings.learningLanguage,
      t,
    ],
  );

  const handleUnclear = useCallback(async () => {
    const sentenceText = flatSentences[currentIndex]?.text || "";
    if (currentArticle?.id && sentenceText) {
      try {
        await sentenceStudyApi.recordReviewEvidence({
          source_id: currentArticle.id,
          sentence_index: currentIndex,
          sentence_text: sentenceText,
          reason: "sentence_unclear",
          highlighted_items: [...wordClicks, ...phraseClicks],
          difficulty_type: "meaning",
        });
      } catch (error) {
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
          { operation: "sentence_study.unclear_evidence.save" },
        );
        addToast(formatMessage(feedback.messageDescriptor), "error");
        return;
      }
    }

    publishSentenceStudyObservation({
      type: "assistance_requested",
      stage: 1,
      reason: "unclear",
    });
    // Start directly with Stage 1 (Vocabulary)
    await handleDifficultyChoice("meaning", 1);
  }, [
    currentArticle?.id,
    addToast,
    currentIndex,
    flatSentences,
    handleDifficultyChoice,
    phraseClicks,
    publishSentenceStudyObservation,
    wordClicks,
    formatMessage,
    t,
  ]);

  const handleSimplifiedResponse = useCallback(
    async (gotIt: boolean) => {
      if (!currentArticle) return;
      const dwellTime = Date.now() - (startTime ?? Date.now());
      const currentSentence = flatSentences[currentIndex];
      const wordCount =
        currentSentence?.text?.split(/\s+/).filter((w) => w.length > 0)
          .length || 0;

      await sentenceStudyApi.recordLearning({
        source_type: getSentenceStudySourceType(currentArticle.id),
        source_id: currentArticle.id,
        sentence_index: currentIndex,
        sentence_text: currentSentence?.text,
        initial_response: "unclear",
        unclear_choice: simplifyingType || "meaning", // Default to meaning
        simplified_response: gotIt ? "got_it" : "still_unclear",
        word_clicks: wordClicks,
        phrase_clicks: phraseClicks,
        dwell_time_ms: dwellTime,
        word_count: wordCount,
        max_simplify_stage: simplifyStage,
      });

      publishSentenceStudyObservation({
        type: "response_recorded",
        response: gotIt ? "got_it" : "still_unclear",
        helpStage: simplifyStage,
        advances: gotIt || simplifyStage >= 4,
      });

      if (gotIt) {
        await advanceToNextRef.current("unclear", "got_it");
      } else if (simplifyStage < 4) {
        // Move to next stage
        const nextStage = simplifyStage + 1;
        publishSentenceStudyObservation({
          type: "assistance_requested",
          stage: nextStage,
          reason: "go_deeper",
        });
        setSimplifiedText(null);
        setSimplificationError(null);
        handleDifficultyChoice(simplifyingType || "meaning", nextStage);
      } else {
        // Max stage reached
        await advanceToNextRef.current("unclear", "max_stage");
      }
    },
    [
      currentArticle,
      currentIndex,
      wordClicks,
      phraseClicks,
      startTime,
      simplifyingType,
      simplifyStage,
      handleDifficultyChoice,
      flatSentences,
      publishSentenceStudyObservation,
    ],
  );

  async function advanceToNext(
    result: "clear" | "unclear",
    reason: "clear" | "got_it" | "max_stage",
  ) {
    if (!currentArticle) return;

    const updateProgress = (prev: ProgressState): ProgressState => ({
      ...prev,
      studied_count: prev.studied_count + 1,
      current_index: (prev.current_index || 0) + 1,
      clear_count:
        result === "clear" ? (prev.clear_count || 0) + 1 : prev.clear_count,
      unclear_count:
        result === "unclear"
          ? (prev.unclear_count || 0) + 1
          : prev.unclear_count,
    });

    if (currentIndex < flatSentences.length - 1) {
      setCurrentIndex((prev) => prev + 1);
      setWordClicks([]);
      setPhraseClicks([]);
      setStartTime(Date.now());
      setSimplifiedText(null);
      setSimplificationError(null);
      setSimplifyingType(null);
      setSimplifyStage(1);
      setIsStudyContextVisible(false);
      setProgress(updateProgress);
      publishSentenceStudyObservation({
        type: "item_advanced",
        toSentenceIndex: currentIndex + 1,
        reason,
        completed: false,
      });
    } else {
      // Use backend API values for accurate progress when completing article
      const highlights = (await sentenceStudyApi.getStudyHighlights(
        currentArticle.id,
        flatSentences.length,
      )) as StudyHighlights;
      setStudyHighlights(highlights);
      // Use API response values to ensure accuracy (fixes clear rate display issue)
      setProgress((prev) => ({
        ...prev,
        studied_count: highlights.studied_count ?? prev.studied_count,
        clear_count: highlights.clear_count ?? prev.clear_count,
        current_index: highlights.studied_count ?? prev.studied_count, // All sentences completed
      }));
      setView(VIEW_STATES.COMPLETED);
      publishSentenceStudyObservation({
        type: "item_advanced",
        reason,
        completed: true,
      });
      if (completedStudySessionRef.current !== studySessionIdRef.current) {
        completedStudySessionRef.current = studySessionIdRef.current;
        publishSentenceStudyObservation({
          type: "session_completed",
          studiedCount: highlights.studied_count ?? progress.studied_count + 1,
        });
      }
    }
  }

  advanceToNextRef.current = advanceToNext;

  const handleBack = useCallback(async () => {
    nextSessionEpoch();
    nextSimplifyEpoch();
    if (view === VIEW_STATES.STUDYING || view === VIEW_STATES.COMPLETED) {
      const shouldPublishExit =
        view === VIEW_STATES.STUDYING &&
        completedStudySessionRef.current !== studySessionIdRef.current &&
        exitedStudySessionRef.current !== studySessionIdRef.current;
      if (shouldPublishExit) {
        exitedStudySessionRef.current = studySessionIdRef.current;
      }
      await flushContentProgress();
      await flushStudyActivity();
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
      setStudyHighlights({
        word_clicks: [],
        phrase_clicks: [],
        unclear_sentences: [],
      });
      // Refresh article status to update completed status
      if (selectedBook?.id || selectedBook?.filename) {
        const bookId = selectedBook.id || selectedBook.filename || "";
        const sorted = await fetchStatusAndSort(bookId);
        setArticles(sorted);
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
    fetchStatusAndSort,
    nextSessionEpoch,
    nextSimplifyEpoch,
    flushContentProgress,
    flushStudyActivity,
    progress.studied_count,
    publishSentenceStudyObservation,
  ]);

  const handleUndo = useCallback(() => {
    if (currentIndex > 0) {
      const toSentenceIndex = currentIndex - 1;
      setCurrentIndex(toSentenceIndex);
      setWordClicks([]);
      setPhraseClicks([]);
      setStartTime(Date.now());
      setSimplifiedText(null);
      setSimplificationError(null);
      setSimplifyingType(null);
      setSimplifyStage(1);
      setIsStudyContextVisible(false);
      publishSentenceStudyObservation({
        type: "item_revisited",
        toSentenceIndex,
        reason: "undo",
      });
    }
  }, [currentIndex, publishSentenceStudyObservation]);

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
      // 1. Optimistic UI update: Remove highlight & close modal immediately
      const lowerWord = word.toLowerCase();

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

      closeInspector();

      // 2. Perform API call in background
      try {
        await sentenceStudyApi.markWordAsMastered(word);
        recordLookupInteraction({
          type: "vocabulary_mastery_changed",
          mastered: true,
        });
        addToast(
          t("learning:sentenceStudy.success.markedKnown", { word }),
          "success",
        );
      } catch (e) {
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
      }
    },
    [addToast, closeInspector, formatMessage, recordLookupInteraction, t],
  );

  // === Render ===
  const renderView = () => {
    switch (view) {
      case VIEW_STATES.BOOK_SHELF:
        return (
          <BookShelfView
            books={books}
            loading={loading}
            onSelectBook={selectBook}
          />
        );
      case VIEW_STATES.ARTICLE_LIST:
        return (
          <ArticleListView
            selectedBook={selectedBook}
            articles={articles}
            loading={loading}
            onBack={handleBack}
            onSelectArticle={startStudying}
            books={books}
            onSelectBook={selectBook}
          />
        );
      case VIEW_STATES.COMPLETED:
        return (
          <CompletedView
            article={currentArticle}
            sentences={currentArticle?.sentences || []}
            studyHighlights={studyHighlights}
            progress={progress}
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
            simplifiedText={simplifiedText || undefined}
            simplificationError={
              simplificationError
                ? formatMessage(simplificationError)
                : undefined
            }
            simplifyStage={simplifyStage}
            isSimplifying={isSimplifying}
            sentenceContainerRef={sentenceContainerRef}
            onBack={handleBack}
            onWordClick={handleWordClick}
            onClear={handleClear}
            onUnclear={handleUnclear}
            onSimplifiedResponse={handleSimplifiedResponse}
            onUndo={handleUndo}
            contextVisible={isStudyContextVisible}
            onContextVisibilityChanged={handleStudyContextVisibilityChanged}
          />
        );
    }
  };

  return (
    <>
      {renderView()}

      {loadError ? (
        <div
          role="alert"
          className="fixed left-1/2 top-[calc(var(--lumoralingo-titlebar-height,0px)+1rem)] z-[70] flex w-[min(92vw,34rem)] -translate-x-1/2 items-center gap-3 rounded-xl border border-status-error-fg/25 bg-surface-card px-4 py-3 text-sm shadow-card"
        >
          <span className="min-w-0 flex-1 text-text-secondary">
            {formatMessage(loadError)}
          </span>
          <button
            type="button"
            onClick={() => {
              initialLoadDoneRef.current = false;
              setInitialReloadVersion((version) => version + 1);
            }}
            className="shrink-0 font-semibold text-action-primary-bg hover:underline"
          >
            {t("learning:sentenceStudy.actions.tryAgain")}
          </button>
          <button
            type="button"
            onClick={() => setLoadError(null)}
            className="shrink-0 text-text-muted hover:text-text-primary"
          >
            {t("learning:sentenceStudy.actions.dismiss")}
          </button>
        </div>
      ) : null}

      {/* Word Inspector Modal */}
      {selectedWord && (
        <WordInspector
          selectedWord={selectedWord}
          inspectorData={inspectorData}
          isInspecting={isInspecting}
          onClose={closeInspector}
          onPlayAudio={playAudio}
          onLookupInteraction={recordLookupInteraction}
          onMarkAsKnown={handleMarkAsKnown}
          onAddToReview={addToReview}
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
          generatedImage={generatedImage}
          isGeneratingImage={isGeneratingImage}
          canGenerateImage={!!imagePrompt}
          onGenerateImage={generateImage}
          contextualLookupSessionKey={contextualLookupSession?.key}
          conversation={contextualLookupSession ? conversation : undefined}
        />
      )}
    </>
  );
};

export default SentenceStudy;
