import type { ReviewAnswerTrigger } from "../../hooks/useReviewQueue";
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
    responseRecorded: {
      type: "review.response_recorded.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "local_content",
      test: "due response follows accepted backend transition",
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
    // Canonical-reader lookup uses the Reading domain. Target-help admission
    // uses durable target evidence, not the removed Sentence queue's got-it/skip
    // events. Podcast Review and reader pronunciation remain active here.
    activeReview: {
      projection: "ongoing",
      authority: "loaded Review queue and current accepted item state",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "journey",
      test: "mode, item, phase, context, and assistance remain bounded",
    },
    answer: {
      projection: "ongoing_and_recent",
      authority: "accepted schedule transition or Review session state",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["responseRecorded", "itemAdvanced"],
      coverage: "journey",
      test: "answer, correction, authority, transition, and advance are exact",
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

function publishItemFact(
  key: "responseRecorded" | "itemAdvanced" | "contextRevealed" | "audioPlayed",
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
