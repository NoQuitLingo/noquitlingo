import type { LookupObservation } from "../../hooks/useWordExplainer";
import type { ContextEventV1, LearningContextResourceRef } from "../types";
import { createDomainContextEvent } from "./eventFactory";

export interface LookupObservationContextProjectionInput {
  observation: LookupObservation;
  sourceId: string;
  surfaceId?: string;
}

const observationResource = (
  observation: LookupObservation,
): LearningContextResourceRef => ({
  type: observation.sourceType || observation.sceneKind || "lookup",
  id: observation.resourceId || observation.inspectorSessionId,
});

export function projectLookupObservationToContextEvent({
  observation,
  sourceId,
  surfaceId,
}: LookupObservationContextProjectionInput): ContextEventV1 {
  let type: ContextEventV1["type"];
  let domain: string;
  let detail: Record<string, unknown>;

  switch (observation.type) {
    case "pronunciation_requested":
      type = "lookup.pronunciation_requested.v1";
      domain = "lookup";
      detail = {};
      break;
    case "section_viewed":
      type = "lookup.section_viewed.v1";
      domain = "lookup";
      detail = { section: observation.section };
      break;
    case "related_term_selected":
      type = "lookup.related_term_selected.v1";
      domain = "lookup";
      detail = {
        selectedTerm: observation.selectedTerm,
        relation: observation.relation,
      };
      break;
    case "explanation_style_selected":
      type = "lookup.explanation_style_selected.v1";
      domain = "lookup";
      detail = { style: observation.style };
      break;
    case "visualization_requested":
      type = "lookup.visualization_requested.v1";
      domain = "lookup";
      detail = {};
      break;
    case "visualization_completed":
      type = "lookup.visualization_completed.v1";
      domain = "lookup";
      detail = {};
      break;
    case "visualization_failed":
      type = "lookup.visualization_failed.v1";
      domain = "lookup";
      detail = { errorCode: observation.errorCode };
      break;
    case "follow_up_submitted":
      type = "contextual_lookup.follow_up_submitted.v1";
      domain = "contextual_lookup";
      detail = {
        turnIndex: observation.turnIndex,
        isRetry: observation.isRetry,
      };
      break;
    case "follow_up_completed":
      type = "contextual_lookup.follow_up_completed.v1";
      domain = "contextual_lookup";
      detail = {
        turnIndex: observation.turnIndex,
        isRetry: observation.isRetry,
        durationMs: observation.durationMs,
        responseChars: observation.responseChars,
      };
      break;
    case "follow_up_failed":
      type = "contextual_lookup.follow_up_failed.v1";
      domain = "contextual_lookup";
      detail = {
        turnIndex: observation.turnIndex,
        isRetry: observation.isRetry,
        durationMs: observation.durationMs,
        errorCode: observation.errorCode,
      };
      break;
    case "vocabulary_mastery_changed":
      type = "vocabulary.mastery_changed.v1";
      domain = "vocabulary";
      detail = { mastered: observation.mastered };
      break;
    case "vocabulary_review_enrolled":
      type = "vocabulary.review_enrolled.v1";
      domain = "vocabulary";
      detail = {};
      break;
    default: {
      const exhaustive: never = observation;
      return exhaustive;
    }
  }

  return createDomainContextEvent({
    type,
    domain,
    sourceId,
    surfaceId,
    resource: observationResource(observation),
    observedAt: observation.observedAt,
    payload: {
      inspectorSessionId: observation.inspectorSessionId,
      sequence: observation.sequence,
      sceneKind: observation.sceneKind,
      term: observation.term,
      ...detail,
    },
  });
}
