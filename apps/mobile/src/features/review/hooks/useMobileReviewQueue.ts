import { useCallback, useMemo } from "react";
import { usageFailureFromPayload } from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { playMobileHaptic } from "../../../lib/mobileHaptics";
import {
  buildReviewObservationAnalyticsEvent,
  getActionFailureFeedback,
  resolveReviewSourceType,
  useReviewQueue,
  type ReviewAnswerAcceptedEvent,
  type ReviewQueueObservation,
  type ReviewExplanationStreamer,
  type ReviewQueueOptions,
} from "@lumoralingo/shared";
import { recordReviewObservationActivity } from "@lumoralingo/shared/current-activity";
import { useSettingsStore } from "@lumoralingo/store";
import EventSource from "react-native-sse";
import { buildAuthenticatedSseOptions } from "../../../lib/authenticatedSse";
import { getApiBaseUrl } from "../../../lib/platform-init";
import { trackEvent } from "../../../utils/analyticsTracker";
import { useMobileReviewActivityTracker } from "./useMobileReviewActivityTracker";

const streamMobileReviewExplanation: ReviewExplanationStreamer = async (
  request,
  handlers,
) => {
  const options = await buildAuthenticatedSseOptions({
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(request.payload),
    pollingInterval: 0,
    debug: false,
  });

  if (!handlers.isCurrent()) return;

  const es = new EventSource(`${getApiBaseUrl()}${request.endpoint}`, options);
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    es.removeAllEventListeners();
    es.close();
  };

  es.addEventListener("message", (event) => {
    if (!handlers.isCurrent()) {
      cleanup();
      return;
    }

    const data = event.data;
    if (!data) return;

    try {
      const parsed = JSON.parse(data);

      if (parsed.type === "chunk") {
        handlers.onChunk(parsed.content || "");
      } else if (parsed.type === "done") {
        handlers.onDone(parsed);
        cleanup();
      } else if (parsed.type === "error") {
        handlers.onError(
          usageFailureFromPayload(parsed) ?? new Error("Stream error"),
        );
        cleanup();
      }
    } catch (error) {
      handlers.onError(error);
      cleanup();
    }
  });

  es.addEventListener("error", (event: any) => {
    if (handlers.isCurrent()) {
      let failure: unknown = event;
      try {
        failure =
          usageFailureFromPayload(JSON.parse(event?.message ?? "")) ?? event;
      } catch {
        /* No structured body. */
      }
      handlers.onError(failure);
    }
    cleanup();
  });

  es.addEventListener("close" as any, () => {
    if (closed) return;
    closed = true;
    if (handlers.isCurrent()) {
      handlers.onError(new Error("Incomplete explanation"));
    }
  });

  return cleanup;
};

interface MobileReviewQueueOptions extends ReviewQueueOptions {
  activityEnabled?: boolean;
}

export function useMobileReviewQueue(options: MobileReviewQueueOptions = {}) {
  const learningLanguage = useSettingsStore((state) => state.learningLanguage);
  const explanationLocale = useSettingsStore(
    (state) => state.explanationLocale,
  );
  const onObservation = useCallback(
    (observation: ReviewQueueObservation) => {
      // These are accepted domain transitions, not cached state restoration.
      // Auto-advancing answers acknowledge at advance so the final answer can
      // use only the session-complete cue. Implicit lookup/help answers are quiet.
      if (observation.type === "session_completed") {
        playMobileHaptic("complete");
      } else if (
        (observation.type === "response_recorded" &&
          observation.trigger === "explicit" &&
          observation.action === "forgot") ||
        (observation.type === "help_responded" && !observation.advances) ||
        (observation.type === "item_advanced" && !observation.queueCompleted)
      ) {
        playMobileHaptic("confirm");
      }
      recordReviewObservationActivity(observation, "mobile:sentence-review");

      const analyticsEvent = buildReviewObservationAnalyticsEvent(
        observation,
        "mobile",
      );
      if (analyticsEvent) trackEvent(analyticsEvent);
      options.onObservation?.(observation);
    },
    [options.onObservation],
  );
  const onAnswerAccepted = useCallback(
    (event: ReviewAnswerAcceptedEvent) => {
      options.onAnswerAccepted?.(event);
    },
    [options.onAnswerAccepted],
  );
  const reviewQueue = useReviewQueue({
    ...options,
    onHelpFailure: (error) => {
      if (options.onHelpFailure) return options.onHelpFailure(error);
      showNativeNotice({
        message: getActionFailureFeedback(error, {
          messageDescriptor: describeMessage(
            "learning:sentenceStudy.errors.explanationUnavailableMessage",
          ),
        }).messageDescriptor,
        tone: "warning",
        dedupeKey: "sentence-review-help-failed",
      });
    },
    learningLanguage: options.learningLanguage ?? learningLanguage,
    explanationLocale:
      options.explanationLocale ?? explanationLocale ?? "en-US",
    streamExplanation:
      options.streamExplanation ?? streamMobileReviewExplanation,
    onAnswerAccepted,
    onObservation,
  });
  const reviewActivityItem = useMemo(
    () =>
      reviewQueue.currentItem
        ? {
            reviewKind: "sentence" as const,
            reviewItemId: String(reviewQueue.currentItem.id),
            reviewMode: reviewQueue.isRandomMode
              ? ("random" as const)
              : ("due" as const),
            sourceType: resolveReviewSourceType(
              reviewQueue.currentItem.source_id,
              reviewQueue.currentItem.source_type,
            ),
            sourceId: reviewQueue.currentItem.source_id,
            reviewSessionId: reviewQueue.reviewSessionId,
          }
        : null,
    [
      reviewQueue.currentItem,
      reviewQueue.isRandomMode,
      reviewQueue.reviewSessionId,
    ],
  );
  const { recordInteraction } = useMobileReviewActivityTracker({
    item: reviewActivityItem,
    enabled: options.activityEnabled ?? true,
  });

  return {
    ...reviewQueue,
    recordReviewInteraction: recordInteraction,
  };
}
