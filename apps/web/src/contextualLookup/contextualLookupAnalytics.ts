import type { ContextualLookupTelemetryEvent } from "@noquitlingo/shared";

import type { AnalyticsTrackPayload } from "../utils/analyticsTracker";

const actionByEventName: Record<
  ContextualLookupTelemetryEvent["name"],
  string
> = {
  contextual_lookup_follow_up_submit: "submit_follow_up",
  contextual_lookup_follow_up_completed: "complete_follow_up",
  contextual_lookup_follow_up_failed: "fail_follow_up",
};

/**
 * Whitelists content-free contextual lookup telemetry before it reaches the
 * analytics queue. Do not spread the source event into this payload.
 */
export function buildContextualLookupAnalyticsPayload(
  event: ContextualLookupTelemetryEvent,
  source: "web" | "desktop" = "web",
): AnalyticsTrackPayload {
  const attributes: Record<string, unknown> = {
    scene_kind: event.sceneKind,
    turn_index: event.turnIndex,
    is_retry: event.isRetry,
  };

  if (event.name === "contextual_lookup_follow_up_completed") {
    attributes.response_chars = event.responseChars;
  }

  return {
    event_name: event.name,
    module: "contextual_lookup",
    action: actionByEventName[event.name],
    source,
    duration_ms:
      event.name === "contextual_lookup_follow_up_submit"
        ? undefined
        : event.durationMs,
    error_code:
      event.name === "contextual_lookup_follow_up_failed"
        ? event.errorCode
        : undefined,
    event_version: 1,
    attributes,
  };
}
