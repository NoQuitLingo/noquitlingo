import type {
  CompleteReviewResponse,
  ReviewQueueItem,
  SentenceReviewAction,
} from "@lumoralingo/api";

/** Historical observation contracts only. The executable numeric queue and its
 * grading hook are retired. Analytics/Current Activity still interpret retained
 * events; active target review uses useReadingTargetReview instead. */
export type ReviewItem = ReviewQueueItem;
export type { ReviewStats, SentenceReviewAction } from "@lumoralingo/api";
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
