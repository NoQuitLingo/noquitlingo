import type { ActivityResourceRef } from "../types";
import { defineActivityDomain } from "./definition";
import { publishDomainActivityFact } from "./factFactory";

interface ReadingFactBase {
  sourceId: string;
  resource: ActivityResourceRef;
  sentenceIndex?: number;
  occurredAt?: string;
  id?: string;
}

export const readingActivityDefinition = defineActivityDomain({
  domain: "reading",
  facts: {
    lookupOpened: {
      type: "reading.lookup_opened.v1",
      projection: "recent_action",
      analytics: "specialized_pipeline",
      privacy: "local_content",
      test: "lookup opens from an authoritative Reading selection",
    },
    assistanceRequested: {
      type: "reading.assistance_requested.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "only actual assistance stage transitions are recorded",
    },
  },
} as const);

function sentenceIndex(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined;
}

export const readingActivity = {
  lookupOpened(
    input: ReadingFactBase & {
      term: string;
      sentence?: string;
      keyWord?: string;
    },
  ) {
    const term = input.term.trim();
    if (!term) throw new TypeError("term must be non-empty.");
    return publishDomainActivityFact({
      definition: readingActivityDefinition.facts.lookupOpened,
      domain: "reading",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: {
        term,
        sentenceIndex: sentenceIndex(input.sentenceIndex),
        sentence: input.sentence?.trim() || undefined,
        keyWord: input.keyWord?.trim() || undefined,
      },
    });
  },
  assistanceRequested(
    input: ReadingFactBase & {
      stage: number;
      trigger: "inspector_opened" | "stage_selected" | "go_deeper";
    },
  ) {
    if (!Number.isFinite(input.stage) || input.stage < 1) {
      throw new TypeError("stage must be positive.");
    }
    return publishDomainActivityFact({
      definition: readingActivityDefinition.facts.assistanceRequested,
      domain: "reading",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: {
        sentenceIndex: sentenceIndex(input.sentenceIndex),
        stage: Math.floor(input.stage),
        trigger: input.trigger,
      },
    });
  },
} as const;
