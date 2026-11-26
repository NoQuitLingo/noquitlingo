import type { SentenceHelpMode } from "../../hooks/useSentenceHelp";
import type { ReviewActivityAnalyticsSource } from "../../utils/reviewActivityTracker";
import type { ActivityFactV1, ActivityResourceRef } from "../types";
import { defineActivityDomain } from "./definition";
import { publishDomainActivityFact } from "./factFactory";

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
      mode: SentenceHelpMode;
      reason: "unclear" | "mode_selected";
    }
  | {
      type: "assistance_requested";
      stage: number;
      reason: "inspector_opened" | "go_deeper" | "stage_selected";
    }
  | {
      type: "response_recorded";
      response: "got_it";
      initialResponse: "clear" | "unclear";
      helpMode?: SentenceHelpMode;
    }
  | { type: "context_revealed" }
  | {
      type: "item_advanced";
      toSentenceIndex?: number;
      reason: "got_it";
      completed: boolean;
    }
  | { type: "item_revisited"; toSentenceIndex: number; reason: "undo" }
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

export const sentenceStudyActivityDefinition = defineActivityDomain({
  domain: "sentence_study",
  facts: {
    lookupOpened: {
      type: "sentence_study.lookup_opened.v1",
      projection: "recent_action",
      analytics: "specialized_pipeline",
      privacy: "local_content",
      test: "lookup starts from the active study sentence",
    },
    assistanceRequested: {
      type: "sentence_study.assistance_requested.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "requested explanation modes are distinct from accepted answers",
    },
    responseRecorded: {
      type: "sentence_study.response_recorded.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "assisted got-it retains unclear initial response",
    },
    contextRevealed: {
      type: "sentence_study.context_revealed.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "local_content",
      test: "only hidden-to-visible transition is recorded",
    },
    itemAdvanced: {
      type: "sentence_study.item_advanced.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "advance follows the actual state transition",
    },
    itemRevisited: {
      type: "sentence_study.item_revisited.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "undo records the destination sentence",
    },
    sessionStarted: {
      type: "sentence_study.session_started.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "session starts once with stable id",
    },
    sessionCompleted: {
      type: "sentence_study.session_completed.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "session completion is terminal and deduplicated",
    },
    sessionExited: {
      type: "sentence_study.session_exited.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "unfinished session exits once",
    },
  },
  capabilities: {
    activeSession: {
      projection: "ongoing",
      authority: "loaded Sentence Study session and current item state",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "journey",
      test: "current sentence, progress and active help mode remain bounded",
    },
    contextualLookup: {
      projection: "ongoing_and_recent",
      authority: "confirmed study sentence selection and opened lookup",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["lookupOpened"],
      coverage: "journey",
      test: "lookup retains sentence index, term, and resource target",
    },
    assistance: {
      projection: "ongoing_and_recent",
      authority: "applied assistance and context transitions",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["assistanceRequested", "contextRevealed"],
      coverage: "journey",
      test: "real mode requests and context reveal are exact",
    },
    response: {
      projection: "ongoing_and_recent",
      authority: "accepted learning response and applied item transition",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["responseRecorded", "itemAdvanced", "itemRevisited"],
      coverage: "journey",
      test: "response, advance, and undo preserve accepted destinations",
    },
    sessionLifecycle: {
      projection: "ongoing_and_recent",
      authority: "Sentence Study session state transition",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["sessionStarted", "sessionCompleted", "sessionExited"],
      coverage: "journey",
      test: "start, completion, and unfinished exit are terminal and deduplicated",
    },
    collocationPrefetch: {
      projection: "none",
      authority: "collocation cache and prefetch service",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "none",
      test: "support prefetch does not create learner actions",
      reason:
        "Automatic detection and prefetch support the session but are not user-visible semantic operations.",
    },
  },
} as const);

function nonEmpty(value: string, name: string): string {
  const result = value.trim();
  if (!result) throw new TypeError(`${name} must be non-empty.`);
  return result;
}

function index(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError(`${name} must be non-negative.`);
  }
  return Math.floor(value);
}

function positive(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 1) {
    throw new TypeError(`${name} must be positive.`);
  }
  return Math.floor(value);
}

function definitionFor(
  observation: SentenceStudyObservation,
): (typeof sentenceStudyActivityDefinition.facts)[keyof typeof sentenceStudyActivityDefinition.facts] {
  switch (observation.type) {
    case "assistance_requested":
      return sentenceStudyActivityDefinition.facts.assistanceRequested;
    case "response_recorded":
      return sentenceStudyActivityDefinition.facts.responseRecorded;
    case "context_revealed":
      return sentenceStudyActivityDefinition.facts.contextRevealed;
    case "item_advanced":
      return sentenceStudyActivityDefinition.facts.itemAdvanced;
    case "item_revisited":
      return sentenceStudyActivityDefinition.facts.itemRevisited;
    case "session_started":
      return sentenceStudyActivityDefinition.facts.sessionStarted;
    case "session_completed":
      return sentenceStudyActivityDefinition.facts.sessionCompleted;
    case "session_exited":
      return sentenceStudyActivityDefinition.facts.sessionExited;
    default: {
      const exhaustive: never = observation;
      return exhaustive;
    }
  }
}

function detailFor(
  observation: SentenceStudyObservation,
): Record<string, unknown> {
  switch (observation.type) {
    case "assistance_requested":
      return {
        ...("mode" in observation
          ? { mode: observation.mode }
          : { stage: observation.stage }),
        reason: observation.reason,
      };
    case "response_recorded":
      return {
        response: observation.response,
        initialResponse: observation.initialResponse,
        helpMode: observation.helpMode,
      };
    case "context_revealed":
      return {};
    case "item_advanced":
      return {
        toSentenceIndex: observation.toSentenceIndex,
        reason: observation.reason,
        completed: observation.completed,
      };
    case "item_revisited":
      return {
        toSentenceIndex: observation.toSentenceIndex,
        reason: observation.reason,
      };
    case "session_started":
      return { resume: observation.resume };
    case "session_completed":
      return { studiedCount: observation.studiedCount };
    case "session_exited":
      return {
        studiedCount: observation.studiedCount,
        reason: observation.reason,
      };
    default: {
      const exhaustive: never = observation;
      return exhaustive;
    }
  }
}

export function recordSentenceStudyObservationActivity(
  observation: SentenceStudyObservation,
  sourceId = "sentence-study:session",
): ActivityFactV1 {
  const resource: ActivityResourceRef = {
    type: nonEmpty(observation.sourceType, "sourceType"),
    id: nonEmpty(observation.resourceId, "resourceId"),
    title: observation.resourceTitle?.trim() || undefined,
  };
  return publishDomainActivityFact({
    definition: definitionFor(observation),
    domain: "sentence_study",
    sourceId,
    resource,
    occurredAt: observation.observedAt,
    sessionId: nonEmpty(observation.studySessionId, "studySessionId"),
    sequence: positive(observation.sequence, "sequence"),
    payload: {
      studySessionId: observation.studySessionId,
      sentenceIndex: index(observation.sentenceIndex, "sentenceIndex"),
      totalSentences: index(observation.totalSentences, "totalSentences"),
      ...detailFor(observation),
    },
  });
}

export const sentenceStudyActivity = {
  lookupOpened(input: {
    sourceId: string;
    resource: ActivityResourceRef;
    sentenceIndex: number;
    term: string;
    keyWord?: string;
    sentence?: string;
    occurredAt?: string;
    id?: string;
  }) {
    const term = input.term.trim();
    if (!term) throw new TypeError("term must be non-empty.");
    return publishDomainActivityFact({
      definition: sentenceStudyActivityDefinition.facts.lookupOpened,
      domain: "sentence_study",
      sourceId: input.sourceId,
      resource: input.resource,
      occurredAt: input.occurredAt,
      id: input.id,
      payload: {
        sentenceIndex: index(input.sentenceIndex, "sentenceIndex"),
        term,
        keyWord: input.keyWord?.trim() || undefined,
        sentence: input.sentence?.trim() || undefined,
      },
    });
  },
} as const;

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
      if ("mode" in observation) attributes.mode = observation.mode;
      else attributes.stage = observation.stage;
      attributes.reason = observation.reason;
      break;
    case "response_recorded":
      eventName = "sentence_study_response_recorded";
      action = "record_response";
      attributes.response = observation.response;
      attributes.initial_response = observation.initialResponse;
      if (observation.helpMode) attributes.help_mode = observation.helpMode;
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
