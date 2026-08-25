import type { ActivityResourceRef } from "../types";
import { defineActivityDomain } from "./definition";
import { publishDomainActivityFact } from "./factFactory";

interface VisualLookupInput {
  sourceId: string;
  resource: ActivityResourceRef;
  pageIndex: number;
  term: string;
  sentence?: string;
  regionId?: string;
  occurredAt?: string;
  id?: string;
}

export const visualActivityDefinition = defineActivityDomain({
  domain: "visual",
  facts: {
    pdfLookupOpened: {
      type: "pdf.lookup_opened.v1",
      projection: "recent_action",
      analytics: "specialized_pipeline",
      privacy: "local_content",
      test: "PDF lookup follows a bounded selection",
    },
    comicLookupOpened: {
      type: "comic.lookup_opened.v1",
      projection: "recent_action",
      analytics: "specialized_pipeline",
      privacy: "local_content",
      test: "Comic lookup follows a bounded OCR selection",
    },
  },
} as const);

function lookup(kind: "pdf" | "comic", input: VisualLookupInput) {
  const term = input.term.trim();
  if (!term) throw new TypeError("term must be non-empty.");
  if (!Number.isFinite(input.pageIndex) || input.pageIndex < 0) {
    throw new TypeError("pageIndex must be non-negative.");
  }
  return publishDomainActivityFact({
    definition:
      kind === "pdf"
        ? visualActivityDefinition.facts.pdfLookupOpened
        : visualActivityDefinition.facts.comicLookupOpened,
    domain: kind,
    sourceId: input.sourceId,
    resource: input.resource,
    occurredAt: input.occurredAt,
    id: input.id,
    payload: {
      pageIndex: Math.floor(input.pageIndex),
      pageNumber: Math.floor(input.pageIndex) + 1,
      term,
      sentence: input.sentence?.trim() || undefined,
      regionId: input.regionId?.trim() || undefined,
    },
  });
}

export const pdfActivity = {
  lookupOpened: (input: VisualLookupInput) => lookup("pdf", input),
} as const;

export const comicActivity = {
  lookupOpened: (input: VisualLookupInput) => lookup("comic", input),
} as const;
