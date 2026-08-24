import type { LearningContextResourceRef } from "../types";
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
}

function normalizeReviewItemId(value: string | number): string {
  const id = String(value).trim();
  if (!id) throw new TypeError("reviewItemId must be non-empty.");
  return id;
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
  },
} as const;
