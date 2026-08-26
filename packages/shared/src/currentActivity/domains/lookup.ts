import type { LookupObservation } from "../../hooks/useWordExplainer";
import type { ActivityFactV1, ActivityResourceRef } from "../types";
import { defineActivityDomain } from "./definition";
import { publishDomainActivityFact } from "./factFactory";

export const lookupActivityDefinition = defineActivityDomain({
  domain: "lookup",
  facts: {
    pronunciationRequested: {
      type: "lookup.pronunciation_requested.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "local_content",
      test: "pronunciation distinguishes lookup-term explicit action",
    },
    sectionViewed: {
      type: "lookup.section_viewed.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "section fact only follows a real tab transition",
    },
    relatedTermSelected: {
      type: "lookup.related_term_selected.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "local_content",
      test: "related-term provenance stays in the lookup domain",
    },
    explanationStyleSelected: {
      type: "lookup.explanation_style_selected.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "style selection records the applied style",
    },
    visualizationRequested: {
      type: "lookup.visualization_requested.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "request is named separately from terminal result",
    },
    visualizationCompleted: {
      type: "lookup.visualization_completed.v1",
      projection: "recent_action",
      analytics: "emit",
      privacy: "identifier_only",
      test: "completion follows successful visualization response",
    },
    visualizationFailed: {
      type: "lookup.visualization_failed.v1",
      projection: "diagnostic",
      analytics: "emit",
      privacy: "content_free",
      test: "failure contains only bounded error code",
    },
    followUpSubmitted: {
      type: "contextual_lookup.follow_up_submitted.v1",
      projection: "recent_action",
      analytics: "specialized_pipeline",
      privacy: "content_free",
      test: "submission contains no question text",
    },
    followUpCompleted: {
      type: "contextual_lookup.follow_up_completed.v1",
      projection: "recent_action",
      analytics: "specialized_pipeline",
      privacy: "content_free",
      test: "completion contains only timing and size",
    },
    followUpFailed: {
      type: "contextual_lookup.follow_up_failed.v1",
      projection: "diagnostic",
      analytics: "specialized_pipeline",
      privacy: "content_free",
      test: "failure excludes provider error text",
    },
    masteryChanged: {
      type: "vocabulary.mastery_changed.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "local_content",
      test: "fact follows accepted mastery mutation",
    },
    reviewEnrolled: {
      type: "vocabulary.review_enrolled.v1",
      projection: "recent_action",
      analytics: "evidence_owned",
      privacy: "local_content",
      test: "fact follows accepted enrollment mutation",
    },
  },
  capabilities: {
    inspectTerm: {
      projection: "ongoing",
      authority: "active shared lookup inspector state",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "journey",
      test: "term, section, style, and operation statuses remain bounded",
    },
    pronunciation: {
      projection: "recent_action",
      authority: "explicit lookup pronunciation request",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["pronunciationRequested"],
      coverage: "journey",
      test: "target and explicit trigger remain distinct",
    },
    navigation: {
      projection: "ongoing_and_recent",
      authority: "applied lookup section, related-term, or style transition",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [
        "sectionViewed",
        "relatedTermSelected",
        "explanationStyleSelected",
      ],
      coverage: "journey",
      test: "target and accepted section, term, or style survive projection",
    },
    visualization: {
      projection: "ongoing_and_recent",
      authority:
        "lookup visualization request and active-session terminal result",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [
        "visualizationRequested",
        "visualizationCompleted",
        "visualizationFailed",
      ],
      coverage: "journey",
      test: "success, failure, and stale terminal responses remain distinct",
    },
    followUp: {
      projection: "ongoing_and_recent",
      authority: "contextual lookup turn accepted by the shared conversation",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["followUpSubmitted", "followUpCompleted", "followUpFailed"],
      coverage: "journey",
      test: "turn, retry, terminal status, and lookup target remain explicit",
    },
    mastery: {
      projection: "recent_action",
      authority: "accepted lexical mastery mutation",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["masteryChanged"],
      coverage: "journey",
      test: "known and unknown outcomes preserve term and resulting mastery",
    },
    reviewEnrollment: {
      projection: "recent_action",
      authority: "accepted vocabulary review enrollment mutation",
      platforms: ["web", "mobile", "desktop"],
      factKeys: ["reviewEnrolled"],
      coverage: "journey",
      test: "enrollment preserves the exact term and accepted outcome",
    },
    evidencePersistence: {
      projection: "none",
      authority: "lookup Evidence persistence",
      platforms: ["web", "mobile", "desktop"],
      factKeys: [],
      coverage: "none",
      test: "Evidence persistence does not duplicate semantic lookup actions",
      reason:
        "Persistence is evidence-owned; the semantic lookup and accepted mutations are projected separately.",
    },
  },
} as const);

function resource(observation: LookupObservation): ActivityResourceRef {
  return {
    type: observation.sourceType || observation.sceneKind || "lookup",
    id: observation.resourceId || observation.inspectorSessionId,
  };
}

function projection(observation: LookupObservation): {
  definition: (typeof lookupActivityDefinition.facts)[keyof typeof lookupActivityDefinition.facts];
  domain: string;
  detail: Record<string, unknown>;
} {
  switch (observation.type) {
    case "pronunciation_requested":
      return {
        definition: lookupActivityDefinition.facts.pronunciationRequested,
        domain: "lookup",
        detail: { target: "lookup_term", trigger: "explicit" },
      };
    case "section_viewed":
      return {
        definition: lookupActivityDefinition.facts.sectionViewed,
        domain: "lookup",
        detail: { section: observation.section },
      };
    case "related_term_selected":
      return {
        definition: lookupActivityDefinition.facts.relatedTermSelected,
        domain: "lookup",
        detail: {
          selectedTerm: observation.selectedTerm,
          relation: observation.relation,
        },
      };
    case "explanation_style_selected":
      return {
        definition: lookupActivityDefinition.facts.explanationStyleSelected,
        domain: "lookup",
        detail: { style: observation.style },
      };
    case "visualization_requested":
      return {
        definition: lookupActivityDefinition.facts.visualizationRequested,
        domain: "lookup",
        detail: {},
      };
    case "visualization_completed":
      return {
        definition: lookupActivityDefinition.facts.visualizationCompleted,
        domain: "lookup",
        detail: {},
      };
    case "visualization_failed":
      return {
        definition: lookupActivityDefinition.facts.visualizationFailed,
        domain: "lookup",
        detail: { errorCode: observation.errorCode },
      };
    case "follow_up_submitted":
      return {
        definition: lookupActivityDefinition.facts.followUpSubmitted,
        domain: "contextual_lookup",
        detail: {
          turnIndex: observation.turnIndex,
          isRetry: observation.isRetry,
        },
      };
    case "follow_up_completed":
      return {
        definition: lookupActivityDefinition.facts.followUpCompleted,
        domain: "contextual_lookup",
        detail: {
          turnIndex: observation.turnIndex,
          isRetry: observation.isRetry,
          durationMs: observation.durationMs,
          responseChars: observation.responseChars,
        },
      };
    case "follow_up_failed":
      return {
        definition: lookupActivityDefinition.facts.followUpFailed,
        domain: "contextual_lookup",
        detail: {
          turnIndex: observation.turnIndex,
          isRetry: observation.isRetry,
          durationMs: observation.durationMs,
          errorCode: observation.errorCode,
        },
      };
    case "vocabulary_mastery_changed":
      return {
        definition: lookupActivityDefinition.facts.masteryChanged,
        domain: "vocabulary",
        detail: { mastered: observation.mastered },
      };
    case "vocabulary_review_enrolled":
      return {
        definition: lookupActivityDefinition.facts.reviewEnrolled,
        domain: "vocabulary",
        detail: {},
      };
    default: {
      const exhaustive: never = observation;
      return exhaustive;
    }
  }
}

export function recordLookupObservationActivity(
  observation: LookupObservation,
  sourceId = "lookup:inspector",
): ActivityFactV1 {
  const projected = projection(observation);
  return publishDomainActivityFact({
    definition: projected.definition,
    domain: projected.domain,
    sourceId,
    resource: resource(observation),
    occurredAt: observation.observedAt,
    sessionId: observation.inspectorSessionId,
    sequence: observation.sequence,
    payload: {
      inspectorSessionId: observation.inspectorSessionId,
      sceneKind: observation.sceneKind,
      term: observation.term,
      ...projected.detail,
    },
  });
}
