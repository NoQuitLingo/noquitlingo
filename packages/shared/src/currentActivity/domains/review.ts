import type {
  ReviewAnswerTrigger,
  ReviewQueueObservation,
} from "../../hooks/useReviewQueue";
import type { ActivityFactV1, ActivityResourceRef } from "../types";
import { defineActivityDomain } from "./definition";
import { publishDomainActivityFact } from "./factFactory";

interface ReviewBaseInput {
  sourceId: string;
  resource: ActivityResourceRef;
  reviewItemId: string | number;
  sentence?: string;
  occurredAt?: string;
  id?: string;
}

interface ReviewSessionBaseInput {
  sourceId: string;
  reviewSessionId: string;
  reviewMode: string;
  sequence: number;
  occurredAt?: string;
  id?: string;
}

export const reviewActivityDefinition = defineActivityDomain({
  domain: "review",
  facts: {
    lookupOpened: {
      type: "review.lookup_opened.v1",
      projection: "recent_action",
      analytics: "specialized_pipeline",
      privacy: "local_content",
      test: "lookup begins from the current Review item",
    },
    responseRecorded: {
      type: "review.response_recorded.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "local_content",
      test: "due response follows accepted backend transition",
    },
    helpRequested: {
      type: "review.help_requested.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "help fact follows successful entry into assistance",
    },
    helpResponse: {
      type: "review.help_response.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "assisted got-it retains initial unclear semantics",
    },
    helpSkipped: {
      type: "review.help_skipped.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "skip is recorded once after state transition",
    },
    itemAdvanced: {
      type: "review.item_advanced.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "advance follows confirmed queue movement",
    },
    contextRevealed: {
      type: "review.context_revealed.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "local_content",
      test: "only hidden-to-visible transitions are recorded",
    },
    audioPlayed: {
      type: "review.audio_played.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "target and explicit/auto trigger remain distinct",
    },
    sessionStarted: {
      type: "review.session_started.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "session starts once with stable id and sequence",
    },
    sessionCompleted: {
      type: "review.session_completed.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "completion is terminal and deduplicated",
    },
    sessionExited: {
      type: "review.session_exited.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "started unfinished session exits once",
    },
  },
  capabilities: {
    activeReview: {
      projection: "ongoing",
      authority: "loaded Review queue and current accepted item state",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "journey",
      test: "mode, item, phase, context, and assistance remain bounded",
    },
    contextualLookup: {
      projection: "ongoing_and_recent",
      authority: "confirmed Review selection and opened lookup surface",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["lookupOpened"],
      coverage: "journey",
      test: "lookup preserves Review item, term, and sentence target",
    },
    answer: {
      projection: "ongoing_and_recent",
      authority: "accepted schedule transition or Review session state",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["responseRecorded", "itemAdvanced"],
      coverage: "journey",
      test: "answer, correction, authority, transition, and advance are exact",
    },
    assistance: {
      projection: "ongoing_and_recent",
      authority: "applied Review assistance transition",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["helpRequested", "helpResponse", "helpSkipped"],
      coverage: "journey",
      test: "stage, response, skip, and advance result remain explicit",
    },
    contextReveal: {
      projection: "ongoing_and_recent",
      authority: "hidden-to-visible Review context transition",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["contextRevealed"],
      coverage: "journey",
      test: "duplicate visible state does not create another action",
    },
    audioPlayback: {
      projection: "recent_action",
      authority: "accepted Review audio playback request",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["audioPlayed"],
      coverage: "journey",
      test: "sentence and lookup targets plus explicit or auto trigger are distinct",
    },
    sessionLifecycle: {
      projection: "ongoing_and_recent",
      authority: "accepted Review session lifecycle transition",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["sessionStarted", "sessionCompleted", "sessionExited"],
      coverage: "journey",
      test: "start, completion, and unfinished exit are terminal and deduplicated",
    },
    progressPersistence: {
      projection: "none",
      authority: "Review progress and signal autosave",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "none",
      test: "autosave does not duplicate accepted Review outcomes",
      reason:
        "Progress persistence is Domain Evidence; accepted answers and session outcomes are projected separately.",
    },
  },
} as const);

function itemId(value: string | number): string {
  const result = String(value).trim();
  if (!result) throw new TypeError("reviewItemId must be non-empty.");
  return result;
}

function sessionId(value: string): string {
  const result = value.trim();
  if (!result) throw new TypeError("reviewSessionId must be non-empty.");
  return result;
}

function positive(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 1) {
    throw new TypeError(`${name} must be positive.`);
  }
  return Math.floor(value);
}

function nonNegative(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError(`${name} must be non-negative.`);
  }
  return Math.floor(value);
}

function reviewResource(
  observation: Exclude<
    ReviewQueueObservation,
    {
      type: "session_started" | "session_completed" | "session_exited";
    }
  >,
): ActivityResourceRef {
  return {
    type: "review_set",
    id: observation.item.sourceId || observation.item.id,
    sourceId: observation.item.id,
    title: observation.item.sourceTitle,
  };
}

function publishItemFact(
  key:
    | "lookupOpened"
    | "responseRecorded"
    | "helpRequested"
    | "helpResponse"
    | "helpSkipped"
    | "itemAdvanced"
    | "contextRevealed"
    | "audioPlayed",
  input: ReviewBaseInput & {
    reviewSessionId?: string;
    sequence?: number;
    payload?: Record<string, unknown>;
  },
): ActivityFactV1 {
  return publishDomainActivityFact({
    definition: reviewActivityDefinition.facts[key],
    domain: "review",
    sourceId: input.sourceId,
    resource: input.resource,
    occurredAt: input.occurredAt,
    id: input.id,
    sessionId: input.reviewSessionId,
    sequence: input.sequence,
    payload: {
      reviewItemId: itemId(input.reviewItemId),
      sentence: input.sentence?.trim() || undefined,
      ...input.payload,
    },
  });
}

function publishSessionFact(
  key: "sessionStarted" | "sessionCompleted" | "sessionExited",
  input: ReviewSessionBaseInput & { payload: Record<string, unknown> },
) {
  const id = sessionId(input.reviewSessionId);
  return publishDomainActivityFact({
    definition: reviewActivityDefinition.facts[key],
    domain: "review",
    sourceId: input.sourceId,
    resource: { type: "review_set", id },
    occurredAt: input.occurredAt,
    id: input.id,
    sessionId: id,
    sequence: positive(input.sequence, "sequence"),
    payload: {
      reviewSessionId: id,
      reviewMode: input.reviewMode,
      ...input.payload,
    },
  });
}

export const reviewActivity = {
  lookupOpened(input: ReviewBaseInput & { term: string }) {
    const term = input.term.trim();
    if (!term) throw new TypeError("term must be non-empty.");
    return publishItemFact("lookupOpened", {
      ...input,
      payload: { term },
    });
  },
  responseRecorded(
    input: ReviewBaseInput & {
      action: string;
      kind: "answer" | "correction";
      durationMs?: number;
      reviewMode?: string;
      trigger?: ReviewAnswerTrigger;
      outcomeAuthority?: "schedule_transition" | "session_state";
      reviewSessionId?: string;
      sequence?: number;
      transitionId?: string | number;
    },
  ) {
    return publishItemFact("responseRecorded", {
      ...input,
      payload: {
        action: input.action.trim(),
        kind: input.kind,
        durationMs:
          typeof input.durationMs === "number" && input.durationMs >= 0
            ? Math.round(input.durationMs)
            : undefined,
        reviewMode: input.reviewMode,
        trigger: input.trigger,
        outcomeAuthority: input.outcomeAuthority,
        transitionId:
          input.transitionId === undefined
            ? undefined
            : itemId(input.transitionId),
      },
    });
  },
  helpRequested(
    input: ReviewBaseInput &
      Required<Pick<ReviewSessionBaseInput, "reviewSessionId" | "sequence">> & {
        reviewMode: string;
        helpStage: number;
        trigger: "explicit" | "help";
      },
  ) {
    return publishItemFact("helpRequested", {
      ...input,
      payload: {
        reviewMode: input.reviewMode,
        helpStage: positive(input.helpStage, "helpStage"),
        trigger: input.trigger,
      },
    });
  },
  helpResponse(
    input: ReviewBaseInput &
      Required<Pick<ReviewSessionBaseInput, "reviewSessionId" | "sequence">> & {
        reviewMode: string;
        response: "got_it" | "still_unclear";
        helpStage: number;
        advances: boolean;
      },
  ) {
    return publishItemFact("helpResponse", {
      ...input,
      payload: {
        reviewMode: input.reviewMode,
        response: input.response,
        helpStage: positive(input.helpStage, "helpStage"),
        advances: input.advances,
        initialResponse: "unclear",
      },
    });
  },
  helpSkipped(
    input: ReviewBaseInput &
      Required<Pick<ReviewSessionBaseInput, "reviewSessionId" | "sequence">> & {
        reviewMode: string;
        helpStage: number;
        reason: "continue";
      },
  ) {
    return publishItemFact("helpSkipped", {
      ...input,
      payload: {
        reviewMode: input.reviewMode,
        helpStage: positive(input.helpStage, "helpStage"),
        reason: input.reason,
      },
    });
  },
  itemAdvanced(
    input: ReviewBaseInput &
      Required<Pick<ReviewSessionBaseInput, "reviewSessionId" | "sequence">> & {
        reviewMode: string;
        toItemId?: string;
        reason: string;
        queueCompleted: boolean;
      },
  ) {
    return publishItemFact("itemAdvanced", {
      ...input,
      payload: {
        reviewMode: input.reviewMode,
        toItemId: input.toItemId?.trim() || undefined,
        reason: input.reason.trim(),
        queueCompleted: input.queueCompleted,
      },
    });
  },
  contextRevealed(
    input: ReviewBaseInput &
      Required<Pick<ReviewSessionBaseInput, "reviewSessionId" | "sequence">> & {
        reviewMode: string;
        trigger?: string;
      },
  ) {
    return publishItemFact("contextRevealed", {
      ...input,
      payload: {
        reviewMode: input.reviewMode,
        trigger: input.trigger?.trim() || undefined,
      },
    });
  },
  audioPlayed(
    input: ReviewBaseInput &
      Required<Pick<ReviewSessionBaseInput, "reviewSessionId" | "sequence">> & {
        reviewMode: string;
        target: "sentence" | "lookup_term";
        trigger: "explicit" | "auto";
      },
  ) {
    return publishItemFact("audioPlayed", {
      ...input,
      payload: {
        reviewMode: input.reviewMode,
        target: input.target,
        trigger: input.trigger,
      },
    });
  },
  sessionStarted(input: ReviewSessionBaseInput & { initialItemCount: number }) {
    return publishSessionFact("sessionStarted", {
      ...input,
      payload: {
        initialItemCount: nonNegative(
          input.initialItemCount,
          "initialItemCount",
        ),
      },
    });
  },
  sessionCompleted(
    input: ReviewSessionBaseInput & { reviewedItemCount: number },
  ) {
    return publishSessionFact("sessionCompleted", {
      ...input,
      payload: {
        reviewedItemCount: nonNegative(
          input.reviewedItemCount,
          "reviewedItemCount",
        ),
      },
    });
  },
  sessionExited(
    input: ReviewSessionBaseInput & {
      reviewedItemCount: number;
      reason: "abandoned" | "route_exit";
    },
  ) {
    return publishSessionFact("sessionExited", {
      ...input,
      payload: {
        reviewedItemCount: nonNegative(
          input.reviewedItemCount,
          "reviewedItemCount",
        ),
        reason: input.reason,
      },
    });
  },
} as const;

export function recordReviewObservationActivity(
  observation: ReviewQueueObservation,
  sourceId = "review:queue",
): ActivityFactV1 | null {
  const commonSession = {
    sourceId,
    reviewSessionId: observation.reviewSessionId,
    reviewMode: observation.reviewMode,
    sequence: observation.sequence,
    occurredAt: observation.observedAt,
  } as const;
  switch (observation.type) {
    case "session_started":
      return reviewActivity.sessionStarted({
        ...commonSession,
        initialItemCount: observation.initialItemCount,
      });
    case "session_completed":
      return reviewActivity.sessionCompleted({
        ...commonSession,
        reviewedItemCount: observation.reviewedItemCount,
      });
    case "session_exited":
      return reviewActivity.sessionExited({
        ...commonSession,
        reviewedItemCount: observation.reviewedItemCount,
        reason: observation.reason,
      });
    case "response_recorded":
      return reviewActivity.responseRecorded({
        ...commonSession,
        resource: reviewResource(observation),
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
      return reviewActivity.helpRequested({
        ...commonSession,
        resource: reviewResource(observation),
        reviewItemId: observation.item.id,
        sentence: observation.item.sentenceText,
        helpStage: observation.helpStage,
        trigger: observation.trigger,
      });
    case "help_responded":
      return reviewActivity.helpResponse({
        ...commonSession,
        resource: reviewResource(observation),
        reviewItemId: observation.item.id,
        sentence: observation.item.sentenceText,
        response: observation.response,
        helpStage: observation.helpStage,
        advances: observation.advances,
      });
    case "help_skipped":
      return reviewActivity.helpSkipped({
        ...commonSession,
        resource: reviewResource(observation),
        reviewItemId: observation.item.id,
        sentence: observation.item.sentenceText,
        helpStage: observation.helpStage,
        reason: observation.reason,
      });
    case "item_advanced":
      return reviewActivity.itemAdvanced({
        ...commonSession,
        resource: reviewResource(observation),
        reviewItemId: observation.item.id,
        sentence: observation.item.sentenceText,
        toItemId: observation.toItemId,
        reason: observation.reason,
        queueCompleted: observation.queueCompleted,
      });
    case "context_visibility_changed":
      return observation.visible
        ? reviewActivity.contextRevealed({
            ...commonSession,
            resource: reviewResource(observation),
            reviewItemId: observation.item.id,
            sentence: observation.item.sentenceText,
          })
        : null;
    case "audio_played":
      return reviewActivity.audioPlayed({
        ...commonSession,
        resource: reviewResource(observation),
        reviewItemId: observation.item.id,
        sentence: observation.item.sentenceText,
        target: observation.target,
        trigger: observation.trigger,
      });
    default: {
      const exhaustive: never = observation;
      return exhaustive;
    }
  }
}
