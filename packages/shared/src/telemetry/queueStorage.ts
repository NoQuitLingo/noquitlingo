import {
  ANALYTICS_LIMITS,
  analyticsQueueKey,
  isRecord,
  type AnalyticsStorage,
} from "./contracts";

/** A retired tab/epoch must never remove a newer grant's optional queue. */
export function purgeOwnedAnalyticsQueue(
  storage: AnalyticsStorage,
  scope: string,
  grantId: string,
): boolean {
  try {
    const key = analyticsQueueKey(scope);
    const raw = storage.getItem(key);
    if (!raw) return true;
    if (raw.length > ANALYTICS_LIMITS.bytes) return false;
    const value: unknown = JSON.parse(raw);
    if (
      !isRecord(value) ||
      value.scope !== scope ||
      typeof value.grant !== "string"
    )
      return false;
    if (value.grant === grantId) storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
