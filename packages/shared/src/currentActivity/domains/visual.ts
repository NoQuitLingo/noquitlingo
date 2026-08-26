import type { ActivityPlatform, ActivityResourceRef } from "../types";
import { defineActivityDomain } from "./definition";
import { publishDomainActivityFact } from "./factFactory";
import {
  removeSemanticBackgroundTask,
  upsertSemanticBackgroundTask,
} from "./semanticTaskStore";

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
    pdfHighlightCreated: {
      type: "pdf.highlight_created.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "local_content",
      test: "highlight creation follows the persisted annotation response",
    },
    pdfHighlightRemoved: {
      type: "pdf.highlight_removed.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "highlight removal follows the accepted deletion",
    },
    ocrStarted: {
      type: "visual.ocr_started.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "OCR starts only after the backend accepts the item job",
    },
    ocrCompleted: {
      type: "visual.ocr_completed.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "identifier_only",
      test: "OCR completion follows the authoritative terminal job state",
    },
    ocrFailed: {
      type: "visual.ocr_failed.v1",
      projection: "recent_action",
      analytics: "none",
      privacy: "content_free",
      test: "OCR failure exposes only a bounded code and target",
    },
  },
  capabilities: {
    activeVisualReading: {
      projection: "ongoing",
      authority: "active PDF or Comic reader page and selected region",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "journey",
      test: "page, bounded region, and lookup target remain typed",
    },
    pdfLookup: {
      projection: "ongoing_and_recent",
      authority: "confirmed bounded PDF selection and opened lookup",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["pdfLookupOpened"],
      coverage: "journey",
      test: "PDF lookup retains page, region, term, and resource",
    },
    comicLookup: {
      projection: "ongoing_and_recent",
      authority: "confirmed bounded OCR token selection and opened lookup",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["comicLookupOpened"],
      coverage: "journey",
      test: "Comic lookup retains page, region, term, and resource",
    },
    pdfAnnotations: {
      projection: "recent_action",
      authority: "persisted Content Annotation response or accepted deletion",
      platforms: ["web", "desktop"],
      factKeys: ["pdfHighlightCreated", "pdfHighlightRemoved"],
      coverage: "journey",
      test: "create and delete preserve PDF, page, and annotation identity",
    },
    ocrLifecycle: {
      projection: "ongoing_and_recent",
      authority: "accepted Content OCR item job and terminal job status",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["ocrStarted", "ocrCompleted", "ocrFailed"],
      coverage: "contract",
      test: "OCR survives route changes and terminal outcomes are exact",
    },
    ocrStatusRead: {
      projection: "none",
      authority: "persisted OCR result read",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "none",
      test: "status refresh does not manufacture an OCR action",
      reason:
        "Reading an existing OCR result refreshes reader state and is not a semantic mutation.",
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

interface VisualTaskReference {
  taskId: string;
  platform: ActivityPlatform;
  sourceId: string;
  resource: ActivityResourceRef;
  occurredAt?: string;
}

function boundedErrorCode(value: string | undefined): string {
  const normalized = value?.trim().toLowerCase();
  return normalized && /^[a-z][a-z0-9_.-]{0,79}$/.test(normalized)
    ? normalized
    : "ocr_failed";
}

function taskFact(
  key: "ocrStarted" | "ocrCompleted" | "ocrFailed",
  input: VisualTaskReference,
  payload: Record<string, unknown>,
) {
  return publishDomainActivityFact({
    definition: visualActivityDefinition.facts[key],
    domain: "visual",
    sourceId: input.sourceId,
    resource: input.resource,
    occurredAt: input.occurredAt,
    id: `${input.taskId}:${key}`,
    payload: { taskId: input.taskId, ...payload },
  });
}

export const visualActivity = {
  pdfHighlightCreated(input: {
    sourceId: string;
    resource: ActivityResourceRef;
    annotationId: string | number;
    pageIndex: number;
    color?: string;
    text?: string;
    occurredAt?: string;
    id?: string;
  }) {
    return publishDomainActivityFact({
      definition: visualActivityDefinition.facts.pdfHighlightCreated,
      domain: "pdf",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: {
        annotationId: String(input.annotationId),
        pageIndex: Math.max(0, Math.floor(input.pageIndex)),
        pageNumber: Math.max(0, Math.floor(input.pageIndex)) + 1,
        color: input.color?.trim() || undefined,
        text: input.text?.trim() || undefined,
        outcome: "created",
      },
    });
  },
  pdfHighlightRemoved(input: {
    sourceId: string;
    resource: ActivityResourceRef;
    annotationId: string | number;
    pageIndex?: number;
    occurredAt?: string;
    id?: string;
  }) {
    return publishDomainActivityFact({
      definition: visualActivityDefinition.facts.pdfHighlightRemoved,
      domain: "pdf",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: {
        annotationId: String(input.annotationId),
        pageIndex:
          input.pageIndex === undefined
            ? undefined
            : Math.max(0, Math.floor(input.pageIndex)),
        outcome: "removed",
      },
    });
  },
  ocrStarted(
    input: VisualTaskReference & {
      progress?: number;
      stage?: "queued" | "processing";
    },
  ) {
    upsertSemanticBackgroundTask({
      id: input.taskId,
      domain: "visual",
      activity: "content_ocr",
      platform: input.platform,
      sourceId: input.sourceId,
      resource: input.resource,
      stage: input.stage ?? "queued",
      progress: input.progress,
      operation: "ocr",
      updatedAt: input.occurredAt,
    });
    return taskFact("ocrStarted", input, {
      stage: input.stage ?? "queued",
      outcome: "started",
    });
  },
  ocrProgress(
    input: VisualTaskReference & {
      progress?: number;
      stage?: "queued" | "processing";
    },
  ) {
    return upsertSemanticBackgroundTask({
      id: input.taskId,
      domain: "visual",
      activity: "content_ocr",
      platform: input.platform,
      sourceId: input.sourceId,
      resource: input.resource,
      stage: input.stage ?? "processing",
      progress: input.progress,
      operation: "ocr",
      updatedAt: input.occurredAt,
    });
  },
  ocrCompleted(
    input: VisualTaskReference & {
      processedCount?: number;
      totalCount?: number;
    },
  ) {
    removeSemanticBackgroundTask(input.taskId);
    return taskFact("ocrCompleted", input, {
      processedCount: input.processedCount,
      totalCount: input.totalCount,
      outcome: "completed",
    });
  },
  ocrFailed(input: VisualTaskReference & { errorCode?: string }) {
    removeSemanticBackgroundTask(input.taskId);
    return taskFact("ocrFailed", input, {
      errorCode: boundedErrorCode(input.errorCode),
      outcome: "failed",
    });
  },
} as const;
