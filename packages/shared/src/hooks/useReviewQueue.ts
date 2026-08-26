import { useCallback, useEffect, useRef, useState } from "react";
import {
  authService,
  reviewApi,
  type CompleteReviewResponse,
  type ReviewQueueItem,
  type ReviewStats,
  type SentenceReviewAction,
} from "@lumoralingo/api";
import { parseJSONSSEStream } from "../utils/sseParser";

export type ReviewItem = ReviewQueueItem;
export type { ReviewStats, SentenceReviewAction };

export interface ReviewQueueOptions {
  limit?: number;
  randomMode?: boolean;
  streamExplanation?: ReviewExplanationStreamer;
  onAnswerAccepted?: (event: ReviewAnswerAcceptedEvent) => void;
}

export interface ReviewAnswerAcceptedEvent {
  kind: "answer" | "correction";
  action: SentenceReviewAction;
  durationMs: number;
  result: CompleteReviewResponse;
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
  previous_sentence?: string | null;
  target_sentence: string;
  next_sentence?: string | null;
  source_title?: string | null;
  chapter_title?: string | null;
}

export function useReviewQueue(options: ReviewQueueOptions = {}) {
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
  const [lastResult, setLastResult] = useState<CompleteReviewResponse | null>(
    null,
  );
  const [selectedAction, setSelectedAction] =
    useState<SentenceReviewAction | null>(null);
  const [submissionError, setSubmissionError] = useState<unknown>(null);

  const [contextData, setContextData] = useState<ContextData | null>(null);
  const [showContext, setShowContext] = useState(false);
  const [loadingContext, setLoadingContext] = useState(false);
  const contextRequestIdRef = useRef(0);
  const activeReviewItemIdRef = useRef<number | null>(null);

  const [showHelpPanel, setShowHelpPanel] = useState(false);
  const [helpStage, setHelpStage] = useState(1);
  const [helpContent, setHelpContent] = useState("");
  const [isLoadingHelp, setIsLoadingHelp] = useState(false);
  const helpRequestIdRef = useRef(0);
  const helpCleanupRef = useRef<ReviewExplanationCleanup | null>(null);

  const startTimeRef = useRef(Date.now());
  const currentItem = queue[currentIndex];

  const resetItemState = useCallback(() => {
    setLastResult(null);
    setSelectedAction(null);
    setSubmissionError(null);
    setContextData(null);
    setShowContext(false);
    setLoadingContext(false);
    setShowHelpPanel(false);
    setHelpStage(1);
    setHelpContent("");
    setIsLoadingHelp(false);
    startTimeRef.current = Date.now();
  }, []);

  useEffect(() => {
    activeReviewItemIdRef.current = currentItem?.id ?? null;
    contextRequestIdRef.current += 1;
    helpRequestIdRef.current += 1;
    helpCleanupRef.current?.();
    helpCleanupRef.current = null;
    resetItemState();
  }, [currentItem?.id, resetItemState]);

  useEffect(() => {
    return () => {
      helpRequestIdRef.current += 1;
      helpCleanupRef.current?.();
      helpCleanupRef.current = null;
    };
  }, []);

  const fetchQueue = useCallback(
    async (random = false) => {
      setLoading(true);
      try {
        const limit = options.limit || 20;
        const [queueData, statsData] = await Promise.all([
          random ? reviewApi.getRandom(limit) : reviewApi.getQueue(limit),
          reviewApi.getStats(),
        ]);
        setQueue(queueData.items || []);
        setStats(statsData);
        setCurrentIndex(0);
        setIsRandomMode(random);
        resetItemState();
      } catch (error) {
        console.error("Failed to load review queue:", error);
      } finally {
        setLoading(false);
      }
    },
    [options.limit, resetItemState],
  );

  useEffect(() => {
    void fetchQueue(!!options.randomMode);
  }, [fetchQueue, options.randomMode]);

  const refreshQueue = useCallback(() => fetchQueue(false), [fetchQueue]);
  const startRandomReview = useCallback(() => fetchQueue(true), [fetchQueue]);

  const handleAction = useCallback(
    async (action: SentenceReviewAction): Promise<boolean> => {
      if (!currentItem || isSubmitting) return false;
      if (selectedAction === "forgot" && action !== "forgot") return false;

      setIsSubmitting(true);
      setSubmissionError(null);
      const durationMs = Date.now() - startTimeRef.current;
      try {
        if (isRandomMode) {
          setSelectedAction(action);
          return true;
        }

        const kind = lastResult ? "correction" : "answer";
        const result = lastResult
          ? await reviewApi.correct(
              currentItem.id,
              lastResult.transition_id,
              action,
            )
          : await reviewApi.complete(currentItem.id, action);

        setLastResult(result);
        setSelectedAction(action);
        if (kind === "answer") {
          setStats((current) => ({
            ...current,
            due_items: Math.max(0, current.due_items - 1),
            total_reviews: current.total_reviews + 1,
          }));
        }
        try {
          options.onAnswerAccepted?.({ kind, action, durationMs, result });
        } catch (telemetryError) {
          console.error(
            "Failed to record accepted Sentence Review action:",
            telemetryError,
          );
        }
        return true;
      } catch (error) {
        console.error("Failed to submit Sentence Review action:", error);
        setSubmissionError(error);
        return false;
      } finally {
        setIsSubmitting(false);
      }
    },
    [
      currentItem,
      isRandomMode,
      isSubmitting,
      lastResult,
      options,
      selectedAction,
    ],
  );

  const handleNext = useCallback(async () => {
    if (!selectedAction || isSubmitting) return;
    if (currentIndex < queue.length - 1) {
      setCurrentIndex((index) => index + 1);
      return;
    }
    if (isRandomMode) {
      setQueue([]);
      setCurrentIndex(0);
      return;
    }
    await fetchQueue(false);
  }, [
    currentIndex,
    fetchQueue,
    isRandomMode,
    isSubmitting,
    queue.length,
    selectedAction,
  ]);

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
      const data = await reviewApi.getContext(requestItemId);
      if (
        contextRequestIdRef.current !== requestId ||
        activeReviewItemIdRef.current !== requestItemId
      ) {
        return;
      }
      setContextData(data);
      setShowContext(true);
    } catch (error) {
      console.error("Failed to load Sentence Review context:", error);
    } finally {
      if (contextRequestIdRef.current === requestId) {
        setLoadingContext(false);
      }
    }
  }, [contextData, currentItem, showContext]);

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
          if (isCurrent()) setHelpContent((current) => current + content);
        };
        const onDone = () => {
          if (isCurrent()) setIsLoadingHelp(false);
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
          if (isCurrent() && typeof cleanup === "function") {
            helpCleanupRef.current = cleanup;
          } else if (typeof cleanup === "function") {
            cleanup();
          }
          return;
        }

        const response = await authService.authFetch(request.endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request.payload),
        });
        if (helpRequestIdRef.current !== currentRequestId) return;
        if (!response.ok) throw new Error("Failed to fetch explanation");
        await parseJSONSSEStream(response, { onChunk, onError });
      } catch (error) {
        console.error("Failed to stream Sentence Review help:", error);
        if (helpRequestIdRef.current === currentRequestId) {
          setHelpContent("Loading failed. Please try again.");
        }
      } finally {
        if (!isCustomStreamer && helpRequestIdRef.current === currentRequestId) {
          setIsLoadingHelp(false);
        }
      }
    },
    [currentItem, options],
  );

  const ensureForgotBeforeAnswerHelp = useCallback(async () => {
    if (selectedAction === "forgot") return true;
    return handleAction("forgot");
  }, [handleAction, selectedAction]);

  const handleForgot = useCallback(async () => {
    const accepted =
      selectedAction === "forgot" ? true : await handleAction("forgot");
    if (!accepted) return;
    setShowHelpPanel(true);
    await streamExplanation(1);
  }, [handleAction, selectedAction, streamExplanation]);

  const handleHelpResponse = useCallback(
    async (understood: boolean) => {
      if (understood || helpStage >= 4) {
        await handleNext();
        return;
      }
      await streamExplanation(helpStage + 1);
    },
    [handleNext, helpStage, streamExplanation],
  );

  const handleSkipHelp = useCallback(async () => {
    await handleNext();
  }, [handleNext]);

  const retryHelp = useCallback(() => streamExplanation(helpStage), [
    helpStage,
    streamExplanation,
  ]);

  return {
    queue,
    stats,
    loading,
    currentItem,
    currentIndex,
    isSubmitting,
    isRandomMode,
    lastResult,
    selectedAction,
    submissionError,
    refreshQueue,
    startRandomReview,
    handleAction,
    handleNext,
    ensureForgotBeforeAnswerHelp,
    showContext,
    contextData,
    loadingContext,
    toggleContext,
    showHelpPanel,
    helpContent,
    helpStage,
    isLoadingHelp,
    handleForgot,
    handleHelpResponse,
    handleSkipHelp,
    retryHelp,
  };
}

function buildExplanationRequest(
  currentItem: ReviewItem,
  stage: number,
): ReviewExplanationRequest {
  const hasHighlights = currentItem.highlighted_items.length > 0;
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
