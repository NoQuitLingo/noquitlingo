import { useState, useEffect, useCallback, useRef } from "react";
import { authService, apiGet, apiPost } from "@lumoralingo/api";
import { parseJSONSSEStream } from "../utils/sseParser";

export interface ReviewItem {
  id: number;
  sentence_text: string;
  highlighted_items: string[];
  source_id: string;
  source_title?: string | null;
  chapter_title?: string | null;
  cover_url?: string | null;
  thumbnail_url?: string | null;
  cover?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
  } | null;
  difficulty_type: string;
  repetition: number;
  interval_days: number;
  review_log_id?: number; // For undo
}

export interface ReviewStats {
  total_items: number;
  due_items: number;
  total_reviews: number;
}

export interface ReviewQueueOptions {
  limit?: number;
  randomMode?: boolean;
  streamExplanation?: ReviewExplanationStreamer;
}

export interface ReviewExplanationRequest {
  item: ReviewItem;
  stage: number;
  endpoint: string;
  payload: Record<string, unknown>;
}

export interface ReviewExplanationHandlers {
  isCurrent: () => boolean;
  onChunk: (content: string) => void;
  onDone: (data?: unknown) => void;
  onError: (error: unknown) => void;
}

export type ReviewExplanationCleanup = () => void;

export type ReviewExplanationStreamer = (
  request: ReviewExplanationRequest,
  handlers: ReviewExplanationHandlers,
) =>
  | void
  | ReviewExplanationCleanup
  | Promise<void | ReviewExplanationCleanup>;

export interface ContextData {
  previous_sentence?: string;
  target_sentence: string;
  next_sentence?: string;
}

export function useReviewQueue(options: ReviewQueueOptions = {}) {
  // Queue State
  const [queue, setQueue] = useState<ReviewItem[]>([]);
  const [stats, setStats] = useState<ReviewStats>({
    total_items: 0,
    due_items: 0,
    total_reviews: 0,
  });
  const [loading, setLoading] = useState(true);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRandomMode, setIsRandomMode] = useState(!!options.randomMode);
  const [lastResult, setLastResult] = useState<any>(null);

  // Undo State
  const [undoState, setUndoState] = useState<{
    mode: "undo" | "redo";
    itemId: number;
    quality: number;
    durationMs: number;
    restoredByInsertion?: boolean;
  } | null>(null);

  // Context State
  const [contextData, setContextData] = useState<ContextData | null>(null);
  const [showContext, setShowContext] = useState(false);
  const [loadingContext, setLoadingContext] = useState(false);
  const contextRequestIdRef = useRef(0);
  const activeReviewItemIdRef = useRef<number | null>(null);

  // Help/Explanation State
  const [showHelpPanel, setShowHelpPanel] = useState(false);
  const [helpStage, setHelpStage] = useState(1);
  const [helpContent, setHelpContent] = useState("");
  const [isLoadingHelp, setIsLoadingHelp] = useState(false);
  const helpRequestIdRef = useRef(0);
  const helpCleanupRef = useRef<ReviewExplanationCleanup | null>(null);

  // Timer
  const [startTime, setStartTime] = useState(Date.now());

  // Current Item
  const currentItem = queue[currentIndex];

  useEffect(() => {
    activeReviewItemIdRef.current = currentItem?.id ?? null;
    contextRequestIdRef.current += 1;
    helpRequestIdRef.current += 1;
    helpCleanupRef.current?.();
    helpCleanupRef.current = null;

    if (currentItem) {
      setStartTime(Date.now());
      // Reset Item-specific state
      setContextData(null);
      setShowContext(false);
      setLoadingContext(false);
      setShowHelpPanel(false);
      setHelpStage(1);
      setHelpContent("");
    }
  }, [currentItem?.id]);

  useEffect(() => {
    return () => {
      helpRequestIdRef.current += 1;
      helpCleanupRef.current?.();
      helpCleanupRef.current = null;
    };
  }, []);

  // Load Queue
  const fetchQueue = useCallback(
    async (isRandom = false) => {
      setLoading(true);
      try {
        const endpoint = isRandom ? "/api/review/random" : "/api/review/queue";
        const limit = options.limit || 20;

        const [queueData, statsData] = await Promise.all([
          apiGet(`${endpoint}?limit=${limit}`),
          apiGet("/api/review/stats"),
        ]);

        setQueue(queueData.items || []);
        setStats(statsData);
        setCurrentIndex(0);
        setIsRandomMode(isRandom);
        setLastResult(null);
        setUndoState(null);
      } catch (e) {
        console.error("Failed to load queue:", e);
      } finally {
        setLoading(false);
      }
    },
    [options.limit],
  );

  // Initial Load
  useEffect(() => {
    fetchQueue(options.randomMode);
  }, []);

  const refreshQueue = useCallback(() => fetchQueue(false), [fetchQueue]);
  const startRandomReview = useCallback(() => fetchQueue(true), [fetchQueue]);

  // Submit Review
  const handleRating = useCallback(
    async (quality: number) => {
      if (!currentItem || isSubmitting) return;

      setIsSubmitting(true);
      try {
        if (isRandomMode) {
          // Random mode logic
          await new Promise((r) => setTimeout(r, 300));
          if (currentIndex < queue.length - 1) {
            setCurrentIndex((p) => p + 1);
          } else {
            setQueue([]); // Finished
          }
          return;
        }

        const duration = Date.now() - startTime;
        const result = await apiPost("/api/review/complete", {
          item_id: currentItem.id,
          quality,
          duration_ms: duration,
        });

        setLastResult(result);

        // Save undo state
        setUndoState({
          mode: "undo",
          itemId: currentItem.id,
          quality,
          durationMs: duration,
        });

        // Move next
        if (currentIndex < queue.length - 1) {
          setCurrentIndex((p) => p + 1);
        } else {
          // Finished batch, reload
          await fetchQueue(false);
        }
      } catch (e) {
        console.error("Submit error:", e);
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
      fetchQueue,
    ],
  );

  // Undo/Redo
  const handleUndoRedo = useCallback(async () => {
    if (!undoState || isSubmitting) return;
    setIsSubmitting(true);

    try {
      if (undoState.mode === "undo") {
        const restoredItem = (await apiPost(
          "/api/review/undo",
          {},
        )) as ReviewItem;
        const existingIndex = queue.findIndex(
          (item) => item.id === restoredItem.id,
        );
        if (existingIndex >= 0) {
          setCurrentIndex(existingIndex);
          setUndoState((prev) =>
            prev ? { ...prev, mode: "redo", restoredByInsertion: false } : null,
          );
        } else {
          setQueue((prev) => [restoredItem, ...prev]);
          setCurrentIndex(0);
          setUndoState((prev) =>
            prev ? { ...prev, mode: "redo", restoredByInsertion: true } : null,
          );
        }
        setLastResult(null);

        setStats((prev) => ({
          ...prev,
          due_items: prev.due_items + 1,
          total_reviews: Math.max(0, prev.total_reviews - 1),
        }));
      } else {
        const result = await apiPost("/api/review/complete", {
          item_id: undoState.itemId,
          quality: undoState.quality,
          duration_ms: undoState.durationMs,
        });

        setLastResult(result);

        if (undoState.restoredByInsertion) {
          setQueue((prev) => prev.slice(1));
          setCurrentIndex(0);
        } else {
          setCurrentIndex((prev) => Math.min(queue.length - 1, prev + 1));
        }
        setUndoState((prev) =>
          prev ? { ...prev, mode: "undo", restoredByInsertion: false } : null,
        );

        setStats((prev) => ({
          ...prev,
          due_items: Math.max(0, prev.due_items - 1),
          total_reviews: prev.total_reviews + 1,
        }));
      }
    } catch (e) {
      console.error("Undo/Redo error", e);
    } finally {
      setIsSubmitting(false);
    }
  }, [undoState, isSubmitting, queue]);

  // Context Logic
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
      const data = await apiGet(`/api/review/context/${requestItemId}`);
      if (
        contextRequestIdRef.current !== requestId ||
        activeReviewItemIdRef.current !== requestItemId
      ) {
        return;
      }
      setContextData(data);
      setShowContext(true);
    } catch (e) {
      console.error(e);
    } finally {
      if (contextRequestIdRef.current === requestId) {
        setLoadingContext(false);
      }
    }
  }, [showContext, contextData, currentItem]);

  // Explanation Logic
  const streamExplanation = useCallback(
    async (stage: number) => {
      if (!currentItem) return;

      const currentRequestId = ++helpRequestIdRef.current;
      setIsLoadingHelp(true);
      setHelpContent("");
      setHelpStage(stage);

      const request = buildExplanationRequest(currentItem, stage);
      let isCustomStreamer = false;

      try {
        const isCurrent = () =>
          helpRequestIdRef.current === currentRequestId &&
          activeReviewItemIdRef.current === currentItem.id;
        const onChunk = (content: string) => {
          if (isCurrent()) {
            setHelpContent((prev) => prev + content);
          }
        };
        const onDone = () => {
          if (isCurrent()) {
            setIsLoadingHelp(false);
          }
        };
        const onError = (error: unknown) => {
          console.error(error);
          if (isCurrent()) {
            setHelpContent("Loading failed. Please try again.");
            setIsLoadingHelp(false);
          }
        };

        if (options.streamExplanation) {
          isCustomStreamer = true;
          const cleanup = await options.streamExplanation(request, {
            isCurrent,
            onChunk,
            onDone,
            onError,
          });
          if (isCurrent() && cleanup) {
            helpCleanupRef.current = cleanup;
          } else if (cleanup) {
            cleanup();
          }
          return;
        }

        let res: Response;
        res = await authService.authFetch(request.endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request.payload),
        });

        if (helpRequestIdRef.current !== currentRequestId) return;
        if (!res.ok) throw new Error("Failed to fetch explanation");

        await parseJSONSSEStream(res, {
          onChunk,
          onError,
        });
      } catch (e) {
        console.error("Stream explanation error:", e);
        if (helpRequestIdRef.current === currentRequestId) {
          setHelpContent("Loading failed. Please try again.");
        }
      } finally {
        if (!isCustomStreamer && helpRequestIdRef.current === currentRequestId) {
          setIsLoadingHelp(false);
        }
      }
    },
    [currentItem, options.streamExplanation],
  );

  const handleForgot = useCallback(() => {
    setShowHelpPanel(true);
    streamExplanation(1);
  }, [streamExplanation]);

  const handleHelpResponse = useCallback(
    async (remembered: boolean) => {
      if (remembered) {
        await handleRating(2); // Hard/Remembered
      } else if (helpStage < 4) {
        streamExplanation(helpStage + 1);
      } else {
        await handleRating(1); // Forgot
      }
    },
    [helpStage, handleRating, streamExplanation],
  );

  const handleSkipHelp = useCallback(async () => {
    await handleRating(1);
  }, [handleRating]);

  return {
    queue,
    stats,
    loading,
    currentItem,
    currentIndex,
    isSubmitting,
    isRandomMode,
    lastResult,
    undoState,
    refreshQueue,
    startRandomReview,
    handleRating,
    handleUndoRedo,
    // Context
    showContext,
    contextData,
    loadingContext,
    toggleContext,
    // Help
    showHelpPanel,
    helpContent,
    helpStage,
    isLoadingHelp,
    handleForgot,
    handleHelpResponse,
    handleSkipHelp,
  };
}

function buildExplanationRequest(
  currentItem: ReviewItem,
  stage: number,
): ReviewExplanationRequest {
  const hasHighlights =
    currentItem.highlighted_items && currentItem.highlighted_items.length > 0;

  if (hasHighlights) {
    return {
      item: currentItem,
      stage,
      endpoint: "/api/sentence-study/explain-word",
      payload: {
        text: currentItem.highlighted_items.join(", "),
        sentence: currentItem.sentence_text,
        style:
          stage === 1
            ? "brief"
            : stage === 2
              ? "default"
              : stage === 3
                ? "simple"
                : "chinese_deep",
      },
    };
  }

  return {
    item: currentItem,
    stage,
    endpoint: "/api/sentence-study/simplify",
    payload: {
      sentence: currentItem.sentence_text,
      simplify_type: "meaning",
      stage,
    },
  };
}
