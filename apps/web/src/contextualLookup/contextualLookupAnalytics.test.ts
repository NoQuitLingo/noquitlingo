import { describe, expect, it } from "vitest";
import type { ContextualLookupTelemetryEvent } from "@lumoralingo/shared";

import { buildContextualLookupAnalyticsPayload } from "./contextualLookupAnalytics";

const secretValues = [
  "SECRET_QUESTION",
  "SECRET_ANSWER",
  "SECRET_WORD",
  "SECRET_SENTENCE",
  "SECRET_SOURCE",
  "SECRET_DEFINITION",
  "SECRET_PROMPT",
  "SECRET_PROVIDER_ERROR",
];

function withUntrustedContent(
  event: ContextualLookupTelemetryEvent,
): ContextualLookupTelemetryEvent {
  return {
    ...event,
    question: secretValues[0],
    answer: secretValues[1],
    targetWord: secretValues[2],
    sentence: secretValues[3],
    sourceTitle: secretValues[4],
    dictionaryDefinition: secretValues[5],
    prompt: secretValues[6],
    providerError: secretValues[7],
  } as unknown as ContextualLookupTelemetryEvent;
}

describe("buildContextualLookupAnalyticsPayload", () => {
  it.each<ContextualLookupTelemetryEvent>([
    {
      name: "contextual_lookup_follow_up_submit",
      sceneKind: "reading",
      turnIndex: 1,
      isRetry: false,
    },
    {
      name: "contextual_lookup_follow_up_completed",
      sceneKind: "podcast",
      turnIndex: 2,
      isRetry: true,
      durationMs: 420,
      responseChars: 88,
    },
    {
      name: "contextual_lookup_follow_up_failed",
      sceneKind: "comic",
      turnIndex: 3,
      isRetry: false,
      durationMs: 210,
      errorCode: "provider_unavailable",
    },
  ])("whitelists content-free fields for $name", (event) => {
    const payload = buildContextualLookupAnalyticsPayload(
      withUntrustedContent(event),
      "desktop",
    );
    const serialized = JSON.stringify(payload);

    expect(payload).toMatchObject({
      event_name: event.name,
      module: "contextual_lookup",
      source: "desktop",
      attributes: {
        scene_kind: event.sceneKind,
        turn_index: event.turnIndex,
        is_retry: event.isRetry,
      },
    });
    for (const secret of secretValues) {
      expect(serialized).not.toContain(secret);
    }
    expect(Object.keys(payload.attributes || {}).sort()).toEqual(
      event.name === "contextual_lookup_follow_up_completed"
        ? ["is_retry", "response_chars", "scene_kind", "turn_index"]
        : ["is_retry", "scene_kind", "turn_index"],
    );
  });
});
