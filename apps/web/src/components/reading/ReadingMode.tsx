import React, {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
} from "react";
import type { RefObject } from "react";
import { ArrowLeft, CheckCircle2, ListChecks, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import ReadingTracker, {
  getPendingReadingProgress,
} from "../../utils/ReadingTracker";
import ArticleListView from "./ArticleListView";
import ReaderView from "./ReaderView";
import type { ReadingVirtualizedRendererHandle } from "./ReadingVirtualizedRenderer";
import WordInspector from "./WordInspector";
import SentenceInspector from "./SentenceInspector";
import Lightbox from "./Lightbox";
import type {
  ContentBlock,
  UnclearSentenceInfo,
  SourceType,
} from "../content/types";
import { BATCH_SIZE } from "./constants";
import { useGlobalState } from "../../context/GlobalContext";
import { apiPost, apiPut } from "../../api/auth";
import {
  deleteVocabularyLookup,
  getUnfamiliarItems,
  getVocabularyLookupLogs,
  type VocabularyLookupLogItem,
} from "../../api/client";
import {
  getEpubCatalog,
  getEpubUnitsWithStatus,
  getReadingBundle,
} from "../../api/reading";
import { resolveReadingBootstrapTarget } from "./bootstrap";
import {
  applyLookupToStudySets,
  attachLookupId,
  filterOutMasteredLookupItems,
  removeKnownLookupItems,
  upsertLookupItem,
  type ReadingLookupItem,
} from "./markerMode";
import { mapVocabularyLookupLogsToItems } from "./lookupItems";
import {
  getDesktopLookupTriggerStyle,
  READING_LOOKUP_DESKTOP_PANEL_TOP_CLASS,
} from "./desktopInsets";
import {
  getReadingReviewSessionArticleId,
  READING_LOOKUP_BACKDROP_Z_CLASS,
  READING_LOOKUP_PANEL_Z_CLASS,
  READING_REVIEW_PANEL_Z_CLASS,
} from "./reviewState";
import { useCollocationLoader, useWordExplainer } from "@lumoralingo/shared";
import type { EpubTocItem } from "@lumoralingo/shared";
import { createCollocationFilterCache } from "./collocationFilterCache";
import {
  extractCustomWordbookHighlights,
  toCustomWordbookSet,
} from "../../utils/customWordbook";
import {
  playAuthenticatedTts,
  stopAndReleaseTts,
  type TtsPlaybackHandle,
} from "../../utils/ttsAudio";
import { refreshReadingLibraryAfterExit } from "./libraryRefresh";
import { getUnifiedArticleActivityTimestamp } from "../shared/articleMetricLabel";

import { useToast, Dialog, DialogButton } from "../ui";

// Simple API helper for ReadingTracker
const api = {
  post: apiPost,
  put: apiPut,
};

interface BookItem {
  filename?: string;
  id?: string;
  title: string;
  size_bytes: number;
}

interface ArticleListItem {
  source_id: string;
  id?: string;
  title: string;
  sentence_count?: number;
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

interface ArticleSentence {
  text: string;
}

interface ReadingArticleData {
  id: string;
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
  knownWords?: Set<string>;
  unclearSentenceMap?: Record<number, UnclearSentenceInfo>;
}

interface SweepRecommendation {
  bands?: number[];
}

interface SweepResponse {
  recommendation?: SweepRecommendation;
}

interface ConfirmAction {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void | Promise<void>;
}

interface LightboxImage {
  src: string;
  alt?: string;
  caption?: string;
}

interface ReadingReviewSignalPayload {
  signal_type: "reading_review_token";
  signal_key: string;
  sentence_index: number;
  sentence_text: string;
  signal_text: string;
  mark_count: number;
  review_fail_count: number;
  metadata: Record<string, unknown>;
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
  const navigate = useNavigate();
  const bootstrapTarget = useMemo(
    () => resolveReadingBootstrapTarget(location.search),
    [location.search],
  );
  const isContentReviewMode =
    bootstrapTarget.reviewMode === "content_review" &&
    bootstrapTarget.reviewItemId !== null;
  const reviewItemId = bootstrapTarget.reviewItemId;

  // --- State ---
  const [articles, setArticles] = useState<ArticleListItem[]>([]);
  const [selectedArticle, setSelectedArticle] =
    useState<ReadingArticleData | null>(null);
  const [pendingTocFragmentTarget, setPendingTocFragmentTarget] = useState<{
    sourceId: string;
    fragment: string;
    depth?: number;
  } | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  // Books
  const [books, setBooks] = useState<BookItem[]>([]);
  const [selectedBookFilename, setSelectedBookFilename] = useState<
    string | undefined
  >(undefined);

  // Settings
  const [showWordlistHighlights, setShowWordlistHighlights] = useState(true);
  const [calibrationBannerDismissed, setCalibrationBannerDismissed] =
    useState(false);

  const {
    state: { settings },
  } = useGlobalState();

  const customWordbookSet = useMemo(
    () => toCustomWordbookSet(settings.activeWordbookWords),
    [settings.activeWordbookWords],
  );

  const collectArticleSentences = useCallback(
    (article: ReadingArticleData | null): string[] => {
      if (!article) return [];
      if (Array.isArray(article.sentences) && article.sentences.length > 0) {
        return article.sentences.map((item) =>
          typeof item === "string" ? item : item.text || "",
        );
      }

      const sentences: string[] = [];
      (article.blocks || []).forEach((block) => {
        if (Array.isArray(block.sentences) && block.sentences.length > 0) {
          sentences.push(...block.sentences);
        }
      });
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

  const [lookupItems, setLookupItems] = useState<ReadingLookupItem[]>([]);
  const [lookupSidebarOpen, setLookupSidebarOpen] = useState(false);
  const [lookupSidebarMobileOpen, setLookupSidebarMobileOpen] = useState(false);
  const orderedLookupItems = useMemo(() => {
    return [...lookupItems].sort((a, b) => {
      const aTs = Date.parse(a.createdAt || "");
      const bTs = Date.parse(b.createdAt || "");
      const safeATs = Number.isFinite(aTs) ? aTs : 0;
      const safeBTs = Number.isFinite(bTs) ? bTs : 0;
      return safeBTs - safeATs;
    });
  }, [lookupItems]);
  const [markerModeEnabled, setMarkerModeEnabled] = useState(false);
  const effectiveMarkerModeEnabled = !isContentReviewMode && markerModeEnabled;
  const [reviewSessionId, setReviewSessionId] = useState<number | null>(null);
  const [isReviewSessionLoading, setIsReviewSessionLoading] = useState(false);
  const [isReviewSubmitting, setIsReviewSubmitting] = useState(false);
  const [reviewSignals, setReviewSignals] = useState<
    Record<string, ReadingReviewSignalPayload>
  >({});

  // Word explanation (shared hook)
  const {
    selectedWord,
    isPhrase,
    inspectorData,
    isInspecting,
    contextExplanation,
    isExplaining,
    explainStyle,
    currentSentenceContext,
    handleWordClick: hookHandleWordClick,
    closeInspector,
    changeExplainStyle,
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    generateImage,
    prefetchContextExplanation,
  } = useWordExplainer({
    onLookupLogged: (payload) => {
      const normalizedText = (payload.selectedText || payload.lookupWord)
        .toLowerCase()
        .trim();
      if (normalizedText.length < 2) return;

      const sourceId = (payload.sourceId || selectedArticle?.id || "").trim();
      if (!sourceId) return;

      const sentence = payload.contextSentence || "";
      const sentenceIndex = resolveSentenceIndex(selectedArticle, sentence);
      const key = payload.id
        ? `id:${payload.id}`
        : `${sourceId}:${sentenceIndex}:${normalizedText}`;

      setLookupItems((prev) => {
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

      if (!settings.autoAddLookupToReview) {
        return;
      }

      void api
        .post("/api/review/create", {
          source_id: sourceId,
          sentence_index: sentenceIndex,
          sentence_text: sentence || normalizedText,
          highlighted_items: [normalizedText],
          difficulty_type: "vocabulary",
        })
        .catch((error) => {
          console.error("Failed to auto-add lookup to review:", error);
          addToast("Lookup recorded, but auto-add to review failed", "warning");
        });
    },
  });

  // Progressive loading
  const [visibleCount, setVisibleCount] = useState<number>(BATCH_SIZE);

  // Audio
  const ttsPlaybackRef = useRef<TtsPlaybackHandle | null>(null);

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
  const reviewSessionRequestEpochRef = useRef(0);
  const isUnmountedRef = useRef(false);

  // Track inspected words for Sweep
  const inspectedWordsRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);
  const reviewSignalsList = useMemo(
    () => Object.values(reviewSignals),
    [reviewSignals],
  );
  const selectedArticleId = getReadingReviewSessionArticleId(selectedArticle);

  const calibrationBanner =
    calibrationBannerDismissed ||
    (settings.activeWordbookWords || []).length > 0
      ? null
      : "No custom wordbook imported yet. Go to Settings to import your own list.";

  // Sentence Inspector state (for unclear sentences)
  const [selectedSentence, setSelectedSentence] = useState<string | null>(null);
  const [selectedSentenceInfo, setSelectedSentenceInfo] =
    useState<UnclearSentenceInfo | null>(null);

  // Collocation loader for phrase highlighting
  const { getCollocations, loadCollocations, prefetchCollocations } =
    useCollocationLoader({ prefetchAhead: 5 });

  // Dialog & Toast
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(
    null,
  );
  const { addToast } = useToast();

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
  const fetchBooks = useCallback(async (preferredBookId?: string) => {
    try {
      const data = await getEpubCatalog();
      const items = (data.items || []) as BookItem[];
      setBooks(items);
      if (items.length > 0) {
        if (preferredBookId) {
          const matched = items.find(
            (item) =>
              item.id === preferredBookId || item.filename === preferredBookId,
          );
          if (matched) {
            setSelectedBookFilename(matched.id || matched.filename);
            return;
          }
          // Allow opening a directly provided book_id even if not in catalog yet
          setSelectedBookFilename(preferredBookId);
          return;
        }
        setSelectedBookFilename(items[0].id || items[0].filename);
      } else if (preferredBookId) {
        // Catalog may be empty for source-subscription books; still try direct open.
        setSelectedBookFilename(preferredBookId);
      }
    } catch (e) {
      console.error("Failed to fetch books:", e);
    }
  }, []);

  // Fetch articles when book changes
  useEffect(() => {
    if (selectedBookFilename) {
      fetchArticleList(selectedBookFilename);
    }
  }, [selectedBookFilename]);

  // --- Actions ---
  const fetchArticleList = useCallback(async (filename: string) => {
    if (!filename) return;
    setIsLoading(true);
    try {
      // Use merged endpoint for better performance (single request instead of two)
      const data = await getEpubUnitsWithStatus(filename);
      const articlesData = (data.units || []) as ArticleListItem[];

      setArticles(
        articlesData.sort((a, b) => {
          const timeA = getUnifiedArticleActivityTimestamp(a);
          const timeB = getUnifiedArticleActivityTimestamp(b);
          return timeB - timeA;
        }),
      );
    } catch (e) {
      console.error(e);
    }
    setIsLoading(false);
  }, []);

  const shutdownTracker = useCallback(async () => {
    const tracker = trackerRef.current;
    trackerRef.current = null;
    if (!tracker) return;
    try {
      await tracker.end();
    } catch (error) {
      console.error("[ReadingMode] Failed to end tracker:", error);
    }
  }, []);

  const fetchAllLookupLogsForSource = useCallback(async (sourceId: string) => {
    const pageSize = 500;
    let offset = 0;
    const allLogs: VocabularyLookupLogItem[] = [];

    while (true) {
      const page = await getVocabularyLookupLogs(sourceId, pageSize, offset);
      if (!Array.isArray(page) || page.length === 0) {
        break;
      }
      allLogs.push(...page);
      if (page.length < pageSize) {
        break;
      }
      offset += page.length;
    }

    return allLogs;
  }, []);

  const loadArticle = useCallback(
    async (sourceId: string) => {
      const loadEpoch = ++articleLoadEpochRef.current;
      setIsLoading(true);
      try {
        const data = (await getReadingBundle(
          sourceId,
          "",
        )) as ReadingArticleData;

        if (
          isUnmountedRef.current ||
          loadEpoch !== articleLoadEpochRef.current
        ) {
          return;
        }

        // Vocabulary highlights from custom imported wordbook (Settings)
        data.highlightSet = buildCustomHighlightSetForArticle(data);
        if (isContentReviewMode) {
          data.metadata = {
            ...(data.metadata || {}),
            resume_anchor: { kind: "sentence", index: 0 },
          };
        } else {
          const pendingAnchor = getPendingReadingProgress({
            id: sourceId,
            source_id: data.id,
            source_type: data.source_type,
          });
          if (pendingAnchor) {
            data.metadata = {
              ...(data.metadata || {}),
              resume_anchor: pendingAnchor,
            };
          }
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
        data.knownWords = new Set<string>();
        // Unclear sentence map (sentence_index -> unclear info)
        const unclearSentenceMap: Record<number, UnclearSentenceInfo> = {};
        (data.unclear_sentences || []).forEach((info) => {
          unclearSentenceMap[info.sentence_index] = info;
        });
        data.unclearSentenceMap = unclearSentenceMap;
        setSelectedArticle(data);
        collocationFilterCacheRef.current.clear();
        setReviewSignals({});
        setReviewSessionId(null);
        setLookupSidebarMobileOpen(false);
        setVisibleCount(BATCH_SIZE);

        void getUnfamiliarItems("all", "recent", 500, 0)
          .then((response) => {
            if (
              isUnmountedRef.current ||
              loadEpoch !== articleLoadEpochRef.current
            ) {
              return;
            }

            setSelectedArticle((prev) => {
              if (!prev) return prev;
              const nextWordSet = new Set(prev.studyWordSet || []);
              const nextPhraseSet = new Set(prev.studyPhraseSet || []);

              (response.items || []).forEach((item) => {
                const normalized = (item.text || "").toLowerCase().trim();
                if (!normalized) return;
                if (item.item_type === "phrase" || normalized.includes(" ")) {
                  nextPhraseSet.add(normalized);
                  return;
                }
                nextWordSet.add(normalized);
              });

              return {
                ...prev,
                studyWordSet: nextWordSet,
                studyPhraseSet: nextPhraseSet,
              };
            });
          })
          .catch((error) => {
            console.error("Failed to load global unfamiliar items:", error);
          });

        void fetchAllLookupLogsForSource(sourceId)
          .then((logs) => {
            if (
              isUnmountedRef.current ||
              loadEpoch !== articleLoadEpochRef.current
            ) {
              return;
            }
            const mappedItemsAll = mapVocabularyLookupLogsToItems(
              logs,
              (sentence) => resolveSentenceIndex(data, sentence),
              data.id,
            );
            const mappedItems = filterOutMasteredLookupItems(mappedItemsAll);
            setLookupItems(mappedItems);
            if (mappedItemsAll.length > 0) {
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
          })
          .catch((error) => {
            console.error("Failed to load reading lookup logs:", error);
            if (
              !isUnmountedRef.current &&
              loadEpoch === articleLoadEpochRef.current
            ) {
              setLookupItems([]);
            }
          });

        // Start reading session tracking
        await shutdownTracker();

        if (isContentReviewMode) {
          trackerRef.current = null;
          return;
        }

        if (
          isUnmountedRef.current ||
          loadEpoch !== articleLoadEpochRef.current
        ) {
          return;
        }

        const tracker = new ReadingTracker(
          {
            id: sourceId,
            source_type: data.source_type,
            title: data.title,
            sentences:
              data.sentences?.map((sentence) =>
                typeof sentence === "string" ? sentence : sentence.text || "",
              ) || [],
          },
          api,
        );

        trackerRef.current = tracker;
        await tracker.start();

        if (
          isUnmountedRef.current ||
          loadEpoch !== articleLoadEpochRef.current
        ) {
          await tracker.end();
          if (trackerRef.current === tracker) {
            trackerRef.current = null;
          }
        }
      } catch (e) {
        console.error(e);
      } finally {
        if (loadEpoch === articleLoadEpochRef.current) {
          setIsLoading(false);
        }
      }
    },
    [
      buildCustomHighlightSetForArticle,
      fetchAllLookupLogsForSource,
      isContentReviewMode,
      resolveSentenceIndex,
      shutdownTracker,
    ],
  );

  // --- Effects ---

  useEffect(() => {
    if (initializedRef.current) {
      return;
    }
    initializedRef.current = true;

    const { sourceId: urlSourceId, preferredBookId } = bootstrapTarget;

    if (urlSourceId) {
      console.log("Cross-mode navigation to:", urlSourceId);
      void Promise.all([
        loadArticle(urlSourceId),
        fetchBooks(preferredBookId || undefined),
      ]);
    } else {
      void Promise.all([fetchBooks(preferredBookId || undefined)]);
    }
  }, [bootstrapTarget, loadArticle, fetchBooks]);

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
        return prev;
      }

      return {
        ...prev,
        highlightSet: nextHighlightSet,
      };
    });
  }, [buildCustomHighlightSetForArticle]);

  useEffect(() => {
    isUnmountedRef.current = false;
    return () => {
      isUnmountedRef.current = true;
      initializedRef.current = false;
      articleLoadEpochRef.current += 1;
      if (jumpRetryTimerRef.current !== null) {
        window.clearInterval(jumpRetryTimerRef.current);
        jumpRetryTimerRef.current = null;
      }
      stopAndReleaseTts(ttsPlaybackRef.current);
      ttsPlaybackRef.current = null;
      void shutdownTracker();
    };
  }, [shutdownTracker]);

  useEffect(() => {
    if (
      !isContentReviewMode ||
      !selectedArticleId ||
      reviewItemId === null ||
      reviewSessionId !== null
    ) {
      return;
    }

    const requestEpoch = ++reviewSessionRequestEpochRef.current;
    let cancelled = false;
    setIsReviewSessionLoading(true);

    void apiPost(`/api/content-review/items/${reviewItemId}/sessions`, {})
      .then((response) => {
        if (
          cancelled ||
          requestEpoch !== reviewSessionRequestEpochRef.current
        ) {
          return;
        }
        const nextSessionId = Number(
          (response as { review_session_id?: number }).review_session_id,
        );
        if (!Number.isFinite(nextSessionId)) {
          throw new Error("Missing review_session_id");
        }
        setReviewSessionId(nextSessionId);
      })
      .catch((error) => {
        console.error("Failed to start reading content review session:", error);
        if (
          !cancelled &&
          requestEpoch === reviewSessionRequestEpochRef.current
        ) {
          addToast("Failed to start reading review session", "error");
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
    isContentReviewMode,
    reviewItemId,
    reviewSessionId,
    selectedArticleId,
  ]);

  const playTtsAudio = useCallback(async (text: string) => {
    if (!text) return;

    try {
      ttsPlaybackRef.current = await playAuthenticatedTts(
        text,
        ttsPlaybackRef.current,
      );
    } catch (e) {
      console.error("[ReadingMode] Failed to play TTS audio:", e);
    }
  }, []);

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
      const previousItems = lookupItems;
      setLookupItems((prev) => prev.filter((it) => it.key !== item.key));
      setSelectedArticle((prev) => {
        if (!prev) return prev;
        const lower = item.text.toLowerCase();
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
        await deleteVocabularyLookup(item.id);
      } catch (error) {
        console.error("Failed to delete lookup:", error);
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
        addToast("Failed to delete lookup record", "error");
      }
    },
    [addToast, lookupItems],
  );

  const handleWordClick = useCallback(
    (word: string, sentence: string, keyWord?: string) => {
      if (effectiveMarkerModeEnabled) {
        const normalizedText = word.toLowerCase().trim();
        const sourceId = (selectedArticle?.id || "").trim();
        if (!normalizedText || !sourceId) {
          return;
        }

        const sentenceIndex = resolveSentenceIndex(selectedArticle, sentence);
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

        void apiPost("/api/vocabulary/log", {
          word: normalizedText,
          context_sentence: sentence,
          source_type: "epub",
          source_id: sourceId,
        })
          .then((logRes) => {
            const lookupId =
              logRes && typeof logRes.id === "number" ? logRes.id : undefined;
            if (!lookupId) {
              return;
            }
            setLookupItems((prev) =>
              attachLookupId(prev, optimisticKey, lookupId),
            );
          })
          .catch((error) => {
            console.error("Failed to log marker-mode lookup:", error);
            addToast("Lookup saved locally, sync failed", "warning");
          });

        if (settings.markerModePrefetchExplanation) {
          prefetchContextExplanation(normalizedText, sentence, "default");
        }
        return;
      }

      if (settings.autoPronounce) {
        playTtsAudio(word);
      }

      hookHandleWordClick(word, sentence, keyWord, {
        sourceType: "epub",
        sourceId: selectedArticle?.id || null,
      });
      if (isContentReviewMode && selectedArticle?.id) {
        const normalizedText = word.toLowerCase().trim().replace(/\s+/g, " ");
        const sentenceIndex = resolveSentenceIndex(selectedArticle, sentence);
        const signalKey = `${selectedArticle.id}:${sentenceIndex}:${normalizedText}`;

        setReviewSignals((prev) => {
          if (prev[signalKey]) {
            return prev;
          }

          return {
            ...prev,
            [signalKey]: {
              signal_type: "reading_review_token",
              signal_key: signalKey,
              sentence_index: sentenceIndex,
              sentence_text: sentence || normalizedText,
              signal_text: normalizedText,
              mark_count: 1,
              review_fail_count: 0,
              metadata: {
                source_id: selectedArticle.id,
                is_collocation: normalizedText.includes(" "),
              },
            },
          };
        });
      }
      inspectedWordsRef.current.add(word.toLowerCase());
    },
    [
      effectiveMarkerModeEnabled,
      hookHandleWordClick,
      isContentReviewMode,
      playTtsAudio,
      resolveSentenceIndex,
      selectedArticle,
      settings.autoPronounce,
      settings.markerModePrefetchExplanation,
      addToast,
      prefetchContextExplanation,
    ],
  );

  const handleMarkAsKnown = useCallback(
    async (word: string) => {
      const lowerWord = word.toLowerCase();
      const isCurrentlyKnown = Boolean(
        selectedArticle?.knownWords?.has(lowerWord),
      );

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

      if (!isCurrentlyKnown) {
        setLookupItems((prev) => removeKnownLookupItems(prev, lowerWord));
      }

      // 2. Close inspector
      closeInspector();

      // 3. API Call
      try {
        await api.put("/api/proficiency/word", {
          word: lowerWord,
          status: isCurrentlyKnown ? "learning" : "mastered",
        });
        addToast(
          isCurrentlyKnown
            ? `Marked "${word}" as learning`
            : `Marked "${word}" as known`,
          "success",
        );
      } catch (e) {
        console.error("Failed to mark as known", e);
        addToast("Failed to sync status to server", "error");
      }
    },
    [selectedArticle, closeInspector, addToast],
  );

  const executeSweep = useCallback(
    async (sweptWords: string[], inspected: string[]) => {
      // Optimistic clear
      setSelectedArticle((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          highlightSet: new Set(),
        };
      });

      try {
        const res = (await api.post("/api/proficiency/sweep", {
          swept_words: sweptWords,
          inspected_words: inspected,
        })) as SweepResponse;

        addToast(`Marked ${sweptWords.length} words as known`, "success");

        // Show recommendation if any
        if (res.recommendation) {
          const { bands } = res.recommendation;
          if (bands && bands.length > 0) {
            // Determine range labels
            const ranges = bands.map((b) => `${b}-${b + 1000}`).join(", ");

            setConfirmAction({
              isOpen: true,
              title: "Expert Detected!",
              message: `You swept most words in the ${ranges} frequency bands. Mark ALL words in these bands as Mastered?`,
              confirmText: "Master Bands",
              onConfirm: () => {
                setConfirmAction(null);
                addToast("Global mastery update coming in next phase!", "info");
              },
            });
          }
        }
      } catch (e) {
        console.error("Sweep failed", e);
        const message = e instanceof Error ? e.message : String(e);
        addToast("Sweep failed: " + message, "error");
      }
    },
    [addToast],
  );

  const handleSweep = useCallback(async () => {
    if (!selectedArticle || !selectedArticle.highlightSet) return;

    const allHighlights = Array.from(selectedArticle.highlightSet);
    const inspected = Array.from(inspectedWordsRef.current);
    const sweptWords = allHighlights.filter(
      (w) => !inspectedWordsRef.current.has(w),
    );

    if (sweptWords.length === 0) {
      addToast("No words to sweep!", "info");
      return;
    }

    setConfirmAction({
      isOpen: true,
      title: "Sweep Words",
      message: `Mark ${sweptWords.length} remaining highlighted words as Known?`,
      confirmText: "Sweep",
      onConfirm: async () => {
        setConfirmAction(null);
        await executeSweep(sweptWords, inspected);
      },
    });
  }, [selectedArticle, addToast, executeSweep]);

  const handleBackToLibrary = useCallback(async () => {
    articleLoadEpochRef.current += 1;
    await shutdownTracker();
    setIsLoading(false);
    setSelectedArticle(null);
    setLookupItems([]);
    setReviewSignals({});
    setReviewSessionId(null);
    setLookupSidebarMobileOpen(false);
    closeInspector();
    if (isContentReviewMode) {
      navigate("/review?tab=reading");
      return;
    }
    await refreshReadingLibraryAfterExit({
      isContentReviewMode,
      selectedBookFilename,
      refreshArticleList: fetchArticleList,
    });
  }, [
    closeInspector,
    fetchArticleList,
    isContentReviewMode,
    navigate,
    selectedBookFilename,
    shutdownTracker,
  ]);

  const handleCompleteContentReview = useCallback(async () => {
    if (!isContentReviewMode || reviewItemId === null || reviewSessionId === null) {
      return;
    }

    setIsReviewSubmitting(true);
    try {
      await apiPost(`/api/content-review/items/${reviewItemId}/complete`, {
        review_session_id: reviewSessionId,
        signal_count: reviewSignalsList.length,
        signals: reviewSignalsList,
        result_summary: {
          source_id: selectedArticle?.id || "",
          title: selectedArticle?.title || "",
          signal_count: reviewSignalsList.length,
        },
      });
      addToast("Reading review scheduled", "success");
      navigate("/review?tab=reading");
    } catch (error) {
      console.error("Failed to complete reading content review:", error);
      addToast("Failed to complete reading review", "error");
    } finally {
      setIsReviewSubmitting(false);
    }
  }, [
    addToast,
    isContentReviewMode,
    navigate,
    reviewItemId,
    reviewSessionId,
    reviewSignalsList,
    selectedArticle?.id,
    selectedArticle?.title,
  ]);

  const abandonContentReview = useCallback(async () => {
    if (!isContentReviewMode || reviewItemId === null || reviewSessionId === null) {
      return;
    }

    setIsReviewSubmitting(true);
    try {
      await apiPost(`/api/content-review/items/${reviewItemId}/abandon`, {
        review_session_id: reviewSessionId,
        result_summary: {
          source_id: selectedArticle?.id || "",
          title: selectedArticle?.title || "",
          signal_count: reviewSignalsList.length,
          reason: "manual_abandon",
        },
      });
      addToast("Reading review reset to stage 0", "warning");
      navigate("/review?tab=reading");
    } catch (error) {
      console.error("Failed to abandon reading content review:", error);
      addToast("Failed to abandon reading review", "error");
    } finally {
      setIsReviewSubmitting(false);
    }
  }, [
    addToast,
    isContentReviewMode,
    navigate,
    reviewItemId,
    reviewSessionId,
    reviewSignalsList.length,
    selectedArticle?.id,
    selectedArticle?.title,
  ]);

  const promptAbandonContentReview = useCallback(() => {
    setConfirmAction({
      isOpen: true,
      title: "Abandon Reading Review",
      message:
        "This will reset the chapter back to stage 0. Leave the session unfinished instead if you want to keep its current schedule.",
      confirmText: "Abandon",
      onConfirm: async () => {
        setConfirmAction(null);
        await abandonContentReview();
      },
    });
  }, [abandonContentReview]);

  const handleImageClick = useCallback(
    (src: string, alt?: string, caption?: string) => {
      setLightboxImage({ src, alt, caption });
    },
    [],
  );

  const handleReaderNavigateToSource = useCallback(
    (sourceId: string, fragment?: string | null, depth?: number) => {
      const normalizedFragment = fragment?.trim() || null;
      setPendingTocFragmentTarget(
        normalizedFragment ? { sourceId, fragment: normalizedFragment, depth } : null,
      );
      void loadArticle(sourceId);
    },
    [loadArticle],
  );

  const initialTocFragment =
    selectedArticle && pendingTocFragmentTarget?.sourceId === selectedArticle.id
      ? pendingTocFragmentTarget.fragment
      : null;
  const initialTocDepth =
    selectedArticle && pendingTocFragmentTarget?.sourceId === selectedArticle.id
      ? pendingTocFragmentTarget.depth
      : null;

  const handleTocFragmentHandled = useCallback(() => {
    setPendingTocFragmentTarget((prev) => {
      if (!prev || prev.sourceId !== selectedArticle?.id) {
        return prev;
      }
      return null;
    });
  }, [selectedArticle?.id]);

  // --- Views ---
  if (!selectedArticle) {
    return (
      <ArticleListView
        articles={articles}
        isLoading={isLoading}
        onArticleClick={(sourceId) => loadArticle(sourceId)}
        books={books}
        selectedBookFilename={selectedBookFilename}
        onBookSelect={setSelectedBookFilename}
      />
    );
  }

  return (
    <>
      {isContentReviewMode && selectedArticle && (
        <div
          className={`pointer-events-none fixed inset-x-4 bottom-4 ${READING_REVIEW_PANEL_Z_CLASS} md:inset-x-auto md:right-6 md:top-[calc(var(--lumoralingo-titlebar-height,0px)+5rem)] md:bottom-auto md:w-[360px]`}
        >
          <section className="pointer-events-auto rounded-3xl border border-border bg-bg-surface/95 p-4 shadow-2xl backdrop-blur-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-[11px] uppercase tracking-[0.28em] text-text-muted">
                  Content Review
                </div>
                <div className="mt-2 text-lg font-semibold text-text-primary">
                  {selectedArticle.title}
                </div>
                <p className="mt-2 text-sm leading-6 text-text-secondary">
                  Click words or collocations that still feel difficult. Each one
                  counts once in this review session.
                </p>
              </div>
              <div className="rounded-2xl border border-border bg-bg-base/80 px-3 py-2 text-right">
                <div className="text-[11px] uppercase tracking-[0.22em] text-text-muted">
                  Signals
                </div>
                <div className="mt-1 text-2xl font-semibold text-text-primary">
                  {reviewSignalsList.length}
                </div>
              </div>
            </div>

            <div className="mt-3 rounded-2xl border border-border bg-bg-base/80 px-3 py-3 text-xs text-text-secondary">
              {isReviewSessionLoading ? (
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Starting review session...
                </span>
              ) : reviewSessionId ? (
                <span>Review session #{reviewSessionId} is active.</span>
              ) : (
                <span>Session unavailable. Reload this review if the actions stay disabled.</span>
              )}
            </div>

            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => void handleCompleteContentReview()}
                disabled={reviewSessionId === null || isReviewSessionLoading || isReviewSubmitting}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-2xl bg-accent-primary px-4 py-3 text-xs font-semibold uppercase tracking-[0.18em] text-text-inverse transition-colors hover:bg-accent-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isReviewSubmitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                Complete Review
              </button>
              <button
                type="button"
                onClick={promptAbandonContentReview}
                disabled={reviewSessionId === null || isReviewSessionLoading || isReviewSubmitting}
                className="inline-flex items-center justify-center gap-2 rounded-2xl border border-border bg-bg-base/80 px-4 py-3 text-xs font-semibold uppercase tracking-[0.18em] text-text-secondary transition-colors hover:border-semantic-danger/40 hover:text-semantic-danger disabled:cursor-not-allowed disabled:opacity-60"
              >
                <RotateCcw className="h-4 w-4" />
                Abandon
              </button>
            </div>
          </section>
        </div>
      )}

      <ReaderView
        article={selectedArticle}
        visibleCount={visibleCount}
        setVisibleCount={setVisibleCount}
        showWordlistHighlights={showWordlistHighlights}
        setShowWordlistHighlights={setShowWordlistHighlights}
        wordbookSize={(settings.activeWordbookWords || []).length}
        highlightedWordCount={selectedArticle.highlightSet?.size || 0}
        selectedWord={selectedWord}
        onWordClick={handleWordClick}
        markerModeEnabled={effectiveMarkerModeEnabled}
        setMarkerModeEnabled={
          isContentReviewMode ? () => {} : setMarkerModeEnabled
        }
        onSentenceClick={(sentence, info) => {
          setSelectedSentence(sentence);
          setSelectedSentenceInfo((info || null) as UnclearSentenceInfo | null);
        }}
        onBackToLibrary={handleBackToLibrary}
        onNavigateToSource={handleReaderNavigateToSource}
        onImageClick={handleImageClick}
        onSweep={handleSweep}
        trackerRef={
          trackerRef as unknown as RefObject<
            import("../content/types").ReadingTrackerRef | null
          >
        }
        calibrationBanner={calibrationBanner}
        onDismissCalibrationBanner={() => setCalibrationBannerDismissed(true)}
        getCollocations={getFilteredCollocations}
        loadCollocations={loadCollocations}
        prefetchCollocations={prefetchCollocations}
        readerHandleRef={readerHandleRef}
        initialTocFragment={initialTocFragment}
        initialTocDepth={initialTocDepth}
        onTocFragmentHandled={handleTocFragmentHandled}
      />

      {!lookupSidebarOpen && (
        <button
          onClick={() => setLookupSidebarOpen(true)}
          className={`hidden lg:flex fixed right-0 -translate-y-1/2 ${READING_LOOKUP_PANEL_Z_CLASS} flex-col items-center gap-1 rounded-l-2xl border border-r-0 border-border bg-bg-surface/95 px-2 py-2 text-[10px] text-text-secondary shadow-lg backdrop-blur-sm hover:text-text-primary hover:bg-bg-elevated transition-colors`}
          style={getDesktopLookupTriggerStyle()}
          title="Expand lookup list"
        >
          <ListChecks className="w-4 h-4" />
          <ArrowLeft className="w-4 h-4" />
        </button>
      )}

      {lookupSidebarOpen && (
        <aside
          className={`hidden lg:flex fixed right-0 ${READING_LOOKUP_DESKTOP_PANEL_TOP_CLASS} bottom-4 ${READING_LOOKUP_PANEL_Z_CLASS} w-80 rounded-l-2xl border border-r-0 border-border bg-bg-surface/95 shadow-2xl backdrop-blur-xl flex-col overflow-hidden`}
        >
          <div className="p-3 border-b border-border flex items-center justify-between">
            <div className="text-xs uppercase tracking-widest text-text-muted font-mono">
              Reading Lookups
            </div>
            <button
              onClick={() => setLookupSidebarOpen(false)}
              className="inline-flex items-center justify-center rounded border border-border h-7 w-7 text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-colors"
              title="Collapse lookups"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="p-3 overflow-y-auto space-y-3">
            <div className="text-[11px] text-text-muted leading-relaxed">
              Collected lookups in reading mode. Click a card to jump back to
              the sentence.
            </div>
            <section>
              <div className="text-[11px] text-text-muted uppercase tracking-wider mb-2">
                Lookups ({lookupItems.length})
              </div>
              {lookupItems.length === 0 && (
                <div className="text-xs text-text-muted">
                  Click words/collocations while reading to build lookup
                  history.
                </div>
              )}
              {orderedLookupItems.map((item) => (
                <div
                  key={item.key}
                  className="rounded-lg border border-border bg-bg-surface p-2 cursor-pointer hover:border-accent-primary/40"
                  onClick={() => jumpToSentence(item.sentenceIndex)}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm text-text-primary font-medium truncate">
                      {item.text}
                    </span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        void removeLookupItem(item);
                      }}
                      className="text-text-muted hover:text-semantic-danger transition-colors"
                      title="Delete lookup"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="mt-1 text-[10px] text-text-muted line-clamp-2">
                    {item.sentence || "(No sentence context)"}
                  </div>
                  <div className="mt-1 text-[10px] text-text-muted">
                    #{item.sentenceIndex + 1} ·{" "}
                    {item.count > 1 ? `x${item.count}` : "x1"}
                  </div>
                </div>
              ))}
            </section>
          </div>
        </aside>
      )}

      <button
        onClick={() => setLookupSidebarMobileOpen(true)}
        className={`lg:hidden fixed right-0 top-1/2 -translate-y-1/2 ${READING_LOOKUP_PANEL_Z_CLASS} inline-flex flex-col items-center gap-1 rounded-l-2xl border border-r-0 border-border bg-bg-surface/95 px-2 py-2 text-[10px] text-text-secondary shadow-lg backdrop-blur-sm transition-all ${
          lookupSidebarMobileOpen
            ? "opacity-0 pointer-events-none"
            : "opacity-100"
        }`}
        title="Open lookups"
      >
        <ListChecks className="w-4 h-4" />
        <ArrowLeft className="w-4 h-4" />
      </button>

      {lookupSidebarMobileOpen && (
        <button
          className={`lg:hidden fixed inset-0 ${READING_LOOKUP_BACKDROP_Z_CLASS} bg-text-primary/20`}
          onClick={() => setLookupSidebarMobileOpen(false)}
          aria-label="Close lookups"
        />
      )}

      <aside
        className={`lg:hidden fixed inset-x-0 bottom-0 ${READING_LOOKUP_PANEL_Z_CLASS} max-h-[80vh] rounded-t-2xl border-x border-t border-border bg-bg-surface/95 shadow-2xl backdrop-blur-xl flex flex-col overflow-hidden transition-transform ${
          lookupSidebarMobileOpen
            ? "translate-y-0"
            : "translate-y-[110%] pointer-events-none"
        }`}
      >
        <div className="p-3 border-b border-border flex items-center justify-between">
          <div className="text-xs uppercase tracking-widest text-text-muted font-mono">
            Reading Lookups
          </div>
          <button
            onClick={() => setLookupSidebarMobileOpen(false)}
            className="text-text-muted hover:text-text-primary"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
        </div>
        <div className="p-3 space-y-3 overflow-y-auto min-h-0 pb-5">
          <div className="text-xs text-text-muted">
            Lookups: {lookupItems.length}
          </div>
          <div className="text-[11px] text-text-muted leading-relaxed">
            Collected lookups in reading mode. Tap item to jump.
          </div>

          <section className="space-y-2 pr-1">
            <div className="text-[11px] text-text-muted uppercase tracking-wider">
              Lookups
            </div>
            {orderedLookupItems.map((item) => (
              <div
                key={item.key}
                className="rounded-lg border border-border bg-bg-surface p-2 cursor-pointer hover:border-accent-primary/40"
                onClick={() => {
                  jumpToSentence(item.sentenceIndex);
                  setLookupSidebarMobileOpen(false);
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-text-primary font-medium truncate">
                    {item.text}
                  </span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void removeLookupItem(item);
                    }}
                    className="text-text-muted hover:text-semantic-danger transition-colors"
                    title="Delete lookup"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="mt-1 text-[10px] text-text-muted line-clamp-2">
                  {item.sentence || "(No sentence context)"}
                </div>
              </div>
            ))}
            {lookupItems.length === 0 && (
              <div className="text-xs text-text-muted">
                Click words/collocations while reading to build lookup history.
              </div>
            )}
          </section>
        </div>
      </aside>

      <WordInspector
        selectedWord={selectedWord}
        inspectorData={inspectorData}
        isInspecting={isInspecting}
        onClose={closeInspector}
        onPlayAudio={playTtsAudio}
        onMarkAsKnown={handleMarkAsKnown}
        currentSentenceContext={currentSentenceContext}
        contextExplanation={contextExplanation}
        isExplaining={isExplaining}
        isPhrase={isPhrase}
        onExplainStyle={changeExplainStyle}
        currentStyle={explainStyle}
        generatedImage={generatedImage}
        isGeneratingImage={isGeneratingImage}
        canGenerateImage={!!imagePrompt}
        onGenerateImage={generateImage}
        isWordKnown={Boolean(
          selectedWord &&
          selectedArticle?.knownWords?.has(selectedWord.toLowerCase()),
        )}
      />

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
      />

      <Dialog
        isOpen={Boolean(confirmAction?.isOpen)}
        onClose={() => setConfirmAction(null)}
        title={confirmAction?.title}
        footer={
          <>
            <DialogButton
              variant="ghost"
              onClick={() => setConfirmAction(null)}
            >
              Cancel
            </DialogButton>
            <DialogButton variant="primary" onClick={confirmAction?.onConfirm}>
              {confirmAction?.confirmText || "Confirm"}
            </DialogButton>
          </>
        }
      >
        <p>{confirmAction?.message}</p>
      </Dialog>
    </>
  );
};

export default ReadingMode;
