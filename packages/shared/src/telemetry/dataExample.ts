import {
  ANALYTICS_DEFINITION_VERSION,
  type AnalyticsPlatform,
} from "./contracts";

/**
 * One synthetic usage event for pre-consent disclosure, not a capture request.
 * Keep this module free of the analytics SDK, runtime identity and storage.
 * The actual-adapter test checks its shape and fixed flags against the wire event.
 */
export function getUsageAnalyticsDataExample(
  platform: AnalyticsPlatform = "ios",
) {
  return {
    distinct_id: `ph1_${"a".repeat(64)}`,
    event: "reading_opened",
    timestamp: "2026-01-01T12:00:00.000Z",
    uuid: "44444444-4444-4444-8444-444444444444",
    properties: {
      feature: "reading",
      visit_id: "22222222-2222-4222-8222-222222222222",
      attempt_id: "33333333-3333-4333-8333-333333333333",
      platform,
      environment: "production",
      release: "example-release",
      definition_version: ANALYTICS_DEFINITION_VERSION,
      $geoip_disable: true,
      $process_person_profile: false,
      $lib: "noquitlingo-posthog-core",
      $lib_version: "1.64.0",
    },
  };
}
