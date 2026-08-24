import type { LearningContextResourceRef } from "../types";
import { createDomainContextEvent } from "./eventFactory";

interface ReadingLookupInput {
  sourceId: string;
  surfaceId?: string;
  resource: LearningContextResourceRef;
  term: string;
  sentenceIndex?: number;
  sentence?: string;
  keyWord?: string;
  observedAt?: string;
  id?: string;
}

export const readingContext = {
  events: {
    lookup(input: ReadingLookupInput) {
      const term = input.term.trim();
      if (!term) throw new TypeError("term must be a non-empty string.");
      return createDomainContextEvent({
        id: input.id,
        type: "reading.lookup.v1",
        domain: "reading",
        sourceId: input.sourceId,
        surfaceId: input.surfaceId,
        resource: input.resource,
        observedAt: input.observedAt,
        payload: {
          term,
          sentenceIndex:
            typeof input.sentenceIndex === "number" &&
            Number.isFinite(input.sentenceIndex)
              ? Math.max(0, Math.floor(input.sentenceIndex))
              : undefined,
          sentence: input.sentence?.trim() || undefined,
          keyWord: input.keyWord?.trim() || undefined,
        },
      });
    },
  },
} as const;
