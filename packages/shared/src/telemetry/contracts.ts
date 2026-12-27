/** Explicit, optional usage events. Never pass functional learning records here. */
export const ANALYTICS_POLICY_VERSION = 1;
export const ANALYTICS_DEFINITION_VERSION = 1;
export const analyticsQueueKey = (scope: string) =>
  `noquitlingo:analytics:queue:v1:${scope}`;
export const ANALYTICS_LIMITS = {
  events: 100,
  bytes: 64 * 1024,
  batch: 20,
  maxAgeMs: 24 * 60 * 60 * 1000,
  flushMs: 30_000,
  requestMs: 5_000,
} as const;

export type AnalyticsPlatform = "web" | "android" | "ios" | "desktop";
export type AnalyticsEnvironment = "development" | "staging" | "production";
export type AnalyticsFeature =
  "reading" | "podcast" | "audiobook" | "study" | "review";
export type AnalyticsEvent =
  | "reading_opened"
  | "reading_ready"
  | "reading_engaged"
  | "listening_requested"
  | "listening_started"
  | "listening_engaged"
  | "study_activity_completed"
  | "learning_visit_qualified";

export interface AnalyticsMetadata {
  platform: AnalyticsPlatform;
  environment: AnalyticsEnvironment;
  release: string;
}

export interface AnalyticsMilestone {
  event: AnalyticsEvent;
  feature: AnalyticsFeature;
  /** Random visit/attempt codes, never content, account or backend session IDs. */
  visitId: string;
  attemptId: string;
}

/** Synchronous local-only storage: localStorage or MMKV, never synced preferences. */
export interface AnalyticsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface AnalyticsDestination {
  host: string;
  token: string;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const isRandomId = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
    value,
  );
export const isPseudonym = (value: unknown): value is string =>
  typeof value === "string" && /^ph1_[0-9a-f]{64}$/.test(value);

export function validMetadata(value: unknown): value is AnalyticsMetadata {
  return (
    isRecord(value) &&
    ["web", "android", "ios", "desktop"].includes(String(value.platform)) &&
    ["development", "staging", "production"].includes(
      String(value.environment),
    ) &&
    typeof value.release === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$/.test(value.release)
  );
}

export function validMilestone(value: unknown): value is AnalyticsMilestone {
  if (
    !isRecord(value) ||
    !isRandomId(value.visitId) ||
    !isRandomId(value.attemptId)
  )
    return false;
  switch (value.event) {
    case "reading_opened":
    case "reading_ready":
    case "reading_engaged":
      return value.feature === "reading";
    case "listening_requested":
    case "listening_started":
    case "listening_engaged":
      return value.feature === "podcast" || value.feature === "audiobook";
    case "study_activity_completed":
      return value.feature === "study" || value.feature === "review";
    case "learning_visit_qualified":
      return ["reading", "podcast", "audiobook", "study", "review"].includes(
        String(value.feature),
      );
    default:
      return false;
  }
}

export function normalizeDestination(
  value: AnalyticsDestination,
): AnalyticsDestination | null {
  try {
    const url = new URL(value.host);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.search ||
      url.hash ||
      url.pathname !== "/" ||
      !/^phc_[A-Za-z0-9_-]{16,200}$/.test(value.token)
    )
      return null;
    // No inferred default destination: a self-host must explicitly configure its own.
    return { host: url.origin, token: value.token };
  } catch {
    return null;
  }
}
