import type { LearningContextResourceRef } from "../types";
import { createDomainContextEvent } from "./eventFactory";

interface SentenceStudyEventBaseInput {
  sourceId: string;
  surfaceId?: string;
  resource: LearningContextResourceRef;
  sentenceIndex: number;
  sentence?: string;
  observedAt?: string;
  id?: string;
}

interface SentenceStudyLookupInput extends SentenceStudyEventBaseInput {
  term: string;
  keyWord?: string;
}

interface SentenceStudyResponseInput extends SentenceStudyEventBaseInput {
  response: "clear" | "got_it" | "still_unclear";
  helpStage?: number;
  advances: boolean;
}

function normalizeIndex(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError("sentenceIndex must be a non-negative number.");
  }
  return Math.floor(value);
}

export const sentenceStudyContext = {
  events: {
    lookup(input: SentenceStudyLookupInput) {
      const term = input.term.trim();
      if (!term) throw new TypeError("term must be a non-empty string.");
      return createDomainContextEvent({
        id: input.id,
        type: "sentence_study.lookup.v1",
        domain: "sentence_study",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        payload: {
          term,
          keyWord: input.keyWord?.trim() || undefined,
          sentenceIndex: normalizeIndex(input.sentenceIndex),
          sentence: input.sentence?.trim() || undefined,
        },
      });
    },
    response(input: SentenceStudyResponseInput) {
      return createDomainContextEvent({
        id: input.id,
        type: "sentence_study.response.v1",
        domain: "sentence_study",
        observedAt: input.observedAt,
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        payload: {
          response: input.response,
          sentenceIndex: normalizeIndex(input.sentenceIndex),
          sentence: input.sentence?.trim() || undefined,
          helpStage:
            typeof input.helpStage === "number" &&
            Number.isFinite(input.helpStage) &&
            input.helpStage > 0
              ? Math.floor(input.helpStage)
              : undefined,
          advances: Boolean(input.advances),
        },
      });
    },
  },
} as const;
