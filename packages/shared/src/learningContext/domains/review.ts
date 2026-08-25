import type {
  ReviewAnswerTrigger,
  ReviewQueueObservation,
} from "../../hooks/useReviewQueue";
import type { ContextEventV1, LearningContextResourceRef } from "../types";
import { createDomainContextEvent } from "./eventFactory";

interface ReviewEventBaseInput {
  sourceId: string;
  surfaceId?: string;
  resource: LearningContextResourceRef;
  reviewItemId: string | number;
  sentence?: string;
  observedAt?: string;
  id?: string;
}

interface ReviewLookupInput extends ReviewEventBaseInput {
  term: string;
}

interface ReviewAnswerInput extends ReviewEventBaseInput {
  action: string;
  kind: "answer" | "correction";
  durationMs?: number;
  reviewMode?: "due" | "random" | string;
  trigger?: ReviewAnswerTrigger;
  outcomeAuthority?: "schedule_transition" | "session_state";
  reviewSessionId?: string;
  sequence?: number;
  transitionId?: string | number;
}

interface ReviewHelpRequestedInput extends ReviewEventBaseInput {
  helpStage: number;
  trigger: "explicit" | "help";
  reviewMode: "due" | "random";
  reviewSessionId: string;
  sequence: number;
}

interface ReviewHelpResponseInput extends ReviewEventBaseInput {
  response: "got_it" | "still_unclear";
  helpStage: number;
  advances: boolean;
  reviewMode: "due" | "random";
  reviewSessionId: string;
  sequence: number;
}

interface ReviewHelpSkippedInput extends ReviewEventBaseInput {
  helpStage: number;
  reason: "continue";
  reviewMode: "due" | "random";
  reviewSessionId: string;
  sequence: number;
}

interface ReviewItemAdvancedInput extends ReviewEventBaseInput {
  toItemId?: string;
  reason: string;
  queueCompleted: boolean;
  reviewMode: string;
  reviewSessionId: string;
  sequence: number;
}

interface ReviewContextRevealedInput extends ReviewEventBaseInput {
  reviewMode: string;
  reviewSessionId: string;
  sequence: number;
  trigger?: string;
}

interface ReviewAudioPlayedInput extends ReviewEventBaseInput {
  target: "sentence" | "lookup_term";
  trigger: "explicit" | "auto";
  reviewMode: string;
  reviewSessionId: string;
  sequence: number;
}

interface ReviewSessionEventInput {
  sourceId: string;
  surfaceId?: string;
  reviewSessionId: string;
  reviewMode: string;
  sequence: number;
  observedAt?: string;
  id?: string;
}

interface ReviewSessionStartedInput extends ReviewSessionEventInput {
  initialItemCount: number;
}

interface ReviewSessionCompletedInput extends ReviewSessionEventInput {
  reviewedItemCount: number;
}

interface ReviewSessionExitedInput extends ReviewSessionEventInput {
  reviewedItemCount: number;
  reason: "abandoned" | "route_exit";
}

function normalizeReviewItemId(value: string | number): string {
  const id = String(value).trim();
  if (!id) throw new TypeError("reviewItemId must be non-empty.");
  return id;
}

function normalizeSessionId(value: string): string {
  const sessionId = value.trim();
  if (!sessionId) throw new TypeError("reviewSessionId must be non-empty.");
  return sessionId;
}

function normalizeNonNegativeInteger(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError(`${name} must be a non-negative finite number.`);
  }
  return Math.round(value);
}

function normalizePositiveInteger(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 1) {
    throw new TypeError(`${name} must be a positive finite number.`);
  }
  return Math.round(value);
}

function createSessionResource(
  reviewSessionId: string,
): LearningContextResourceRef {
  return {
    type: "review_set",
    id: normalizeSessionId(reviewSessionId),
  };
}

export const reviewContext = {
  events: {
    lookup(input: ReviewLookupInput) {
      const term = input.term.trim();
      if (!term) throw new TypeError("term must be a non-empty string.");
      return createDomainContextEvent({
        id: input.id,
        type: "review.lookup.v1",
        domain: "review",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        payload: {
          reviewItemId: normalizeReviewItemId(input.reviewItemId),
          term,
          sentence: input.sentence?.trim() || undefined,
        },
      });
    },
    answerSubmitted(input: ReviewAnswerInput) {
      const action = input.action.trim();
      if (!action) throw new TypeError("action must be a non-empty string.");
      return createDomainContextEvent({
        id: input.id,
        type: "review.answer_submitted.v1",
        domain: "review",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        payload: {
          reviewItemId: normalizeReviewItemId(input.reviewItemId),
          action,
          kind: input.kind,
          reviewMode: input.reviewMode?.trim() || undefined,
          trigger: input.trigger,
          outcomeAuthority: input.outcomeAuthority,
          reviewSessionId: input.reviewSessionId
            ? normalizeSessionId(input.reviewSessionId)
            : undefined,
          sequence:
            input.sequence === undefined
              ? undefined
              : normalizePositiveInteger(input.sequence, "sequence"),
          transitionId:
            input.transitionId === undefined
              ? undefined
              : normalizeReviewItemId(input.transitionId),
          durationMs:
            typeof input.durationMs === "number" &&
            Number.isFinite(input.durationMs) &&
            input.durationMs >= 0
              ? Math.round(input.durationMs)
              : undefined,
          sentence: input.sentence?.trim() || undefined,
        },
      });
    },
    helpRequested(input: ReviewHelpRequestedInput) {
      return createDomainContextEvent({
        id: input.id,
        type: "review.help_requested.v1",
        domain: "review",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        payload: {
          reviewItemId: normalizeReviewItemId(input.reviewItemId),
          reviewSessionId: normalizeSessionId(input.reviewSessionId),
          reviewMode: input.reviewMode,
          sequence: normalizePositiveInteger(input.sequence, "sequence"),
          helpStage: normalizePositiveInteger(input.helpStage, "helpStage"),
          trigger: input.trigger,
          sentence: input.sentence?.trim() || undefined,
        },
      });
    },
    helpResponse(input: ReviewHelpResponseInput) {
      return createDomainContextEvent({
        id: input.id,
        type: "review.help_response.v1",
        domain: "review",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        payload: {
          reviewItemId: normalizeReviewItemId(input.reviewItemId),
          reviewSessionId: normalizeSessionId(input.reviewSessionId),
          reviewMode: input.reviewMode,
          sequence: normalizePositiveInteger(input.sequence, "sequence"),
          response: input.response,
          helpStage: normalizePositiveInteger(input.helpStage, "helpStage"),
          advances: input.advances,
          sentence: input.sentence?.trim() || undefined,
        },
      });
    },
    helpSkipped(input: ReviewHelpSkippedInput) {
      return createDomainContextEvent({
        id: input.id,
        type: "review.help_skipped.v1",
        domain: "review",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        payload: {
          reviewItemId: normalizeReviewItemId(input.reviewItemId),
          reviewSessionId: normalizeSessionId(input.reviewSessionId),
          reviewMode: input.reviewMode,
          sequence: normalizePositiveInteger(input.sequence, "sequence"),
          helpStage: normalizePositiveInteger(input.helpStage, "helpStage"),
          reason: input.reason,
          sentence: input.sentence?.trim() || undefined,
        },
      });
    },
    itemAdvanced(input: ReviewItemAdvancedInput) {
      return createDomainContextEvent({
        id: input.id,
        type: "review.item_advanced.v1",
        domain: "review",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        payload: {
          reviewItemId: normalizeReviewItemId(input.reviewItemId),
          toItemId: input.toItemId
            ? normalizeReviewItemId(input.toItemId)
            : undefined,
          reviewSessionId: normalizeSessionId(input.reviewSessionId),
          reviewMode: input.reviewMode,
          sequence: normalizePositiveInteger(input.sequence, "sequence"),
          reason: input.reason.trim(),
          queueCompleted: input.queueCompleted,
          sentence: input.sentence?.trim() || undefined,
        },
      });
    },
    contextRevealed(input: ReviewContextRevealedInput) {
      return createDomainContextEvent({
        id: input.id,
        type: "review.context_revealed.v1",
        domain: "review",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        payload: {
          reviewItemId: normalizeReviewItemId(input.reviewItemId),
          reviewSessionId: normalizeSessionId(input.reviewSessionId),
          reviewMode: input.reviewMode,
          sequence: normalizePositiveInteger(input.sequence, "sequence"),
          trigger: input.trigger?.trim() || undefined,
          sentence: input.sentence?.trim() || undefined,
        },
      });
    },
    audioPlayed(input: ReviewAudioPlayedInput) {
      return createDomainContextEvent({
        id: input.id,
        type: "review.audio_played.v1",
        domain: "review",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        payload: {
          reviewItemId: normalizeReviewItemId(input.reviewItemId),
          reviewSessionId: normalizeSessionId(input.reviewSessionId),
          reviewMode: input.reviewMode,
          sequence: normalizePositiveInteger(input.sequence, "sequence"),
          target: input.target,
          trigger: input.trigger,
          sentence: input.sentence?.trim() || undefined,
        },
      });
    },
    sessionStarted(input: ReviewSessionStartedInput) {
      return createDomainContextEvent({
        id: input.id,
        type: "review.session_started.v1",
        domain: "review",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: createSessionResource(input.reviewSessionId),
        payload: {
          reviewSessionId: normalizeSessionId(input.reviewSessionId),
          reviewMode: input.reviewMode,
          sequence: normalizePositiveInteger(input.sequence, "sequence"),
          initialItemCount: normalizeNonNegativeInteger(
            input.initialItemCount,
            "initialItemCount",
          ),
        },
      });
    },
    sessionCompleted(input: ReviewSessionCompletedInput) {
      return createDomainContextEvent({
        id: input.id,
        type: "review.session_completed.v1",
        domain: "review",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: createSessionResource(input.reviewSessionId),
        payload: {
          reviewSessionId: normalizeSessionId(input.reviewSessionId),
          reviewMode: input.reviewMode,
          sequence: normalizePositiveInteger(input.sequence, "sequence"),
          reviewedItemCount: normalizeNonNegativeInteger(
            input.reviewedItemCount,
            "reviewedItemCount",
          ),
        },
      });
    },
    sessionExited(input: ReviewSessionExitedInput) {
      return createDomainContextEvent({
        id: input.id,
        type: "review.session_exited.v1",
        domain: "review",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: createSessionResource(input.reviewSessionId),
        payload: {
          reviewSessionId: normalizeSessionId(input.reviewSessionId),
          reviewMode: input.reviewMode,
          sequence: normalizePositiveInteger(input.sequence, "sequence"),
          reviewedItemCount: normalizeNonNegativeInteger(
            input.reviewedItemCount,
            "reviewedItemCount",
          ),
          reason: input.reason,
        },
      });
    },
  },
} as const;

export interface ReviewObservationContextProjectionInput {
  observation: ReviewQueueObservation;
  sourceId: string;
  surfaceId?: string;
}

function observationResource(
  observation: Exclude<
    ReviewQueueObservation,
    { type: "session_started" | "session_completed" | "session_exited" }
  >,
): LearningContextResourceRef {
  return {
    type: "review_set",
    id: observation.item.sourceId || observation.item.id,
    sourceId: observation.item.id,
    title: observation.item.sourceTitle,
  };
}

export function projectReviewObservationToContextEvent({
  observation,
  sourceId,
  surfaceId,
}: ReviewObservationContextProjectionInput): ContextEventV1 | null {
  const commonSession = {
    sourceId,
    surfaceId,
    reviewSessionId: observation.reviewSessionId,
    reviewMode: observation.reviewMode,
    sequence: observation.sequence,
    observedAt: observation.observedAt,
  } as const;

  switch (observation.type) {
    case "session_started":
      return reviewContext.events.sessionStarted({
        ...commonSession,
        initialItemCount: observation.initialItemCount,
      });
    case "session_completed":
      return reviewContext.events.sessionCompleted({
        ...commonSession,
        reviewedItemCount: observation.reviewedItemCount,
      });
    case "session_exited":
      return reviewContext.events.sessionExited({
        ...commonSession,
        reviewedItemCount: observation.reviewedItemCount,
        reason: observation.reason,
      });
    case "response_recorded":
      return reviewContext.events.answerSubmitted({
        ...commonSession,
        resource: observationResource(observation),
        reviewItemId: observation.item.id,
        sentence: observation.item.sentenceText,
        action: observation.action,
        kind: observation.responseKind,
        durationMs: observation.durationMs,
        trigger: observation.trigger,
        outcomeAuthority: observation.outcomeAuthority,
        transitionId: observation.result?.transition_id,
      });
    case "help_requested":
      return reviewContext.events.helpRequested({
        ...commonSession,
        resource: observationResource(observation),
        reviewItemId: observation.item.id,
        sentence: observation.item.sentenceText,
        helpStage: observation.helpStage,
        trigger: observation.trigger,
      });
    case "help_responded":
      return reviewContext.events.helpResponse({
        ...commonSession,
        resource: observationResource(observation),
        reviewItemId: observation.item.id,
        sentence: observation.item.sentenceText,
        response: observation.response,
        helpStage: observation.helpStage,
        advances: observation.advances,
      });
    case "help_skipped":
      return reviewContext.events.helpSkipped({
        ...commonSession,
        resource: observationResource(observation),
        reviewItemId: observation.item.id,
        sentence: observation.item.sentenceText,
        helpStage: observation.helpStage,
        reason: observation.reason,
      });
    case "item_advanced":
      return reviewContext.events.itemAdvanced({
        ...commonSession,
        resource: observationResource(observation),
        reviewItemId: observation.item.id,
        sentence: observation.item.sentenceText,
        toItemId: observation.toItemId,
        reason: observation.reason,
        queueCompleted: observation.queueCompleted,
      });
    case "context_visibility_changed":
      if (!observation.visible) return null;
      return reviewContext.events.contextRevealed({
        ...commonSession,
        resource: observationResource(observation),
        reviewItemId: observation.item.id,
        sentence: observation.item.sentenceText,
      });
    case "audio_played":
      return reviewContext.events.audioPlayed({
        sourceId,
        surfaceId,
        resource: observationResource(observation),
        reviewItemId: observation.item.id,
        sentence: observation.item.sentenceText,
        reviewSessionId: observation.reviewSessionId,
        reviewMode: observation.reviewMode,
        sequence: observation.sequence,
        observedAt: observation.observedAt,
        target: observation.target,
        trigger: observation.trigger,
      });
    default: {
      const exhaustive: never = observation;
      return exhaustive;
    }
  }
}
