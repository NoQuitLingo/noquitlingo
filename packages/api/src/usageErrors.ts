let actionSequence = 0;

/** One key per intentional action; callers may retain it when checking/replaying. */
export function createUsageIdempotencyKey(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `action-${Date.now().toString(36)}-${(++actionSequence).toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** Stable hosted-usage protocol values. Never display upstream messages. */
export const USAGE_ERROR_MESSAGES = {
  "usage.rate_limited": "Too many AI operations. Try again shortly.",
  "usage.concurrency_limited":
    "Finish an active AI operation before starting another.",
  "usage.quota_exhausted": "Your free AI allowance is exhausted.",
  "usage.temporarily_unavailable": "AI is temporarily unavailable.",
  "usage.operation_conflict": "This action already exists. Check its status.",
  "usage.email_verification_required": "Verify your account email to use AI.",
} as const;

export type UsageErrorCode = keyof typeof USAGE_ERROR_MESSAGES;
export function isUsageErrorCode(value: unknown): value is UsageErrorCode {
  return (
    typeof value === "string" && Object.hasOwn(USAGE_ERROR_MESSAGES, value)
  );
}

export function usageFailureFromPayload(value: unknown): {
  code: UsageErrorCode;
  params: Record<string, unknown>;
  retryable: false;
} | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Record<string, unknown>;
  const code = typeof source.error === "string" ? source.error : source.code;
  return isUsageErrorCode(code)
    ? { code, params: safeUsageParams(source.params), retryable: false }
    : null;
}

export function safeUsageParams(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  if (
    typeof source.reset_at === "string" &&
    source.reset_at.length <= 40 &&
    /^\d{4}-\d{2}-\d{2}T/.test(source.reset_at) &&
    Number.isFinite(Date.parse(source.reset_at))
  )
    result.reset_at = source.reset_at;
  if (
    typeof source.feature === "string" &&
    [
      "text_ai",
      "image_generation",
      "paid_speech",
      "audio_transcription",
      "realtime_conversation",
      "ocr",
      "realtime_captions",
      "interactive_speech",
    ].includes(source.feature)
  )
    result.feature = source.feature;
  if (
    typeof source.limit_type === "string" &&
    ["daily", "monthly"].includes(source.limit_type)
  )
    result.limit_type = source.limit_type;
  if (
    typeof source.operation_id === "string" &&
    /^[a-zA-Z0-9_-]{1,64}$/.test(source.operation_id)
  )
    result.operation_id = source.operation_id;
  if (
    typeof source.operation_state === "string" &&
    ["active", "queued", "complete", "uncertain", "cancelled"].includes(
      source.operation_state,
    )
  )
    result.operation_state = source.operation_state;
  if (
    typeof source.retry_after_seconds === "number" &&
    Number.isInteger(source.retry_after_seconds) &&
    source.retry_after_seconds >= 0 &&
    source.retry_after_seconds <= 86400
  )
    result.retry_after_seconds = source.retry_after_seconds;
  result.available_actions = ["wait"];
  return result;
}
