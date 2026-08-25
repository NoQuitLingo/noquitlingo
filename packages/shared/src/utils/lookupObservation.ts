import type { LookupObservation } from "../hooks/useWordExplainer";
import type { ReviewActivityAnalyticsSource } from "./reviewActivityTracker";

const EXPLANATION_STYLES = new Set(["default", "simple", "chinese_deep"]);
const RELATED_TERM_RELATIONS = new Set([
  "antonym",
  "cross_reference",
  "form_of",
  "phrasal_verb",
  "related",
  "synonym",
]);

export interface LookupObservationAnalyticsEvent {
  event_name:
    | "lookup_pronunciation_requested"
    | "lookup_section_viewed"
    | "lookup_related_term_selected"
    | "lookup_explanation_style_selected"
    | "lookup_visualization_requested"
    | "lookup_visualization_completed"
    | "lookup_visualization_failed"
    | "vocabulary_mastery_changed"
    | "vocabulary_review_enrolled";
  module: "lookup" | "vocabulary";
  action: string;
  source: ReviewActivityAnalyticsSource;
  source_type: "lookup";
  session_id: string;
  event_version: 1;
  client_event_id: string;
  dedupe_key: string;
  occurred_at: string;
  error_code?: string;
  attributes: Record<string, unknown>;
}

/**
 * Projects only content-free lookup behavior. Follow-up telemetry keeps using
 * its stricter contextual-lookup allowlist and is deliberately not duplicated.
 */
export function buildLookupObservationAnalyticsEvent(
  observation: LookupObservation,
  source: ReviewActivityAnalyticsSource,
): LookupObservationAnalyticsEvent | null {
  if (
    observation.type === "follow_up_submitted" ||
    observation.type === "follow_up_completed" ||
    observation.type === "follow_up_failed"
  ) {
    return null;
  }

  const dedupeKey = `lookup-observation-v1:${observation.inspectorSessionId}:${observation.sequence}:${observation.type}`;
  const attributes: Record<string, unknown> = {
    sequence: observation.sequence,
    scene_kind: observation.sceneKind,
    ...(observation.sourceType
      ? { lookup_source_type: observation.sourceType }
      : {}),
  };
  let eventName: LookupObservationAnalyticsEvent["event_name"];
  let module: LookupObservationAnalyticsEvent["module"] = "lookup";
  let action: string;
  let errorCode: string | undefined;

  switch (observation.type) {
    case "pronunciation_requested":
      eventName = "lookup_pronunciation_requested";
      action = "request_pronunciation";
      break;
    case "section_viewed":
      eventName = "lookup_section_viewed";
      action = "view_section";
      attributes.section = observation.section;
      break;
    case "related_term_selected":
      eventName = "lookup_related_term_selected";
      action = "select_related_term";
      if (observation.relation) {
        attributes.relation = RELATED_TERM_RELATIONS.has(observation.relation)
          ? observation.relation
          : "other";
      }
      break;
    case "explanation_style_selected":
      eventName = "lookup_explanation_style_selected";
      action = "select_explanation_style";
      attributes.style = EXPLANATION_STYLES.has(observation.style)
        ? observation.style
        : "custom";
      break;
    case "visualization_requested":
      eventName = "lookup_visualization_requested";
      action = "request_visualization";
      break;
    case "visualization_completed":
      eventName = "lookup_visualization_completed";
      action = "complete_visualization";
      break;
    case "visualization_failed":
      eventName = "lookup_visualization_failed";
      action = "fail_visualization";
      errorCode = observation.errorCode;
      break;
    case "vocabulary_mastery_changed":
      eventName = "vocabulary_mastery_changed";
      module = "vocabulary";
      action = observation.mastered ? "mark_mastered" : "mark_learning";
      attributes.mastered = observation.mastered;
      break;
    case "vocabulary_review_enrolled":
      eventName = "vocabulary_review_enrolled";
      module = "vocabulary";
      action = "enroll_review";
      break;
    default: {
      const exhaustive: never = observation;
      return exhaustive;
    }
  }

  return {
    event_name: eventName,
    module,
    action,
    source,
    source_type: "lookup",
    session_id: observation.inspectorSessionId,
    event_version: 1,
    client_event_id: dedupeKey,
    dedupe_key: dedupeKey,
    occurred_at: observation.observedAt,
    error_code: errorCode,
    attributes,
  };
}
