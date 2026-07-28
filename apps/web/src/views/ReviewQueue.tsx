import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";

import {
  createFocusedSentenceLearningContextSurface,
  useCollocationLoader,
  type LookupOrigin,
} from "@lumoralingo/shared";
import { useWordExplainer } from "../hooks/useWordExplainer";
import WordInspector from "../components/reading/WordInspector";
import { filterCollocationsByLevel } from "../components/content/shared/collocationDifficulty";
import { authFetch, ApiError } from "../api/auth";
import { useToast } from "../components/ui";
import AppTopNav from "../components/layout/AppTopNav";
import { useGlobalState } from "../context/GlobalContext";
import { usePodcast } from "../context/PodcastContext";
import { navigateBackOr } from "../utils/navigation";
import { trackEvent } from "../utils/analyticsTracker";
import {
  completeReview,
  getRandomReviewQueue,
  getReviewContext,
  getReviewQueue,
  undoReview,
} from "../utils/learningStateAdapter";
import { ReviewQueueSurface } from "./ReviewQueueSurface";
import { ReviewWorkspaceHeader } from "./reviewWorkspace/ReviewWorkspaceHeader";
import {
  playAuthenticatedTts,
  stopAndReleaseTts,
  type TtsPlaybackHandle,
} from "../utils/ttsAudio";
import { useLearningContextSource } from "../utils/learningContext";

interface ReviewQueueItem {
  id: number;
  source_id: string;
  difficulty_type: string;
  sentence_text: string;
  highlighted_items?: string[];
  repetition: number;
  interval_days: number;
}

interface ReviewQueueResponse {
  items?: ReviewQueueItem[];
}

interface ReviewContextData {
  previous_sentence?: string | null;
  target_sentence: string;
  next_sentence?: string | null;
}

interface ReviewCompleteResult {
  next_review_at: string;
  new_interval: number;
}

interface UndoState {
  mode: "undo" | "redo";
  itemId: number;
  quality: number;
  durationMs: number;
  restoredByInsertion?: boolean;
}

// API helpers for SM-2 review system
const api = {
  async getQueue(limit = 20): Promise<ReviewQueueResponse> {
    return getReviewQueue(limit);
  },
  async getRandomQueue(limit = 20): Promise<ReviewQueueResponse> {
    return getRandomReviewQueue(limit);
  },
  async complete(
    itemId: number,
    quality: number,
    durationMs = 0,
  ): Promise<ReviewCompleteResult> {
    return completeReview(itemId, quality, durationMs);
  },
  async getContext(itemId: number): Promise<ReviewContextData> {
    return getReviewContext(itemId);
  },
  async undo(): Promise<ReviewQueueItem> {
    return undoReview();
  },
};

const ReviewQueue = () => {
  const navigate = useNavigate();
  const {
    state: { settings },
  } = useGlobalState() as {
    state: {
      settings: {
        autoPronounce?: boolean;
        collocationDisplayLevel?: "basic" | "core" | "full";
      };
    };
  };
  const { currentEpisode } = usePodcast() as { currentEpisode: unknown | null };
  const [queue, setQueue] = useState<ReviewQueueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [, setLastResult] = useState<ReviewCompleteResult | null>(null);
  const [isRandomMode, setIsRandomMode] = useState(false);

  const { getCollocations, loadCollocations } = useCollocationLoader({
    prefetchAhead: 3,
  });

  useEffect(() => {
    const html = document.documentElement;
    const prevHtmlOverflow = html.style.overflow;
    const prevHtmlOverscroll = html.style.overscrollBehavior;
    const prevBodyOverflow = document.body.style.overflow;
    const prevBodyOverscroll = document.body.style.overscrollBehavior;

    html.style.overflow = "hidden";
    html.style.overscrollBehavior = "none";
    document.body.style.overflow = "hidden";
    document.body.style.overscrollBehavior = "none";

    return () => {
      html.style.overflow = prevHtmlOverflow;
      html.style.overscrollBehavior = prevHtmlOverscroll;
      document.body.style.overflow = prevBodyOverflow;
      document.body.style.overscrollBehavior = prevBodyOverscroll;
    };
  }, []);

  // Context state
  const [contextData, setContextData] = useState<ReviewContextData | null>(
    null,
  );
  const [showContext, setShowContext] = useState(false);
  const [loadingContext, setLoadingContext] = useState(false);
  const contextRequestIdRef = useRef(0);
  const activeReviewItemIdRef = useRef<number | null>(null);
  const { addToast } = useToast();

  // Help panel state
  const [showHelpPanel, setShowHelpPanel] = useState(false);
  const [helpStage, setHelpStage] = useState(1);
  const [helpContent, setHelpContent] = useState("");
  const [isLoadingHelp, setIsLoadingHelp] = useState(false);
  const helpRequestIdRef = useRef(0);

  // Word explainer hook for dictionary lookup in help panel
  const {
    selectedWord: inspectedWord,
    inspectorData,
    isInspecting,
    contextExplanation: wordExplanation,
    isExplaining: isExplainingWord,
    isPhrase,
    explainStyle,
    contextualLookupSession,
    conversation,
    openLookup,
    closeInspector,
    changeExplainStyle,
    generatedImage,
    isGeneratingImage,
    imagePrompt,
    generateImage,
  } = useWordExplainer();

  // Audio ref
  const ttsPlaybackRef = useRef<TtsPlaybackHandle | null>(null);

  // Timer state
  const [startTime, setStartTime] = useState(Date.now());

  // Undo/Redo state
  const [undoState, setUndoState] = useState<UndoState | null>(null);

  // Load queue
  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        const queueData = await api.getQueue();
        setQueue(queueData.items || []);
      } catch (e) {
        console.error("Failed to load review data:", e);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  // Current item
  const currentItem = queue[currentIndex];
  const reviewLearningContextSurface = useMemo(
    () =>
      currentItem?.sentence_text
        ? createFocusedSentenceLearningContextSurface({
            id: "web:sentence-review",
            platform: "web",
            kind: "review",
            title: "Sentence Review",
            priority: 50,
            resource: {
              type: "review_set",
              id: currentItem.source_id || String(currentItem.id),
              sourceId: String(currentItem.id),
            },
            sentences: [{ index: 0, text: currentItem.sentence_text }],
            currentSentenceIndex: 0,
            selectedLookup: inspectedWord
              ? {
                  term: inspectedWord,
                  sentenceIndex: 0,
                  sentenceText: currentItem.sentence_text,
                  sourceId: currentItem.source_id,
                }
              : undefined,
          })
        : null,
    [currentItem, inspectedWord],
  );

  useLearningContextSource(
    "web:sentence-review",
    reviewLearningContextSurface
      ? {
          surface: reviewLearningContextSurface,
          role: "primary",
          attention: "focused",
          signature: `${currentItem?.id || ""}:${inspectedWord || ""}`,
        }
      : null,
  );

  useEffect(() => {
    activeReviewItemIdRef.current = currentItem?.id ?? null;
    contextRequestIdRef.current += 1;
    setContextData(null);
    setShowContext(false);
    setLoadingContext(false);
  }, [currentItem?.id]);

  const filteredCollocations = filterCollocationsByLevel(
    getCollocations(currentItem?.sentence_text || "") || [],
    settings.collocationDisplayLevel || "core",
  ).map((item) => ({
    reasoning: item.reasoning,
    text: item.text,
    key_word: item.key_word || "",
    start_word_idx: item.start_word_idx,
    end_word_idx: item.end_word_idx,
    difficulty: item.difficulty,
    confidence: item.confidence,
  }));

  useEffect(() => {
    if (!currentItem?.sentence_text) return;
    const contextSentences = [
      currentItem.sentence_text,
      contextData?.previous_sentence,
      contextData?.target_sentence,
      contextData?.next_sentence,
    ].filter((s): s is string => Boolean(s && s.trim()));
    if (contextSentences.length > 0) {
      void loadCollocations(contextSentences);
    }
  }, [currentItem?.sentence_text, contextData, loadCollocations]);

  // Play TTS
  const playAudio = useCallback((text: string) => {
    if (!text) return;
    playAuthenticatedTts(text, ttsPlaybackRef.current)
      .then((handle) => {
        ttsPlaybackRef.current = handle;
      })
      .catch((e) => {
        // Ignore autoplay blocks (NotAllowedError)
        if (e instanceof Error && e.name === "NotAllowedError") {
          console.debug("Autoplay blocked by browser policy");
          return;
        }
        console.error(e);
      });
  }, []);

  useEffect(() => {
    return () => {
      stopAndReleaseTts(ttsPlaybackRef.current);
      ttsPlaybackRef.current = null;
    };
  }, []);

  // Wrapper for word click to handle auto-pronounce
  const handleWordClick = useCallback(
    (word: string, sentence: string, lookupOrigin?: LookupOrigin) => {
      if (!word) return;
      if (settings.autoPronounce) {
        playAudio(word);
      }
      const resourceId =
        currentItem?.source_id || String(currentItem?.id || "");
      openLookup({
        text: word,
        sentence,
        sceneKind: "review",
        source: {
          sourceType: "review",
          resourceId,
          sourceId: currentItem ? `review:${currentItem.id}` : null,
        },
        location: { sentenceIndex: 0 },
        contextWindow: [{ text: sentence, index: 0 }],
        lookupOrigin,
      });
    },
    [currentItem, openLookup, playAudio, settings.autoPronounce],
  );

  // Reset timer when item changes
  useEffect(() => {
    if (showHelpPanel || isInspecting) return;
    if (currentItem) {
      setStartTime(Date.now());
    }
  }, [
    currentItem,
    settings.autoPronounce,
    playAudio,
    showHelpPanel,
    isInspecting,
  ]);

  // Start random review
  const startRandomReview = async () => {
    setLoading(true);
    try {
      const queueData = await api.getRandomQueue();
      setQueue(queueData.items || []);
      setIsRandomMode(true);
      setCurrentIndex(0);
      setLastResult(null);
      setUndoState(null);
      setContextData(null);
      setShowContext(false);
    } catch (e) {
      console.error("Failed to start random review:", e);
    } finally {
      setLoading(false);
    }
  };

  // Handle rating selection
  const handleRating = useCallback(
    async (quality: number) => {
      if (!currentItem || isSubmitting) return;

      setIsSubmitting(true);
      try {
        if (isRandomMode) {
          await new Promise((r) => setTimeout(r, 300));
          if (currentIndex < queue.length - 1) {
            setCurrentIndex((prev) => prev + 1);
            setLastResult(null);
          } else {
            setQueue([]);
            setLastResult(null);
          }
          return;
        }

        const duration = Date.now() - startTime;
        const result = await api.complete(currentItem.id, quality, duration);
        trackEvent({
          event_name: "review_submit",
          module: "review",
          action: "rate",
          source_type: "review",
          content_id: String(currentItem.id),
          duration_ms: duration,
          attributes: { quality },
        });
        setLastResult(result);

        setUndoState({
          mode: "undo",
          itemId: currentItem.id,
          quality,
          durationMs: duration,
        });

        setShowHelpPanel(false);
        setHelpStage(1);
        setHelpContent("");
        setContextData(null);
        setShowContext(false);

        if (currentIndex < queue.length - 1) {
          setCurrentIndex((prev) => prev + 1);
        } else {
          const queueData = await api.getQueue();
          setQueue(queueData.items || []);
          setCurrentIndex(0);
        }
      } catch (e) {
        console.error("Failed to submit review:", e);
      } finally {
        setIsSubmitting(false);
      }
    },
    [
      currentItem,
      currentIndex,
      queue.length,
      isSubmitting,
      isRandomMode,
      startTime,
    ],
  );

  // Stream explanation content
  const streamExplanation = useCallback(
    async (stage: number) => {
      if (!currentItem) return;

      const currentRequestId = ++helpRequestIdRef.current;
      setIsLoadingHelp(true);
      setHelpContent("");
      setHelpStage(stage);

      const highlightItems = currentItem.highlighted_items ?? [];
      const hasHighlights = highlightItems.length > 0;

      try {
        let res;
        // Stage 1 for highlighted items still focuses on the word/collocation
        if (hasHighlights && stage === 1) {
          const text = highlightItems.join(", ");
          res = await authFetch("/api/sentence-study/explain-word", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              text,
              sentence: currentItem.sentence_text,
              style: "brief",
            }),
          });
        } else {
          // All other stages (or items without highlights) use the full sentence simplification/analysis
          res = await authFetch("/api/sentence-study/simplify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              sentence: currentItem.sentence_text,
              simplify_type: "meaning",
              stage,
              prev_sentence: contextData?.previous_sentence,
              next_sentence: contextData?.next_sentence,
            }),
          });
        }

        if (helpRequestIdRef.current !== currentRequestId) return;
        if (!res.ok) throw new Error("Failed to fetch explanation");

        if (!res.body) {
          throw new Error("Empty response body");
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let streamedText = "";

        while (true) {
          const { done, value } = await reader.read();
          if (helpRequestIdRef.current !== currentRequestId) {
            reader.cancel();
            return;
          }
          if (done) break;

          const chunk = decoder.decode(value, { stream: true });
          for (const line of chunk.split("\n")) {
            if (helpRequestIdRef.current !== currentRequestId) return;
            if (line.startsWith("data: ")) {
              const data = line.slice(6);
              if (data === "[DONE]" || data.startsWith("[ERROR]")) break;
              try {
                const parsed = JSON.parse(data);
                if (parsed.type === "chunk") {
                  streamedText += parsed.content;
                  setHelpContent(streamedText);
                }
              } catch {
                const decoded = data.replace(/\[NL\]/g, "\n");
                streamedText += decoded;
                setHelpContent(streamedText);
              }
            }
          }
        }
      } catch (e) {
        console.error("Stream explanation error:", e);
        if (helpRequestIdRef.current === currentRequestId) {
          setHelpContent("加载失败，请重试");
        }
      } finally {
        if (helpRequestIdRef.current === currentRequestId) {
          setIsLoadingHelp(false);
        }
      }
    },
    [currentItem, contextData],
  );

  const handleForgot = useCallback(() => {
    setShowHelpPanel(true);
    streamExplanation(1);
  }, [streamExplanation]);

  const handleHelpResponse = useCallback(
    async (remembered: boolean) => {
      if (remembered) {
        await handleRating(2);
      } else if (helpStage < 4) {
        streamExplanation(helpStage + 1);
      } else {
        await handleRating(1);
      }
    },
    [helpStage, handleRating, streamExplanation],
  );

  const handleRetryHelp = useCallback(() => {
    streamExplanation(helpStage);
  }, [helpStage, streamExplanation]);

  const handleSkipHelp = useCallback(async () => {
    await handleRating(1);
  }, [handleRating]);

  const toggleContext = useCallback(async () => {
    if (!currentItem) return;

    if (showContext) {
      setShowContext(false);
      return;
    }

    if (contextData) {
      setShowContext(true);
      return;
    }

    const requestId = ++contextRequestIdRef.current;
    const requestItemId = currentItem.id;
    setLoadingContext(true);
    try {
      const data = await api.getContext(requestItemId);
      if (
        contextRequestIdRef.current !== requestId ||
        activeReviewItemIdRef.current !== requestItemId
      ) {
        return;
      }
      setContextData(data);
      setShowContext(true);
    } catch (e) {
      console.error("Failed to fetch context:", e);
    } finally {
      if (contextRequestIdRef.current === requestId) {
        setLoadingContext(false);
      }
    }
  }, [currentItem, contextData, showContext]);

  const refreshQueue = useCallback(async () => {
    setLoading(true);
    setIsRandomMode(false);
    try {
      const queueData = await api.getQueue();
      setQueue(queueData.items || []);
      setCurrentIndex(0);
      setLastResult(null);
      setUndoState(null);
      setContextData(null);
      setShowContext(false);
    } catch (e) {
      console.error("Failed to refresh:", e);
    } finally {
      setLoading(false);
    }
  }, []);

  const handleUndoRedo = useCallback(async () => {
    if (loading || isSubmitting || !undoState) return;

    setIsSubmitting(true);
    try {
      if (undoState.mode === "undo") {
        try {
          const restoredItem = await api.undo();
          trackEvent({
            event_name: "review_undo",
            module: "review",
            action: "undo",
            source_type: "review",
          });
          const existingIndex = queue.findIndex(
            (item) => item.id === restoredItem.id,
          );
          if (existingIndex >= 0) {
            setCurrentIndex(existingIndex);
            setUndoState((prev) =>
              prev
                ? { ...prev, mode: "redo", restoredByInsertion: false }
                : prev,
            );
          } else {
            setQueue((prev) => [restoredItem, ...prev]);
            setCurrentIndex(0);
            setUndoState((prev) =>
              prev
                ? { ...prev, mode: "redo", restoredByInsertion: true }
                : prev,
            );
          }
          setLastResult(null);
        } catch (error) {
          if (error instanceof ApiError && error.is(404)) {
            addToast("无可撤销的历史记录", "warning");
            setUndoState(null);
          } else {
            throw error;
          }
        }
      } else if (undoState.mode === "redo") {
        const result = await api.complete(
          undoState.itemId,
          undoState.quality,
          undoState.durationMs,
        );
        setLastResult(result);
        if (undoState.restoredByInsertion) {
          setQueue((prev) => prev.slice(1));
          setCurrentIndex(0);
        } else {
          setCurrentIndex((prev) => Math.min(queue.length - 1, prev + 1));
        }
        setUndoState((prev) =>
          prev ? { ...prev, mode: "undo", restoredByInsertion: false } : prev,
        );
      }
    } catch (e) {
      console.error("Undo/Redo error:", e);
      addToast("操作失败，请重试", "error");
    } finally {
      setIsSubmitting(false);
    }
  }, [loading, isSubmitting, undoState, addToast, queue]);

  return (
    <>
      <ReviewQueueSurface
        currentItem={currentItem}
        currentIndex={currentIndex}
        queueLength={queue.length}
        loading={loading}
        hasCurrentEpisode={!!currentEpisode}
        topNavSlot={
          <>
            <AppTopNav activeTab="review" />
            <ReviewWorkspaceHeader
              activeMode="sentence"
              className="border-b border-border bg-surface-canvas/80 px-4 py-3 backdrop-blur-xl"
            />
          </>
        }
        collocations={filteredCollocations}
        contextData={contextData}
        showContext={showContext}
        loadingContext={loadingContext}
        showHelpPanel={showHelpPanel}
        helpStage={helpStage}
        helpContent={helpContent}
        isLoadingHelp={isLoadingHelp}
        isSubmitting={isSubmitting}
        isRandomMode={isRandomMode}
        undoMode={undoState?.mode ?? null}
        onBack={() => navigateBackOr(navigate)}
        onPlayAudio={playAudio}
        onToggleContext={toggleContext}
        onUndoRedo={handleUndoRedo}
        onRefreshQueue={refreshQueue}
        onStartRandomReview={startRandomReview}
        onWordClick={handleWordClick}
        onForgot={handleForgot}
        onRate={handleRating}
        onHelpResponse={handleHelpResponse}
        onRetryHelp={handleRetryHelp}
        onSkipHelp={handleSkipHelp}
      />

      {inspectedWord && (
        <WordInspector
          selectedWord={inspectedWord}
          inspectorData={inspectorData}
          isInspecting={isInspecting}
          onClose={closeInspector}
          onPlayAudio={playAudio}
          onMarkAsKnown={() => {}}
          onLookupTerm={(term, origin) =>
            handleWordClick(term, currentItem?.sentence_text ?? "", origin)
          }
          currentSentenceContext={currentItem?.sentence_text ?? ""}
          contextExplanation={wordExplanation}
          isExplaining={isExplainingWord}
          isPhrase={isPhrase}
          onExplainStyle={changeExplainStyle as unknown as () => void}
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

export default ReviewQueue;
