import type { ReviewActivityAnalyticsSource } from "../../utils/reviewActivityTracker";
import type { ContextEventV1, LearningContextResourceRef } from "../types";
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

export interface SentenceStudyObservationBase {
  studySessionId: string;
  sequence: number;
  observedAt: string;
  sourceType: string;
  resourceId: string;
  resourceTitle?: string;
  sentenceIndex: number;
  totalSentences: number;
}

export type SentenceStudyObservationDetail =
  | {
      type: "assistance_requested";
      stage: number;
      reason: "unclear" | "inspector_opened" | "go_deeper" | "stage_selected";
    }
  | {
      type: "response_recorded";
      response: "clear" | "got_it" | "still_unclear";
      helpStage?: number;
      advances: boolean;
    }
  | { type: "context_revealed" }
  | {
      type: "item_advanced";
      toSentenceIndex?: number;
      reason: "clear" | "got_it" | "max_stage";
      completed: boolean;
    }
  | {
      type: "item_revisited";
      toSentenceIndex: number;
      reason: "undo";
    }
  | { type: "session_started"; resume: boolean }
  | { type: "session_completed"; studiedCount: number }
  | {
      type: "session_exited";
      studiedCount: number;
      reason: "manual_exit" | "route_exit";
    };

export type SentenceStudyObservation = SentenceStudyObservationBase &
  SentenceStudyObservationDetail;

export interface SentenceStudyObservationAnalyticsEvent {
  event_name:
    | "sentence_study_assistance_requested"
    | "sentence_study_response_recorded"
    | "sentence_study_context_revealed"
    | "sentence_study_item_advanced"
    | "sentence_study_item_revisited"
    | "sentence_study_session_started"
    | "sentence_study_session_completed"
    | "sentence_study_session_exited";
  module: "sentence_study";
  action: string;
  source: ReviewActivityAnalyticsSource;
  source_type: "sentence_study";
  content_id: string;
  session_id: string;
  event_version: 1;
  client_event_id: string;
  dedupe_key: string;
  occurred_at: string;
  attributes: Record<string, unknown>;
}

function normalizeIndex(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError("sentenceIndex must be a non-negative number.");
  }
  return Math.floor(value);
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 1) {
    throw new TypeError(`${name} must be a positive finite number.`);
  }
  return Math.floor(value);
}

function nonNegativeInteger(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError(`${name} must be a non-negative finite number.`);
  }
  return Math.floor(value);
}

function nonEmpty(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized) throw new TypeError(`${name} must be non-empty.`);
  return normalized;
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

export function projectSentenceStudyObservationToContextEvent(
  observation: SentenceStudyObservation,
  sourceId: string,
): ContextEventV1 {
  let type: ContextEventV1["type"];
  let detail: Record<string, unknown>;

  switch (observation.type) {
    case "assistance_requested":
      type = "sentence_study.assistance_requested.v1";
      detail = { stage: observation.stage, reason: observation.reason };
      break;
    case "response_recorded":
      type = "sentence_study.response.v1";
      detail = {
        response: observation.response,
        helpStage: observation.helpStage,
        advances: observation.advances,
      };
      break;
    case "context_revealed":
      type = "sentence_study.context_revealed.v1";
      detail = {};
      break;
    case "item_advanced":
      type = "sentence_study.item_advanced.v1";
      detail = {
        toSentenceIndex: observation.toSentenceIndex,
        reason: observation.reason,
        completed: observation.completed,
      };
      break;
    case "item_revisited":
      type = "sentence_study.item_revisited.v1";
      detail = {
        toSentenceIndex: observation.toSentenceIndex,
        reason: observation.reason,
      };
      break;
    case "session_started":
      type = "sentence_study.session_started.v1";
      detail = { resume: observation.resume };
      break;
    case "session_completed":
      type = "sentence_study.session_completed.v1";
      detail = { studiedCount: observation.studiedCount };
      break;
    case "session_exited":
      type = "sentence_study.session_exited.v1";
      detail = {
        studiedCount: observation.studiedCount,
        reason: observation.reason,
      };
      break;
    default: {
      const exhaustive: never = observation;
      return exhaustive;
    }
  }

  return createDomainContextEvent({
    type,
    domain: "sentence_study",
    sourceId,
    resource: {
      type: nonEmpty(observation.sourceType, "sourceType"),
      id: nonEmpty(observation.resourceId, "resourceId"),
      title: observation.resourceTitle?.trim() || undefined,
    },
    observedAt: observation.observedAt,
    payload: {
      studySessionId: nonEmpty(observation.studySessionId, "studySessionId"),
      sequence: positiveInteger(observation.sequence, "sequence"),
      sentenceIndex: normalizeIndex(observation.sentenceIndex),
      totalSentences: nonNegativeInteger(
        observation.totalSentences,
        "totalSentences",
      ),
      ...detail,
    },
  });
}

export function buildSentenceStudyObservationAnalyticsEvent(
  observation: SentenceStudyObservation,
  source: ReviewActivityAnalyticsSource,
): SentenceStudyObservationAnalyticsEvent {
  let eventName: SentenceStudyObservationAnalyticsEvent["event_name"];
  let action: string;
  const attributes: Record<string, unknown> = {
    sequence: observation.sequence,
    sentence_index: observation.sentenceIndex,
    total_sentences: observation.totalSentences,
  };

  switch (observation.type) {
    case "assistance_requested":
      eventName = "sentence_study_assistance_requested";
      action = "request_assistance";
      attributes.stage = observation.stage;
      attributes.reason = observation.reason;
      break;
    case "response_recorded":
      eventName = "sentence_study_response_recorded";
      action = "record_response";
      attributes.response = observation.response;
      attributes.help_stage = observation.helpStage;
      attributes.advances = observation.advances;
      break;
    case "context_revealed":
      eventName = "sentence_study_context_revealed";
      action = "reveal_context";
      break;
    case "item_advanced":
      eventName = "sentence_study_item_advanced";
      action = "advance_item";
      attributes.to_sentence_index = observation.toSentenceIndex;
      attributes.reason = observation.reason;
      attributes.completed = observation.completed;
      break;
    case "item_revisited":
      eventName = "sentence_study_item_revisited";
      action = "revisit_item";
      attributes.to_sentence_index = observation.toSentenceIndex;
      attributes.reason = observation.reason;
      break;
    case "session_started":
      eventName = "sentence_study_session_started";
      action = "start_session";
      attributes.resume = observation.resume;
      break;
    case "session_completed":
      eventName = "sentence_study_session_completed";
      action = "complete_session";
      attributes.studied_count = observation.studiedCount;
      break;
    case "session_exited":
      eventName = "sentence_study_session_exited";
      action = "exit_session";
      attributes.studied_count = observation.studiedCount;
      attributes.reason = observation.reason;
      break;
    default: {
      const exhaustive: never = observation;
      return exhaustive;
    }
  }

  const dedupeKey = `sentence-study-observation-v1:${observation.studySessionId}:${observation.sequence}:${observation.type}`;
  return {
    event_name: eventName,
    module: "sentence_study",
    action,
    source,
    source_type: "sentence_study",
    content_id: observation.resourceId,
    session_id: observation.studySessionId,
    event_version: 1,
    client_event_id: dedupeKey,
    dedupe_key: dedupeKey,
    occurred_at: observation.observedAt,
    attributes,
  };
}
