import { describe, expect, it } from "vitest";

import type { LookupObservation } from "../hooks/useWordExplainer";
import { buildLookupObservationAnalyticsEvent } from "./lookupObservation";

const base = {
  inspectorSessionId: "lookup-session-1",
  sceneKind: "reading",
  term: "private lookup term",
  sourceType: "epub",
  resourceId: "private-resource-id",
  sequence: 4,
  observedAt: "2026-08-24T12:00:00.000Z",
} as const;

describe("buildLookupObservationAnalyticsEvent", () => {
  it("projects content-free semantic attributes and stable dedupe metadata", () => {
    const event = buildLookupObservationAnalyticsEvent(
      {
        ...base,
        type: "related_term_selected",
        selectedTerm: "private related term",
        relation: "synonym",
      },
      "web",
    );

    expect(event).toEqual({
      event_name: "lookup_related_term_selected",
      module: "lookup",
      action: "select_related_term",
      source: "web",
      source_type: "lookup",
      session_id: "lookup-session-1",
      event_version: 1,
      client_event_id:
        "lookup-observation-v1:lookup-session-1:4:related_term_selected",
      dedupe_key:
        "lookup-observation-v1:lookup-session-1:4:related_term_selected",
      occurred_at: "2026-08-24T12:00:00.000Z",
      error_code: undefined,
      attributes: {
        sequence: 4,
        scene_kind: "reading",
        lookup_source_type: "epub",
        relation: "synonym",
      },
    });
    expect(JSON.stringify(event)).not.toContain("private lookup term");
    expect(JSON.stringify(event)).not.toContain("private related term");
    expect(JSON.stringify(event)).not.toContain("private-resource-id");
  });

  it("does not duplicate follow-up analytics governed by the strict allowlist", () => {
    const observation = {
      ...base,
      type: "follow_up_completed",
      turnIndex: 1,
      isRetry: false,
      durationMs: 500,
      responseChars: 120,
    } satisfies LookupObservation;

    expect(
      buildLookupObservationAnalyticsEvent(observation, "mobile"),
    ).toBeNull();
  });

  it("records successful vocabulary outcomes without the selected term", () => {
    const event = buildLookupObservationAnalyticsEvent(
      {
        ...base,
        type: "vocabulary_mastery_changed",
        mastered: true,
      },
      "desktop",
    );

    expect(event).toMatchObject({
      event_name: "vocabulary_mastery_changed",
      module: "vocabulary",
      action: "mark_mastered",
      source: "desktop",
      attributes: { mastered: true },
    });
    expect(JSON.stringify(event)).not.toContain(base.term);
  });
});
