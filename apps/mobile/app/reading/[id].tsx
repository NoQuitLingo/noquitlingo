import {
  View,
  Text,
  ActivityIndicator,
  TouchableOpacity,
  Alert,
  InteractionManager,
} from "react-native";
import { useLocalSearchParams, Stack, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  useArticleReader,
  useCollocationLoader,
  filterCollocationsByLevel,
  countNavigableEpubTocItems,
  getAdjacentNavigableEpubTocItems,
  type EpubTocItem,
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
import CollocationLevelSwitch from "../../src/components/content/CollocationLevelSwitch";
import { trackEvent, trackScreenView } from "../../src/utils/analyticsTracker";
import { getApiBaseUrl } from "../../src/lib/platform-init";
import {
  playAuthenticatedTts,
  stopTtsPlayback,
} from "../../src/utils/ttsAudio";
import { useRef, useState, useEffect, useCallback, useMemo } from "react";
import {
  ChevronLeft,
  Zap,
  GraduationCap,
  Highlighter,
  ListChecks,
  List,
} from "lucide-react-native";
import { Audio } from "expo-av";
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
  type ReadingReviewSignalMap,
} from "../../src/features/reading/readingReviewSignals";
import { buildReadingRenderArticle } from "../../src/features/reading/renderArticle";
import {
  addSuppressedReadingHighlight,
  buildVisibleReadingHighlightSet,
} from "../../src/features/reading/readingHighlights";
import {
  buildMarkerModeLookupInput,
  shouldOpenDictionaryForReadingTap,
} from "../../src/features/reading/markerMode";
import { buildLookupReviewPayload } from "../../src/features/reading/readingAutoReview";
import {
  formatLookupButtonLabel,
  getReadingLookupTriggerStyle,
} from "../../src/features/reading/readingHeader";
import { resolveReadingSentenceStudySourceId } from "../../src/features/reading/readingSentenceStudy";
import {
  getReaderLoadRestorePlan,
  getResumeAnchor,
  isReaderBootstrapReady,
  scheduleReaderRestoreSettled,
  shouldSuppressAnchorReportForRestore,
  shouldWaitForStableInitialReaderLoad,
  type ReaderRestorePhase,
} from "../../src/features/reading/resume";
import { normalizeArticleNodes } from "../../src/features/reading/native/normalizeArticleNodes";
import {
  NativeReadingRenderer,
  type NativeReadingRendererHandle,
} from "../../src/features/reading/native/NativeReadingRenderer";
import {
  NativePageReadingRenderer,
  type NativePageReadingSection,
  type NativePageReadingRendererHandle,
} from "../../src/features/reading/native/NativePageReadingRenderer";
import { getMobileReaderChromeState } from "../../src/features/reading/native/readerMode";
import { ReadingLookupSheet } from "../../src/features/reading/native/ReadingLookupSheet";
import { ReadingTocSheet } from "../../src/features/reading/native/ReadingTocSheet";
import { mobileRoutes } from "../../src/navigation/routes";
import { nativeWindFallbacks } from "../../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../../src/styles/surfaces";

type PersistApi = {
  hasHydrated?: () => boolean;
  onHydrate?: (listener: (state: unknown) => void) => () => void;
  onFinishHydration?: (listener: (state: unknown) => void) => () => void;
};

type InteractionHandle = {
  cancel?: () => void;
};

const settingsPersist = (
  useSettingsStore as typeof useSettingsStore & { persist?: PersistApi }
).persist;

const getIsSettingsHydrated = () => settingsPersist?.hasHydrated?.() ?? true;

function hashSentenceForCache(sentence: string): string {
  return `${sentence.slice(0, 50).replace(/\s+/g, "_")}_${sentence.length}`;
}

function ReadingScreen() {
  const { id, review_item_id, review_mode } = useLocalSearchParams<{
    id: string;
    review_item_id?: string;
    review_mode?: string;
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
  const { article, isLoading, tracker, refetch } = useArticleReader(id);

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
  const { collocationsMap, loadCollocations } = useCollocationLoader({
    enabled: !!article,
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
  const [masteredLookupTexts, setMasteredLookupTexts] = useState<Set<string>>(
    () => new Set(),
  );
  const [lookupLoadFailed, setLookupLoadFailed] = useState(false);
  const [isLookupBootstrapReady, setIsLookupBootstrapReady] = useState(false);
  const [reviewSessionId, setReviewSessionId] = useState<number | null>(null);
  const [isReviewSessionLoading, setIsReviewSessionLoading] = useState(false);
  const [isReviewSubmitting, setIsReviewSubmitting] = useState(false);
  const [reviewSignals, setReviewSignals] = useState<ReadingReviewSignalMap>(
    {},
  );
  const [suppressedLookupTexts, setSuppressedLookupTexts] = useState<string[]>(
    [],
  );
  const [accessToken, setAccessToken] = useState("");
  const [isAccessTokenReady, setIsAccessTokenReady] = useState(false);
  const [rawCollocationsBySentence, setRawCollocationsBySentence] = useState<
    Record<string, any[]>
  >({});
  const [isInitialContentReady, setIsInitialContentReady] = useState(false);
  const [isSettingsHydrated, setIsSettingsHydrated] = useState(
    getIsSettingsHydrated,
  );
  const effectiveMarkerModeEnabled = !isContentReviewMode && markerModeEnabled;

  const returnToReadingReview = useCallback(() => {
    router.replace(mobileRoutes.tabReview({ tab: "reading" }) as never);
  }, [router]);

  const reviewSignalsList = useMemo(
    () => Object.values(reviewSignals),
    [reviewSignals],
  );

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
      returnToReadingReview();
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
    returnToReadingReview,
    reviewItemId,
    reviewSessionId,
    reviewSignalsList,
  ]);

  const abandonContentReview = useCallback(() => {
    if (
      !isContentReviewMode ||
      reviewItemId === null ||
      reviewSessionId === null
    ) {
      return;
    }
    Alert.alert(
      "Abandon reading review?",
      "This resets the reading review item back to stage 0.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Abandon",
          style: "destructive",
          onPress: async () => {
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
          },
        },
      ],
    );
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
  const audioRef = useRef<Audio.Sound | null>(null);

  const rendererRef = useRef<NativeReadingRendererHandle | null>(null);
  const pageRendererRef = useRef<NativePageReadingRendererHandle | null>(null);
  const lastKnownSentenceIndexRef = useRef<number | null>(null);
  const pendingInitialResumeRef = useRef<InteractionHandle | null>(null);
  const resumedSourceRef = useRef<string | null>(null);
  const restorePhaseRef = useRef<ReaderRestorePhase>("idle");
  const restoreSettleCancelRef = useRef<(() => void) | null>(null);

  // Cleanup audio on unmount
  useEffect(() => {
    return () => {
      void stopTtsPlayback(audioRef.current);
      audioRef.current = null;
      restoreSettleCancelRef.current?.();
      restoreSettleCancelRef.current = null;
    };
  }, []);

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
  const tocItems = useMemo<EpubTocItem[]>(
    () => (Array.isArray(article?.metadata?.toc) ? article.metadata.toc : []),
    [article?.metadata?.toc],
  );
  const tocNavigableCount = useMemo(
    () => countNavigableEpubTocItems(tocItems),
    [tocItems],
  );
  const adjacentTocSections = useMemo(
    () => getAdjacentNavigableEpubTocItems(tocItems, articleSourceId),
    [articleSourceId, tocItems],
  );

  const suppressedLookupTextSet = useMemo(
    () => new Set(suppressedLookupTexts),
    [suppressedLookupTexts],
  );

  const resolveSentenceIndex = useCallback(
    (sentence: string) => {
      const normalizedSentence = sentence.replace(/\s+/g, " ").trim();
      if (!normalizedSentence) {
        return 0;
      }

      const index = allSentences.findIndex(
        (candidate) =>
          candidate.replace(/\s+/g, " ").trim() === normalizedSentence,
      );
      return index >= 0 ? index : 0;
    },
    [allSentences],
  );

  const loadLookupItems = useCallback(
    async (sourceId: string) => {
      const normalizedSourceId = sourceId.trim();
      if (!normalizedSourceId) {
        setLookupItems([]);
        setMasteredLookupTexts(new Set());
        setLookupLoadFailed(false);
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

        const mapped = filterOutMasteredLookupItems(
          mapReadingLookupLogsToItems(logs, resolveSentenceIndex, sourceId),
        );
        setLookupItems(mapped);
        setMasteredLookupTexts(getMasteredLookupTexts(logs));
        setLookupLoadFailed(false);
      } catch (error) {
        console.error("Failed to load reading lookup logs", error);
        setLookupItems([]);
        setMasteredLookupTexts(new Set());
        setLookupLoadFailed(true);
      }
    },
    [resolveSentenceIndex],
  );

  const handleLookupLogged = useCallback(
    (payload: LookupLoggedPayload) => {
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
      void loadLookupItems(sourceId);
    },
    [
      articleSourceId,
      autoAddLookupToReview,
      loadLookupItems,
      resolveSentenceIndex,
    ],
  );

  const explainer = useWordExplainer({ onLookupLogged: handleLookupLogged });

  const renderArticle = useMemo(
    () =>
      buildReadingRenderArticle(article, lookupItems, suppressedLookupTextSet),
    [article, lookupItems, suppressedLookupTextSet],
  );

  const readerChromeState = useMemo(
    () => getMobileReaderChromeState(renderArticle),
    [renderArticle],
  );
  const isPageReader = readerChromeState.readerMode === "page";

  const resumeAnchor = useMemo(
    () => getResumeAnchor(renderArticle),
    [renderArticle],
  );
  const resumeSentenceIndex =
    resumeAnchor?.kind === "sentence" ? resumeAnchor.index : null;
  const resumePageIndex = resumeAnchor?.kind === "page" ? resumeAnchor.index : null;
  const shouldWaitForStableInitialLoad = useMemo(
    () => shouldWaitForStableInitialReaderLoad(resumeAnchor),
    [resumeAnchor],
  );

  useEffect(() => {
    setIsInitialContentReady(false);
    setRawCollocationsBySentence({});
  }, [article?.source_id]);

  useEffect(() => {
    // Wait for persisted settings before the first WebView paint so a late
    // hydration pass cannot replace the HTML source mid-resume.
    setIsSettingsHydrated(getIsSettingsHydrated());

    const unsubscribeHydrate = settingsPersist?.onHydrate?.(() => {
      setIsSettingsHydrated(false);
    });
    const unsubscribeFinish = settingsPersist?.onFinishHydration?.(() => {
      setIsSettingsHydrated(true);
    });

    return () => {
      unsubscribeHydrate?.();
      unsubscribeFinish?.();
    };
  }, []);

  useEffect(() => {
    setLookupVisible(false);
    setMarkerModeEnabled(false);
    setLookupItems([]);
    setMasteredLookupTexts(new Set());
    setLookupLoadFailed(false);
    setIsLookupBootstrapReady(false);
    setSuppressedLookupTexts([]);
    setReviewSignals({});
    setIsAccessTokenReady(false);
    pendingInitialResumeRef.current?.cancel?.();
    pendingInitialResumeRef.current = null;
    lastKnownSentenceIndexRef.current = null;
    resumedSourceRef.current = null;
    restorePhaseRef.current = "idle";
    restoreSettleCancelRef.current?.();
    restoreSettleCancelRef.current = null;
  }, [articleSourceId]);

  useEffect(() => {
    let cancelled = false;

    if (!articleSourceId) {
      setAccessToken("");
      setIsAccessTokenReady(true);
      return () => {
        cancelled = true;
      };
    }

    const loadAccessToken = async () => {
      try {
        const token = await authService.getAccessToken();
        if (!cancelled) {
          setAccessToken(token?.trim() || "");
        }
      } catch {
        if (!cancelled) {
          setAccessToken("");
        }
      } finally {
        if (!cancelled) {
          setIsAccessTokenReady(true);
        }
      }
    };

    void loadAccessToken();

    return () => {
      cancelled = true;
    };
  }, [articleSourceId]);

  useEffect(() => {
    let cancelled = false;

    if (!articleSourceId) {
      setIsLookupBootstrapReady(true);
      return () => {
        cancelled = true;
      };
    }

    const hydrateLookupItems = async () => {
      await loadLookupItems(articleSourceId);
      if (!cancelled) {
        setIsLookupBootstrapReady(true);
      }
    };

    void hydrateLookupItems();

    return () => {
      cancelled = true;
    };
  }, [articleSourceId, loadLookupItems]);

  useEffect(() => {
    let cancelled = false;

    const hydrateCollocationsSnapshot = async () => {
      if (!allSentences.length) {
        setRawCollocationsBySentence({});
        setIsInitialContentReady(true);
        return;
      }

      await loadCollocations(allSentences);
      if (cancelled) return;

      const next: Record<string, any[]> = {};
      allSentences.forEach((sentence) => {
        const key = hashSentenceForCache(sentence);
        next[sentence] = collocationsMap.get(key) || [];
      });
      setRawCollocationsBySentence(next);
      setIsInitialContentReady(true);
    };

    const withTimeout = async () => {
      if (shouldWaitForStableInitialLoad) {
        await hydrateCollocationsSnapshot();
        return;
      }

      const timeout = new Promise<void>((resolve) => {
        setTimeout(resolve, 800);
      });

      await Promise.race([hydrateCollocationsSnapshot(), timeout]);

      if (!cancelled) {
        setIsInitialContentReady(true);
      }
    };

    void withTimeout();

    return () => {
      cancelled = true;
    };
  }, [
    allSentences,
    loadCollocations,
    collocationsMap,
    shouldWaitForStableInitialLoad,
  ]);

  const collocationsBySentence = useMemo(() => {
    const result: Record<string, any[]> = {};
    Object.entries(rawCollocationsBySentence).forEach(([sentence, loaded]) => {
      result[sentence] = filterCollocationsByLevel(
        loaded,
        collocationDisplayLevel,
      );
    });
    return result;
  }, [rawCollocationsBySentence, collocationDisplayLevel]);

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
    () => normalizeArticleNodes(renderArticle),
    [renderArticle],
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
      return getAdjacentNavigableEpubTocItems(tocItems, edgeSourceId)[direction];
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
        return direction === "previous" ? [section, ...prev] : [...prev, section];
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
  }, [getPageSectionNeighbor, isPageReader, loadPageSection, pageSections.length]);

  const previousPageSection = isPageReader
    ? getPageSectionNeighbor("previous")
    : adjacentTocSections.previous;
  const nextPageSection = isPageReader
    ? getPageSectionNeighbor("next")
    : adjacentTocSections.next;

  const getSentenceCollocations = useCallback(
    (sentence: string) => collocationsBySentence[sentence] || [],
    [collocationsBySentence],
  );

  const markRestoreSettled = useCallback(() => {
    restoreSettleCancelRef.current?.();
    restoreSettleCancelRef.current = scheduleReaderRestoreSettled(() => {
      restorePhaseRef.current = "restored";
      restoreSettleCancelRef.current = null;
    });
  }, []);

  useEffect(() => {
    const normalizedSourceId = articleSourceId.trim();
    if (
      !normalizedSourceId ||
      !resumeAnchor ||
      resumedSourceRef.current === normalizedSourceId
    ) {
      return;
    }
    restorePhaseRef.current = "restorePending";
  }, [articleSourceId, resumeAnchor]);

  const handleVisibleSentenceChange = useCallback(
    (sentenceIndex: number) => {
      lastKnownSentenceIndexRef.current = sentenceIndex;
      if (shouldSuppressAnchorReportForRestore(restorePhaseRef.current)) {
        return;
      }
      tracker.onSentenceView(sentenceIndex);
    },
    [tracker],
  );

  const handleVisiblePageChange = useCallback(
    (pageIndex: number, sourceId?: string) => {
      if (shouldSuppressAnchorReportForRestore(restorePhaseRef.current)) {
        return;
      }
      if (sourceId) {
        tracker.setContentSource(sourceId, "epub");
      }
      tracker.onPageView(pageIndex);
    },
    [tracker],
  );

  const handleWordClick = (word: string, sentence: string) => {
    const normalizedText = word.toLowerCase().trim();
    const normalizedSourceId = articleSourceId.trim();
    const sentenceIndex = resolveSentenceIndex(sentence);

    trackEvent({
      event_name: "reading_word_tap",
      module: "reading",
      action: "word_tap",
      source_type: "reading",
      content_id: id,
      attributes: { word },
    });
    tracker.onWordClick();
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

    if (optimisticLookupInput) {
      setLookupItems((prev) => upsertLookupItem(prev, optimisticLookupInput));
      setLookupLoadFailed(false);
    }

    if (
      !shouldOpenDictionaryForReadingTap({
        markerModeEnabled: effectiveMarkerModeEnabled,
        isContentReviewMode,
      })
    ) {
      if (!optimisticLookupInput) {
        return;
      }

      void apiPost("/api/vocabulary/log", {
        word: optimisticLookupInput.text,
        context_sentence: sentence,
        source_type: "epub",
        source_id: optimisticLookupInput.sourceId,
      })
        .then((response) => {
          const lookupId =
            response && typeof response.id === "number" ? response.id : null;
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
        explainer.prefetchContextExplanation(
          optimisticLookupInput.text,
          sentence,
          "default",
        );
      }
      return;
    }

    setModalVisible(true);

    explainer.handleWordClick(word, sentence, undefined, {
      sourceType: "epub",
      sourceId: normalizedSourceId || null,
    });

    if (isContentReviewMode && normalizedSourceId) {
      setReviewSignals((prev) =>
        addReadingReviewSignal(prev, {
          sourceId: normalizedSourceId,
          sentenceIndex,
          sentence,
          text: normalizedText,
        }),
      );
    }
  };

  const handleSentenceClick = (text: string, unclearInfo?: any) => {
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
  };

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

  const playTtsAudio = useCallback(async (text: string) => {
    if (!text) return;
    try {
      audioRef.current = await playAuthenticatedTts(text, audioRef.current);
    } catch (e) {
      console.error("TTS playback failed", e);
    }
  }, []);

  const handleMarkAsKnown = useCallback(async (word: string) => {
    const lowerWord = word.toLowerCase().trim().replace(/\s+/g, " ");
    setLookupItems((prev) => removeKnownLookupItems(prev, lowerWord));
    setMasteredLookupTexts((prev) => new Set([...prev, lowerWord]));
    setSuppressedLookupTexts((prev) =>
      addSuppressedReadingHighlight(prev, lowerWord),
    );
    try {
      await proficiencyApi.updateWordStatus(lowerWord, "mastered");
      handleCloseModal();
    } catch (e) {
      console.error("Failed to mark as known", e);
      Alert.alert("Error", "Failed to mark word as known");
    }
  }, []);

  const handleAddToReview = useCallback(async (word: string) => {
    const lowerWord = word.toLowerCase();
    try {
      await proficiencyApi.updateWordStatus(lowerWord, "learning");
      handleCloseModal();
    } catch (e) {
      console.error("Failed to add word to review", e);
      Alert.alert("Error", "Failed to add word to review");
    }
  }, []);

  const handleCloseModal = () => {
    setModalVisible(false);
    explainer.closeInspector();
  };

  const handleLookupPress = useCallback((item: ReadingLookupItem) => {
    setLookupVisible(false);
    lastKnownSentenceIndexRef.current = item.sentenceIndex;
    rendererRef.current?.jumpToSentence(item.sentenceIndex);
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

      setLookupItems((prev) => prev.filter((entry) => entry.key !== item.key));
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
        setSuppressedLookupTexts((prev) =>
          prev.filter((entry) => entry !== normalizedText),
        );
        Alert.alert("Error", "Failed to delete lookup record.");
      }
    },
    [lookupItems, refetch],
  );

  const readerBootstrapReady = isReaderBootstrapReady({
    isInitialContentReady,
    shouldWaitForStableInitialLoad,
    isAccessTokenReady,
    isLookupBootstrapReady,
    isSettingsHydrated,
  });

  useEffect(() => {
    const normalizedSourceId = articleSourceId.trim();
    if (isPageReader || !readerBootstrapReady || !normalizedSourceId) {
      return;
    }

    const restorePlan = getReaderLoadRestorePlan({
      currentSentenceIndex: null,
      resumeAnchor,
      hasAppliedResume: resumedSourceRef.current === normalizedSourceId,
      shouldRestoreCurrentSentence: false,
    });

    if (restorePlan === null) {
      return;
    }

    const applyRestore = () => {
      pendingInitialResumeRef.current = null;
      restorePhaseRef.current = "restoring";
      rendererRef.current?.jumpToSentence(restorePlan.sentenceIndex, {
        animated: restorePlan.behavior !== "auto",
      });

      lastKnownSentenceIndexRef.current = restorePlan.sentenceIndex;

      if (
        resumeSentenceIndex !== null &&
        restorePlan.sentenceIndex === resumeSentenceIndex
      ) {
        resumedSourceRef.current = normalizedSourceId;
      }
      markRestoreSettled();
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
    articleSourceId,
    isPageReader,
    markRestoreSettled,
    readerBootstrapReady,
    resumeAnchor,
    resumeSentenceIndex,
  ]);

  useEffect(() => {
    const normalizedSourceId = articleSourceId.trim();
    if (
      !isPageReader ||
      !readerBootstrapReady ||
      resumePageIndex === null ||
      !normalizedSourceId ||
      resumedSourceRef.current === normalizedSourceId
    ) {
      return;
    }

    restorePhaseRef.current = "restoring";
    resumedSourceRef.current = normalizedSourceId;
    markRestoreSettled();
  }, [
    articleSourceId,
    isPageReader,
    markRestoreSettled,
    readerBootstrapReady,
    resumePageIndex,
  ]);

  if (isLoading || !article || !readerBootstrapReady) {
    return (
      <View
        className="flex-1 justify-center items-center bg-bg-base"
        style={surfaceStyles.page}
      >
        <ActivityIndicator size="large" color="#1b1f24" />
      </View>
    );
  }

  return (
    <SafeAreaView className="flex-1 bg-bg-base" style={surfaceStyles.page}>
      <Stack.Screen options={{ headerShown: false }} />

      {/* Toolbar */}
      <View
        className="min-h-14 flex-row items-center justify-between px-3 border-b border-border-default bg-bg-base z-10"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <TouchableOpacity
          onPress={() => router.back()}
          className="-ml-1 flex-row items-center rounded-lg border border-border-default bg-bg-surface px-2 py-1.5"
          style={nativeWindFallbacks.borderDefault}
        >
          <ChevronLeft color="#4b5563" size={16} />
          <Text className="text-text-secondary font-bold uppercase tracking-wider text-[10px]">
            Back
          </Text>
        </TouchableOpacity>

        <View className="mx-2 flex-1 flex-row items-center justify-center">
          {readerChromeState.showTextLearningControls ? (
            <View
              className="flex-row items-center rounded-xl border border-border-default bg-bg-surface p-1"
              style={nativeWindFallbacks.borderDefault}
            >
              <View className="max-w-[92px] px-2">
                <Text
                  className="text-text-muted font-mono uppercase tracking-wider text-[9px]"
                  numberOfLines={1}
                >
                  Wordbook
                </Text>
                <Text className="text-accent-primary font-bold text-[10px]">
                  {visibleHighlightSet.size} matches
                </Text>
              </View>

              <View className="h-4 w-px bg-border-default" />

              <TouchableOpacity
                className="rounded-lg p-1.5"
                style={
                  showHighlights
                    ? { backgroundColor: "rgba(181, 118, 20, 0.14)" }
                    : undefined
                }
                onPress={() => setShowHighlights((prev) => !prev)}
              >
                <Zap color={showHighlights ? "#b57614" : "#6b7280"} size={15} />
              </TouchableOpacity>

              <TouchableOpacity
                className="rounded-lg p-1.5"
                style={
                  effectiveMarkerModeEnabled
                    ? { backgroundColor: "rgba(181, 118, 20, 0.12)" }
                    : undefined
                }
                disabled={isContentReviewMode}
                onPress={() => setMarkerModeEnabled((prev) => !prev)}
              >
                <Highlighter
                  color={
                    effectiveMarkerModeEnabled
                      ? "#b57614"
                      : isContentReviewMode
                        ? "#9ca3af"
                        : "#6b7280"
                  }
                  size={15}
                />
              </TouchableOpacity>
            </View>
          ) : (
            <View
              className="rounded-xl border border-border-default bg-bg-surface px-3 py-2"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-muted font-bold uppercase tracking-wider text-[10px]">
                Image pages
              </Text>
            </View>
          )}
        </View>

        <View className="flex-row items-center gap-2">
          {tocItems.length > 0 ? (
            <TouchableOpacity
              className="flex-row items-center rounded-lg border border-border-default bg-bg-surface px-2 py-2"
              style={nativeWindFallbacks.borderDefault}
              onPress={() => setTocVisible(true)}
            >
              <List color="#4b5563" size={15} />
              <Text className="ml-1 text-text-secondary font-bold uppercase tracking-wider text-[10px]">
                {tocNavigableCount || "TOC"}
              </Text>
            </TouchableOpacity>
          ) : null}

          {readerChromeState.showTextLearningControls &&
          readingSentenceStudySourceId ? (
            <TouchableOpacity
              className="flex-row items-center rounded-lg bg-accent-primary px-2.5 py-2"
              onPress={() => {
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
            >
              <GraduationCap color="#ffffff" size={15} />
              <Text className="ml-1 text-text-inverse font-bold uppercase tracking-wider text-[10px]">
                Study
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      {readerChromeState.showCollocationControls ? (
        <View
          className="min-h-12 flex-row items-center justify-end gap-2 border-b border-border-default bg-bg-base px-3 py-2"
          style={nativeWindFallbacks.borderBottomDefault}
        >
          <View className="flex-row items-center gap-2">
            <Text className="text-text-muted font-mono uppercase tracking-wider text-[10px]">
              Collocations
            </Text>
            <CollocationLevelSwitch
              value={collocationDisplayLevel}
              onChange={setCollocationDisplayLevel}
            />
          </View>
        </View>
      ) : null}

      {isContentReviewMode ? (
        <View
          className="border-b border-border-default bg-bg-surface px-4 py-3"
          style={nativeWindFallbacks.borderBottomDefault}
        >
          <Text className="text-[10px] uppercase tracking-widest text-text-muted font-bold">
            Reading Review
          </Text>
          <Text className="text-text-secondary text-xs mt-1 leading-5">
            {isReviewSessionLoading
              ? "Starting review session..."
              : reviewSessionId
                ? `Review session #${reviewSessionId} is active. ${reviewSignalsList.length} difficulty signal${reviewSignalsList.length === 1 ? "" : "s"} marked.`
                : "Review session unavailable."}
          </Text>
          <View className="flex-row gap-2 mt-3">
            <TouchableOpacity
              className="flex-1 rounded-xl bg-accent-primary px-3 py-3 items-center"
              disabled={
                reviewSessionId === null ||
                isReviewSessionLoading ||
                isReviewSubmitting
              }
              onPress={() => void completeContentReview()}
            >
              <Text className="text-text-inverse text-xs font-bold uppercase">
                Complete
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              className="flex-1 rounded-xl border border-border-default bg-bg-elevated px-3 py-3 items-center"
              style={nativeWindFallbacks.borderDefault}
              disabled={
                reviewSessionId === null ||
                isReviewSessionLoading ||
                isReviewSubmitting
              }
              onPress={abandonContentReview}
            >
              <Text className="text-text-secondary text-xs font-bold uppercase">
                Abandon
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}

      {/* Native Reading Renderer */}
      <View className="flex-1 bg-bg-base" style={surfaceStyles.page}>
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
              nextPageSection ? pageSectionCache[nextPageSection.sourceId] || null : null
            }
            onLoadPreviousSection={() => loadAdjacentPageSection("previous")}
            onLoadNextSection={() => loadAdjacentPageSection("next")}
            onNavigateToSection={handleNavigateToSourceId}
            onImagePress={handleImagePress}
            onVisiblePageChange={handleVisiblePageChange}
          />
        ) : (
          <NativeReadingRenderer
            key={articleSourceId}
            ref={rendererRef}
            nodes={normalizedArticleNodes.nodes}
            sentenceToNodeIndex={normalizedArticleNodes.sentenceToNodeIndex}
            initialSentenceIndex={resumeSentenceIndex}
            sourceId={articleSourceId}
            baseUrl={getApiBaseUrl()}
            accessToken={accessToken}
            showHighlights={showHighlights}
            highlightSet={visibleHighlightSet}
            studyWordSet={renderArticle?.studyWordSet}
            studyPhraseSet={renderArticle?.studyPhraseSet}
            knownWords={masteredLookupTexts}
            unclearSentenceMap={renderArticle?.unclearSentenceMap}
            getCollocations={getSentenceCollocations}
            onWordPress={handleWordClick}
            onSentencePress={(text, _sentenceIndex, unclearInfo) =>
              handleSentenceClick(text, unclearInfo)
            }
            onImagePress={handleImagePress}
            onVisibleSentenceChange={handleVisibleSentenceChange}
          />
        )}
      </View>

      {readerChromeState.showTextLearningControls ? (
        <TouchableOpacity
          accessibilityLabel={formatLookupButtonLabel(lookupItems.length)}
          className="items-center gap-1 border border-r-0 border-border-default bg-bg-surface px-2 py-2"
          style={[
            nativeWindFallbacks.borderDefault,
            getReadingLookupTriggerStyle(),
          ]}
          onPress={() => setLookupVisible(true)}
        >
          <ListChecks color="#4b5563" size={17} />
          <Text className="text-text-muted font-bold text-[10px]">
            {lookupItems.length}
          </Text>
          <ChevronLeft color="#4b5563" size={15} />
        </TouchableOpacity>
      ) : null}

      {!isPageReader ? (
        <TouchableOpacity
          className="absolute bottom-6 right-4 rounded-full border border-border-default bg-bg-elevated px-3 py-2"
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
        currentSentenceContext={explainer.currentSentenceContext}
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
