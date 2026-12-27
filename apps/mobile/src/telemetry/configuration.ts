import type { AnalyticsConfiguration } from "@noquitlingo/shared/telemetry";

/** Expo only inlines literal public env references. No query/admin credentials. */
export function readMobileAnalyticsConfiguration(): AnalyticsConfiguration | null {
  const mode = process.env.EXPO_PUBLIC_USAGE_ANALYTICS_MODE;
  const environment = process.env.EXPO_PUBLIC_USAGE_ANALYTICS_ENVIRONMENT;
  if (
    (mode !== "cloud" && mode !== "self-hosted") ||
    (environment !== "development" &&
      environment !== "staging" &&
      environment !== "production")
  )
    return null;
  return {
    mode,
    environment,
    backend: process.env.EXPO_PUBLIC_USAGE_ANALYTICS_BACKEND ?? "",
    host: process.env.EXPO_PUBLIC_USAGE_ANALYTICS_HOST ?? "",
    token: process.env.EXPO_PUBLIC_USAGE_ANALYTICS_TOKEN ?? "",
    release: process.env.EXPO_PUBLIC_USAGE_ANALYTICS_RELEASE ?? "",
    recipient: process.env.EXPO_PUBLIC_USAGE_ANALYTICS_RECIPIENT ?? "",
    privacyNotice: process.env.EXPO_PUBLIC_USAGE_ANALYTICS_PRIVACY_NOTICE ?? "",
    syntheticAccountIds: (
      process.env.EXPO_PUBLIC_USAGE_ANALYTICS_SYNTHETIC_ACCOUNTS ?? ""
    )
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  };
}
