import type { LearningContextResourceRef } from "../types";
import { createDomainContextEvent } from "./eventFactory";

interface VisualLookupInput {
  sourceId: string;
  surfaceId?: string;
  resource: LearningContextResourceRef;
  pageIndex: number;
  term: string;
  sentence?: string;
  regionId?: string;
  observedAt?: string;
  id?: string;
}

function createVisualLookup(
  kind: "pdf" | "comic",
  type: "pdf.lookup.v1" | "comic.lookup.v1",
  input: VisualLookupInput,
) {
  const term = input.term.trim();
  if (!term) throw new TypeError("term must be a non-empty string.");
  if (!Number.isFinite(input.pageIndex) || input.pageIndex < 0) {
    throw new TypeError("pageIndex must be a non-negative number.");
  }
  return createDomainContextEvent({
    id: input.id,
    type,
    domain: kind,
    observedAt: input.observedAt,
    sourceId: input.sourceId,
    surfaceId: input.surfaceId,
    resource: input.resource,
    payload: {
      pageIndex: Math.floor(input.pageIndex),
      pageNumber: Math.floor(input.pageIndex) + 1,
      term,
      sentence: input.sentence?.trim() || undefined,
      regionId: input.regionId?.trim() || undefined,
    },
  });
}

export const pdfContext = {
  events: {
    lookup: (input: VisualLookupInput) =>
      createVisualLookup("pdf", "pdf.lookup.v1", input),
  },
} as const;

export const comicContext = {
  events: {
    lookup: (input: VisualLookupInput) =>
      createVisualLookup("comic", "comic.lookup.v1", input),
  },
} as const;
