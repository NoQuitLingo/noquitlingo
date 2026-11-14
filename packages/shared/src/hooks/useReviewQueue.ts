import { useCallback, useEffect, useRef, useState } from "react";
import {
  authService,
  apiErrorFromResponse,
  reviewApi,
  type CompleteReviewResponse,
  type LocalLearningSaved,
  type ReviewQueueItem,
  type ReviewStats,
  type SentenceReviewAction,
} from "@lumoralingo/api";
import { parseJSONSSEStream } from "../utils/sseParser";
import { reportSharedActionFailure } from "../utils/actionFailureFeedback";
import {
  DEFAULT_EXPLANATION_LOCALE,
  normalizeExplanationLocale,
  type ExplanationLocale,
} from "../language/explanationLanguage";
import {
  DEFAULT_LEARNING_LANGUAGE,
  normalizeLearningLanguage,
} from "../language/learningLanguage";

const REVIEW_CONTEXT_TIMEOUT_MS = 15_000;

export type ReviewItem = ReviewQueueItem;
export type { ReviewStats, SentenceReviewAction };

export type ReviewMode = "due" | "random";
export type ReviewAnswerTrigger = "explicit" | "lookup" | "help";
export type ReviewAdvanceReason =
  "next_after_answer" | "help_got_it" | "help_skipped" | "help_max_stage";

export interface ReviewObservationItem {
  id: string;
  sourceId: string;
  sourceType?: string;
  sourceTitle?: string;
  chapterTitle?: string;
  sentenceText: string;
}

interface ReviewObservationBase {
  reviewSessionId: string;
  reviewMode: ReviewMode;
  sequence: number;
  observedAt: string;
}

interface ReviewItemObservationBase extends ReviewObservationBase {
  item: ReviewObservationItem;
}

export type ReviewQueueObservation =
  | (ReviewItemObservationBase & {
      type: "response_recorded";
      responseKind: "answer" | "correction";
      action: SentenceReviewAction;
      trigger: ReviewAnswerTrigger;
      durationMs: number;
      outcomeAuthority: "schedule_transition" | "session_state";
      result?: CompleteReviewResponse;
    })
  | (ReviewItemObservationBase & {
      type: "help_requested";
      helpStage: number;
      trigger: "explicit" | "help";
    })
  | (ReviewItemObservationBase & {
      type: "help_responded";
      response: "got_it" | "still_unclear";
      helpStage: number;
      advances: boolean;
    })
  | (ReviewItemObservationBase & {
      type: "help_skipped";
      helpStage: number;
      reason: "continue";
    })
  | (ReviewItemObservationBase & {
      type: "item_advanced";
      toItemId?: string;
      reason: ReviewAdvanceReason;
      queueCompleted: boolean;
    })
  | (ReviewItemObservationBase & {
      type: "context_visibility_changed";
      visible: boolean;
    })
  | (ReviewItemObservationBase & {
      type: "audio_played";
      target: "sentence" | "lookup_term";
      trigger: "explicit" | "auto";
    })
  | (ReviewObservationBase & {
      type: "session_started";
      initialItemCount: number;
    })
  | (ReviewObservationBase & {
      type: "session_completed";
      reviewedItemCount: number;
    })
  | (ReviewObservationBase & {
      type: "session_exited";
      reviewedItemCount: number;
      reason: "route_exit";
    });

export interface ReviewQueueOptions {
  enabled?: boolean;
  limit?: number;
  /** A chapter coordinator selects one existing item; never filter a global queue. */
  itemId?: number;
  onAdvance?: () => Promise<void>;
  learningLanguage?: string;
  explanationLocale?: ExplanationLocale;
  randomMode?: boolean;
  streamExplanation?: ReviewExplanationStreamer;
  onHelpFailure?: (error: unknown) => void;
  onAnswerAccepted?: (event: ReviewAnswerAcceptedEvent) => void;
  onObservation?: (event: ReviewQueueObservation) => void;
  createSessionId?: () => string;
}

export interface ReviewAnswerAcceptedEvent {
  kind: "answer" | "correction";
  action: SentenceReviewAction;
  trigger: ReviewAnswerTrigger;
  reviewMode: "due";
  reviewSessionId: string;
  sequence: number;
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
) => void | ReviewExplanationCleanup | Promise<void | ReviewExplanationCleanup>;

export interface ContextData {
  previous_sentence?: string | null;
  target_sentence: string;
  next_sentence?: string | null;
  source_title?: string | null;
  chapter_title?: string | null;
}

const createDefaultReviewSessionId = (): string => {
  const cryptoRef = globalThis.crypto as
    { randomUUID?: () => string } | undefined;
  if (cryptoRef?.randomUUID) return cryptoRef.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
};

const toObservationItem = (item: ReviewItem): ReviewObservationItem => ({
  id: String(item.id),
  sourceId: item.source_id,
  sourceType: item.source_type || undefined,
  sourceTitle: item.source_title || undefined,
  chapterTitle: item.chapter_title || undefined,
  sentenceText: item.sentence_text,
});

export function useReviewQueue(options: ReviewQueueOptions = {}) {
  const learningLanguage = normalizeLearningLanguage(
    options.learningLanguage ?? DEFAULT_LEARNING_LANGUAGE,
  );
  const explanationLocale = normalizeExplanationLocale(
    options.explanationLocale ?? DEFAULT_EXPLANATION_LOCALE,
  );
  const [queue, setQueue] = useState<ReviewItem[]>([]);
  const [stats, setStats] = useState<ReviewStats>({
    total_items: 0,
    due_items: 0,
    total_reviews: 0,
  });
  const [loading, setLoading] = useState(true);
  const [queueError, setQueueError] = useState<unknown>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRandomMode, setIsRandomMode] = useState(!!options.randomMode);
  const [lastResult, setLastResult] = useState<
    CompleteReviewResponse | LocalLearningSaved | null
  >(null);
  const [selectedAction, setSelectedAction] =
    useState<SentenceReviewAction | null>(null);
  const [submissionError, setSubmissionError] = useState<unknown>(null);
  const [advanceError, setAdvanceError] = useState(false);
  const submittingRef = useRef(false);
  const advancingRef = useRef(false);
  const answeringRef = useRef(false);

  const [contextData, setContextData] = useState<ContextData | null>(null);
  const [showContext, setShowContext] = useState(false);
  const [loadingContext, setLoadingContext] = useState(false);
  const [contextError, setContextError] = useState(false);
  const contextRequestIdRef = useRef(0);
  const contextAbortRef = useRef<AbortController | null>(null);
  const cancelContextRequest = useCallback(() => {
    contextRequestIdRef.current += 1;
    contextAbortRef.current?.abort();
    contextAbortRef.current = null;
  }, []);
  const activeReviewItemIdRef = useRef<number | null>(null);

  const [showHelpPanel, setShowHelpPanel] = useState(false);
  const [helpStage, setHelpStage] = useState(1);
  const [helpContent, setHelpContent] = useState("");
  const [isLoadingHelp, setIsLoadingHelp] = useState(false);
  const helpRequestIdRef = useRef(0);
  const completedHelpStage = useRef(0);
  const onHelpFailure = useRef(options.onHelpFailure);
  useEffect(() => {
    onHelpFailure.current = options.onHelpFailure;
  }, [options.onHelpFailure]);
  const helpCleanupRef = useRef<ReviewExplanationCleanup | null>(null);

  const reviewSessionIdRef = useRef<string | null>(null);
  if (!reviewSessionIdRef.current) {
    reviewSessionIdRef.current =
      options.createSessionId?.() ?? createDefaultReviewSessionId();
  }
  const [reviewSessionId, setReviewSessionId] = useState(
    reviewSessionIdRef.current,
  );
  const hasStartedSessionRef = useRef(false);
  const reviewedItemIdsRef = useRef(new Set<string>());
  const observationSequenceRef = useRef(0);
  const sessionTerminalOutcomeRef = useRef<"completed" | "exited" | null>(null);
  const queueRequestIdRef = useRef(0);
  const automaticFetchKeyRef = useRef<string | null>(null);

  const notifyObservation = useCallback(
    (event: ReviewQueueObservation) => {
      try {
        options.onObservation?.(event);
      } catch (observationError) {
        reportSharedActionFailure(observationError, {
          operation: "sentence_review.observation.record",
          severity: "warning",
        });
      }
    },
    [options.onObservation],
  );

  const startTimeRef = useRef(Date.now());
  const candidate = queue[currentIndex];
  const currentItem =
    options.enabled === false ||
    (options.itemId != null && candidate?.id !== options.itemId)
      ? undefined
      : candidate;

  // A controlled selection retires callbacks during render, before effects run.
  activeReviewItemIdRef.current = currentItem?.id ?? null;

  const resetItemState = useCallback(() => {
    cancelContextRequest();
    setContextError(false);
    setLastResult(null);
    setSelectedAction(null);
    setSubmissionError(null);
    setAdvanceError(false);
    setContextData(null);
    setShowContext(false);
    setLoadingContext(false);
    setShowHelpPanel(false);
    setHelpStage(1);
    completedHelpStage.current = 0;
    setHelpContent("");
    setIsLoadingHelp(false);
    startTimeRef.current = Date.now();
  }, [cancelContextRequest]);

  useEffect(() => {
    activeReviewItemIdRef.current = currentItem?.id ?? null;
    helpRequestIdRef.current += 1;
    helpCleanupRef.current?.();
    helpCleanupRef.current = null;
    resetItemState();
    if (currentItem?.recorded_action) {
      setSelectedAction(currentItem.recorded_action);
      setLastResult(currentItem.recorded_result ?? null);
    }
  }, [
    currentItem?.id,
    currentItem?.recorded_action,
    currentItem?.recorded_result,
    resetItemState,
  ]);

  useEffect(() => {
    return () => {
      activeReviewItemIdRef.current = null;
      cancelContextRequest();
      helpRequestIdRef.current += 1;
      helpCleanupRef.current?.();
      helpCleanupRef.current = null;
    };
  }, [cancelContextRequest]);

  const fetchQueue = useCallback(
    async (
      random = false,
      sessionMode: "new" | "continue" = "new",
      refresh = false,
    ): Promise<ReviewItem[] | null> => {
      if (options.enabled === false) return null;
      const requestId = ++queueRequestIdRef.current;
      cancelContextRequest();
      setLoadingContext(false);
      setLoading(true);
      setQueueError(null);
      try {
        const limit = options.limit || 20;
        const queueRead =
          options.itemId != null
            ? reviewApi.getItem(options.itemId).then((item) => ({
                items: [item],
                count: item.eligible === false ? 0 : 1,
              }))
            : refresh
              ? random
                ? reviewApi.getRandom(limit, { refresh: true })
                : reviewApi.getQueue(limit, { refresh: true })
              : random
                ? reviewApi.getRandom(limit)
                : reviewApi.getQueue(limit);
        const [queueData, statsData] = await Promise.all([
          queueRead,
          options.itemId != null
            ? queueRead.then((value) => ({
                total_items: 1,
                due_items: value.count,
                total_reviews: 0,
              }))
            : refresh
              ? reviewApi.getStats({ refresh: true })
              : reviewApi.getStats(),
        ]);
        if (requestId !== queueRequestIdRef.current) return null;

        const items = queueData.items || [];
        activeReviewItemIdRef.current = items[0]?.id ?? null;
        setQueue(items);
        setStats(statsData);
        setCurrentIndex(0);
        setIsRandomMode(random);
        resetItemState();

        if (sessionMode === "new") {
          const nextSessionId = hasStartedSessionRef.current
            ? (options.createSessionId?.() ?? createDefaultReviewSessionId())
            : reviewSessionIdRef.current!;
          hasStartedSessionRef.current = true;
          reviewSessionIdRef.current = nextSessionId;
          reviewedItemIdsRef.current = new Set();
          observationSequenceRef.current = 0;
          sessionTerminalOutcomeRef.current = null;
          setReviewSessionId(nextSessionId);
          notifyObservation({
            type: "session_started",
            reviewSessionId: nextSessionId,
            reviewMode: random ? "random" : "due",
            sequence: ++observationSequenceRef.current,
            observedAt: new Date().toISOString(),
            initialItemCount: items.length,
          });
        }

        return items;
      } catch (error) {
        if (requestId === queueRequestIdRef.current) {
          setQueueError(error);
          reportSharedActionFailure(error, {
            operation: "sentence_review.queue.load",
          });
        }
        return null;
      } finally {
        if (requestId === queueRequestIdRef.current) {
          setLoading(false);
        }
      }
    },
    [
      cancelContextRequest,
      notifyObservation,
      options.createSessionId,
      options.limit,
      options.itemId,
      options.enabled,
      resetItemState,
    ],
  );

  useEffect(() => {
    if (options.enabled === false) {
      queueRequestIdRef.current += 1;
      automaticFetchKeyRef.current = null;
      setQueue([]);
      setLoading(false);
      resetItemState();
      return;
    }
    const randomMode = !!options.randomMode;
    const fetchKey = `${options.itemId ?? "queue"}:${randomMode ? "random" : "due"}:${options.limit || 20}`;
    if (automaticFetchKeyRef.current === fetchKey) return;
    automaticFetchKeyRef.current = fetchKey;
    void fetchQueue(randomMode);
  }, [
    fetchQueue,
    options.limit,
    options.randomMode,
    options.itemId,
    options.enabled,
    resetItemState,
  ]);

  const refreshQueue = useCallback(
    () => fetchQueue(false, "new", true),
    [fetchQueue],
  );
  const startRandomReview = useCallback(
    () => fetchQueue(true, "new", true),
    [fetchQueue],
  );

  const handleAction = useCallback(
    async (
      action: SentenceReviewAction,
      trigger: ReviewAnswerTrigger = "explicit",
    ): Promise<boolean> => {
      if (
        !currentItem ||
        (currentItem.eligible === false && !selectedAction && !isRandomMode) ||
        isSubmitting ||
        advanceError ||
        submittingRef.current ||
        advancingRef.current ||
        sessionTerminalOutcomeRef.current ||
        activeReviewItemIdRef.current !== currentItem.id
      )
        return false;
      if (selectedAction === "forgot" && action !== "forgot") return false;

      submittingRef.current = true;
      setIsSubmitting(true);
      setSubmissionError(null);
      const durationMs = Date.now() - startTimeRef.current;
      const item = toObservationItem(currentItem);
      const sessionId = reviewSessionIdRef.current!;
      const queueRequestId = queueRequestIdRef.current;
      const isCurrent = () =>
        activeReviewItemIdRef.current === currentItem.id &&
        reviewSessionIdRef.current === sessionId &&
        queueRequestIdRef.current === queueRequestId;
      try {
        if (isRandomMode) {
          const responseKind = selectedAction ? "correction" : "answer";
          setSelectedAction(action);
          reviewedItemIdsRef.current.add(item.id);
          notifyObservation({
            type: "response_recorded",
            reviewSessionId: sessionId,
            reviewMode: "random",
            sequence: ++observationSequenceRef.current,
            observedAt: new Date().toISOString(),
            item,
            responseKind,
            action,
            trigger,
            durationMs,
            outcomeAuthority: "session_state",
          });
          return true;
        }

        const kind = lastResult ? "correction" : "answer";
        const result = lastResult
          ? await reviewApi.correct(
              currentItem.id,
              "operation_id" in lastResult
                ? (lastResult.answer_operation_id ?? lastResult.operation_id)
                : lastResult.transition_id,
              action,
              currentItem.learning_version,
            )
          : await reviewApi.complete(
              currentItem.id,
              action,
              currentItem.learning_version,
            );

        if (!isCurrent()) return false;
        setLastResult(result);
        setSelectedAction(action);
        reviewedItemIdsRef.current.add(item.id);
        if (kind === "answer") {
          setStats((current) => ({
            ...current,
            due_items: Math.max(0, current.due_items - 1),
            total_reviews: current.total_reviews + 1,
          }));
        }
        notifyObservation({
          type: "response_recorded",
          reviewSessionId: sessionId,
          reviewMode: "due",
          sequence: ++observationSequenceRef.current,
          observedAt: new Date().toISOString(),
          item,
          responseKind: kind,
          action,
          trigger,
          durationMs,
          outcomeAuthority:
            "operation_id" in result ? "session_state" : "schedule_transition",
          result: "operation_id" in result ? undefined : result,
        });
        try {
          if (!("operation_id" in result))
            options.onAnswerAccepted?.({
              kind,
              action,
              trigger,
              reviewMode: "due",
              reviewSessionId: sessionId,
              sequence: observationSequenceRef.current,
              durationMs,
              result,
            });
        } catch (telemetryError) {
          reportSharedActionFailure(telemetryError, {
            operation: "sentence_review.answer.telemetry",
            severity: "warning",
          });
        }
        return true;
      } catch (error) {
        reportSharedActionFailure(error, {
          operation: "sentence_review.answer.submit",
        });
        if (isCurrent()) setSubmissionError(error);
        return false;
      } finally {
        submittingRef.current = false;
        setIsSubmitting(false);
      }
    },
    [
      advanceError,
      currentItem,
      isRandomMode,
      isSubmitting,
      lastResult,
      notifyObservation,
      options.onAnswerAccepted,
      selectedAction,
    ],
  );

  // Advancing is separate from the answer guard: a successful save can move on
  // immediately, without waiting for selectedAction to reach the next render.
  const advanceItem = useCallback(
    async (
      reason: ReviewAdvanceReason = "next_after_answer",
    ): Promise<boolean> => {
      if (
        !currentItem ||
        advancingRef.current ||
        activeReviewItemIdRef.current !== currentItem.id ||
        sessionTerminalOutcomeRef.current
      )
        return false;

      advancingRef.current = true;
      setAdvanceError(false);
      const item = toObservationItem(currentItem);
      const sessionId = reviewSessionIdRef.current!;
      const reviewMode: ReviewMode = isRandomMode ? "random" : "due";
      const emitAdvance = (toItem: ReviewItem | undefined) => {
        const queueCompleted = !toItem;
        notifyObservation({
          type: "item_advanced",
          reviewSessionId: sessionId,
          reviewMode,
          sequence: ++observationSequenceRef.current,
          observedAt: new Date().toISOString(),
          item,
          toItemId: toItem ? String(toItem.id) : undefined,
          reason,
          queueCompleted,
        });
        if (queueCompleted) {
          if (reviewSessionIdRef.current === sessionId)
            sessionTerminalOutcomeRef.current = "completed";
          notifyObservation({
            type: "session_completed",
            reviewSessionId: sessionId,
            reviewMode,
            sequence: ++observationSequenceRef.current,
            observedAt: new Date().toISOString(),
            reviewedItemCount: reviewedItemIdsRef.current.size,
          });
        }
      };

      try {
        if (options.itemId != null) {
          try {
            await options.onAdvance?.();
            emitAdvance(undefined);
            return true;
          } catch (error) {
            if (
              reviewSessionIdRef.current === sessionId &&
              activeReviewItemIdRef.current === currentItem.id
            )
              setAdvanceError(true);
            reportSharedActionFailure(error, {
              operation: "sentence_review.scope.advance",
            });
            return false;
          }
        }
        if (currentIndex < queue.length - 1) {
          const nextItem = queue[currentIndex + 1];
          activeReviewItemIdRef.current = nextItem.id;
          resetItemState();
          setCurrentIndex(currentIndex + 1);
          emitAdvance(nextItem);
          return true;
        }
        if (isRandomMode) {
          activeReviewItemIdRef.current = null;
          setQueue([]);
          setCurrentIndex(0);
          emitAdvance(undefined);
          return true;
        }

        const nextItems = await fetchQueue(false, "continue");
        if (!nextItems) {
          if (
            reviewSessionIdRef.current === sessionId &&
            activeReviewItemIdRef.current === currentItem.id
          ) {
            setAdvanceError(true);
          }
          return false;
        }
        emitAdvance(nextItems[0]);
        return true;
      } finally {
        advancingRef.current = false;
      }
    },
    [
      currentIndex,
      currentItem,
      fetchQueue,
      isRandomMode,
      options.itemId,
      options.onAdvance,
      notifyObservation,
      queue,
      resetItemState,
    ],
  );

  const handleNext = useCallback(
    (reason: ReviewAdvanceReason = "next_after_answer") => {
      if (!selectedAction || isSubmitting || submittingRef.current) {
        return Promise.resolve(false);
      }
      return advanceItem(reason);
    },
    [advanceItem, isSubmitting, selectedAction],
  );

  const handleAnswer = useCallback(
    async (action: "remembered" | "easy"): Promise<boolean> => {
      if (answeringRef.current) return false;
      answeringRef.current = true;
      try {
        const accepted = await handleAction(action);
        if (!accepted) return false;
        await advanceItem();
        return true;
      } finally {
        answeringRef.current = false;
      }
    },
    [advanceItem, handleAction],
  );

  const toggleContext = useCallback(async () => {
    if (
      !currentItem ||
      activeReviewItemIdRef.current !== currentItem.id ||
      contextAbortRef.current
    )
      return;
    const item = toObservationItem(currentItem);
    const notifyVisibilityChanged = (visible: boolean) => {
      notifyObservation({
        type: "context_visibility_changed",
        reviewSessionId: reviewSessionIdRef.current!,
        reviewMode: isRandomMode ? "random" : "due",
        sequence: ++observationSequenceRef.current,
        observedAt: new Date().toISOString(),
        item,
        visible,
      });
    };

    if (showContext) {
      setShowContext(false);
      notifyVisibilityChanged(false);
      return;
    }
    if (contextData) {
      setShowContext(true);
      notifyVisibilityChanged(true);
      return;
    }

    const requestId = ++contextRequestIdRef.current;
    const requestItemId = currentItem.id;
    const isCurrent = () =>
      contextRequestIdRef.current === requestId &&
      activeReviewItemIdRef.current === requestItemId;
    const controller = new AbortController();
    contextAbortRef.current = controller;
    // Race the abort as well as passing the signal: auth/token preparation may
    // still be pending before fetch gets a chance to observe cancellation.
    let onAbort!: () => void;
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(new Error("Sentence context request aborted"));
      controller.signal.addEventListener("abort", onAbort, { once: true });
    });
    const timeout = setTimeout(
      () => controller.abort(),
      REVIEW_CONTEXT_TIMEOUT_MS,
    );
    setLoadingContext(true);
    setContextError(false);
    try {
      const data = await Promise.race([
        reviewApi.getContext(requestItemId, { signal: controller.signal }),
        aborted,
      ]);
      if (!isCurrent()) return;
      setContextData(data);
      setShowContext(true);
      notifyVisibilityChanged(true);
    } catch (error) {
      if (!isCurrent()) return;
      setContextError(true);
      reportSharedActionFailure(error, {
        operation: "sentence_review.context.load",
        severity: "warning",
      });
    } finally {
      clearTimeout(timeout);
      controller.signal.removeEventListener("abort", onAbort);
      if (contextAbortRef.current === controller)
        contextAbortRef.current = null;
      if (isCurrent()) setLoadingContext(false);
    }
  }, [contextData, currentItem, isRandomMode, notifyObservation, showContext]);

  const streamExplanation = useCallback(
    async (stage: number) => {
      if (!currentItem) return;

      const currentRequestId = ++helpRequestIdRef.current;
      setIsLoadingHelp(true);
      setHelpStage(stage);
      const request = buildExplanationRequest(
        currentItem,
        stage,
        learningLanguage,
        explanationLocale,
      );
      let isCustomStreamer = false;
      let hasReportedStreamFailure = false;
      let receivedText = "";

      try {
        const isCurrent = () =>
          helpRequestIdRef.current === currentRequestId &&
          activeReviewItemIdRef.current === currentItem.id;
        const onChunk = (content: string) => {
          if (isCurrent()) {
            receivedText += content;
            setHelpContent(receivedText);
          }
        };
        const onDone = () => {
          if (isCurrent() && !hasReportedStreamFailure) {
            completedHelpStage.current = stage;
            setIsLoadingHelp(false);
          }
        };
        const onError = (error: unknown) => {
          if (hasReportedStreamFailure || !isCurrent()) return;
          hasReportedStreamFailure = true;
          reportSharedActionFailure(error, {
            operation: "sentence_review.help.stream",
            severity: "warning",
          });
          if (isCurrent()) {
            onHelpFailure.current?.(error);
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
        if (!response.ok)
          throw await apiErrorFromResponse(response, "Explanation unavailable");
        let completed = false;
        await parseJSONSSEStream(response, {
          onChunk,
          onError,
          onDone: () => {
            completed = true;
            onDone();
          },
        });
        if (!completed && !hasReportedStreamFailure)
          onError(new Error("Incomplete explanation"));
      } catch (error) {
        if (!hasReportedStreamFailure) {
          reportSharedActionFailure(error, {
            operation: "sentence_review.help.stream",
            severity: "warning",
          });
        }
        if (
          !hasReportedStreamFailure &&
          helpRequestIdRef.current === currentRequestId &&
          activeReviewItemIdRef.current === currentItem.id
        ) {
          onHelpFailure.current?.(error);
          setIsLoadingHelp(false);
        }
      } finally {
        if (
          !isCustomStreamer &&
          helpRequestIdRef.current === currentRequestId
        ) {
          setIsLoadingHelp(false);
        }
      }
    },
    [
      currentItem,
      explanationLocale,
      learningLanguage,
      options.streamExplanation,
    ],
  );

  const ensureForgotBeforeAnswerHelp = useCallback(
    async (trigger: "lookup" | "help" = "help") => {
      if (selectedAction === "forgot") return true;
      return handleAction("forgot", trigger);
    },
    [handleAction, selectedAction],
  );

  const handleForgot = useCallback(async () => {
    if (!currentItem) return;
    const accepted =
      selectedAction === "forgot"
        ? true
        : await handleAction("forgot", "explicit");
    if (!accepted) return;
    setShowHelpPanel(true);
    notifyObservation({
      type: "help_requested",
      reviewSessionId: reviewSessionIdRef.current!,
      reviewMode: isRandomMode ? "random" : "due",
      sequence: ++observationSequenceRef.current,
      observedAt: new Date().toISOString(),
      item: toObservationItem(currentItem),
      helpStage: 1,
      trigger: "explicit",
    });
    await streamExplanation(1);
  }, [
    currentItem,
    handleAction,
    isRandomMode,
    notifyObservation,
    selectedAction,
    streamExplanation,
  ]);

  const handleHelpResponse = useCallback(
    async (understood: boolean) => {
      if (!currentItem) return;
      const advances = understood || completedHelpStage.current >= 4;
      notifyObservation({
        type: "help_responded",
        reviewSessionId: reviewSessionIdRef.current!,
        reviewMode: isRandomMode ? "random" : "due",
        sequence: ++observationSequenceRef.current,
        observedAt: new Date().toISOString(),
        item: toObservationItem(currentItem),
        response: understood ? "got_it" : "still_unclear",
        helpStage,
        advances,
      });
      if (advances) {
        await handleNext(understood ? "help_got_it" : "help_max_stage");
        return;
      }
      await streamExplanation(completedHelpStage.current + 1);
    },
    [
      currentItem,
      handleNext,
      helpStage,
      isRandomMode,
      notifyObservation,
      streamExplanation,
    ],
  );

  const handleSkipHelp = useCallback(async () => {
    if (!currentItem) return;
    notifyObservation({
      type: "help_skipped",
      reviewSessionId: reviewSessionIdRef.current!,
      reviewMode: isRandomMode ? "random" : "due",
      sequence: ++observationSequenceRef.current,
      observedAt: new Date().toISOString(),
      item: toObservationItem(currentItem),
      helpStage,
      reason: "continue",
    });
    await handleNext("help_skipped");
  }, [currentItem, handleNext, helpStage, isRandomMode, notifyObservation]);

  const retryHelp = useCallback(
    () => streamExplanation(helpStage),
    [helpStage, streamExplanation],
  );

  const recordSessionExit = useCallback(() => {
    if (!hasStartedSessionRef.current || sessionTerminalOutcomeRef.current) {
      return;
    }
    sessionTerminalOutcomeRef.current = "exited";
    notifyObservation({
      type: "session_exited",
      reviewSessionId: reviewSessionIdRef.current!,
      reviewMode: isRandomMode ? "random" : "due",
      sequence: ++observationSequenceRef.current,
      observedAt: new Date().toISOString(),
      reviewedItemCount: reviewedItemIdsRef.current.size,
      reason: "route_exit",
    });
  }, [isRandomMode, notifyObservation]);

  const recordSessionExitRef = useRef(recordSessionExit);
  useEffect(() => {
    recordSessionExitRef.current = recordSessionExit;
  }, [recordSessionExit]);
  useEffect(
    () => () => {
      recordSessionExitRef.current();
    },
    [],
  );

  const recordAudioPlayed = useCallback(
    (
      target: "sentence" | "lookup_term",
      trigger: "explicit" | "auto" = "explicit",
    ) => {
      if (!currentItem) return;
      notifyObservation({
        type: "audio_played",
        reviewSessionId: reviewSessionIdRef.current!,
        reviewMode: isRandomMode ? "random" : "due",
        sequence: ++observationSequenceRef.current,
        observedAt: new Date().toISOString(),
        item: toObservationItem(currentItem),
        target,
        trigger,
      });
    },
    [currentItem, isRandomMode, notifyObservation],
  );

  return {
    queue,
    stats,
    loading,
    queueError,
    currentItem,
    currentIndex,
    isSubmitting,
    isRandomMode,
    reviewSessionId,
    lastResult,
    selectedAction,
    submissionError,
    advanceError,
    refreshQueue,
    startRandomReview,
    handleAction,
    handleAnswer,
    handleNext,
    ensureForgotBeforeAnswerHelp,
    showContext,
    contextData,
    loadingContext,
    contextError,
    toggleContext,
    showHelpPanel,
    helpContent,
    helpStage,
    completedHelpStage: completedHelpStage.current,
    isLoadingHelp,
    handleForgot,
    handleHelpResponse,
    handleSkipHelp,
    retryHelp,
    recordAudioPlayed,
    recordSessionExit,
  };
}

function buildExplanationRequest(
  currentItem: ReviewItem,
  stage: number,
  learningLanguage: string,
  explanationLocale: ExplanationLocale,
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
        learning_language: learningLanguage,
        explanation_locale: explanationLocale,
        style:
          stage === 1
            ? "brief"
            : stage === 2
              ? "default"
              : stage === 3
                ? "simple"
                : "deep",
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
      workflow: "sentence_study",
      stage,
      learning_language: learningLanguage,
      explanation_locale: explanationLocale,
    },
  };
}
