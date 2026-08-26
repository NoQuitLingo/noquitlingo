const SENSITIVE_ANALYTICS_ATTRIBUTE_KEYS = new Set([
  "answer",
  "authorization",
  "content",
  "cookie",
  "error",
  "error_message",
  "full_text",
  "key_word",
  "keyword",
  "message",
  "password",
  "prompt",
  "provider_error",
  "provider_message",
  "query",
  "question",
  "raw_error",
  "refresh_token",
  "response_text",
  "secret",
  "sentence",
  "stack",
  "term",
  "text",
  "token",
  "transcript",
  "word",
  "access_token",
  "client_secret",
]);

const SENSITIVE_ANALYTICS_ATTRIBUTE_SUFFIXES = [
  "_answer",
  "_error_message",
  "_message",
  "_prompt",
  "_provider_error",
  "_provider_message",
  "_query",
  "_question",
  "_sentence",
  "_term",
  "_text",
  "_transcript",
  "_word",
] as const;

const MAX_ANALYTICS_ATTRIBUTE_DEPTH = 8;
const MAX_ANALYTICS_ATTRIBUTE_ITEMS = 50;
const SAFE_ANALYTICS_ERROR_CODE = /^[a-z][a-z0-9_.-]{0,63}$/i;
const UNSAFE_ANALYTICS_ERROR_CODE_FRAGMENT =
  /api[_-]?key|authorization|bearer|cookie|password|secret|token|(?:^|[_-])sk[_-]/i;

function normalizeKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/-/g, "_")
    .toLowerCase();
}

function isSensitiveAttributeKey(key: string): boolean {
  const normalized = normalizeKey(key);
  return (
    SENSITIVE_ANALYTICS_ATTRIBUTE_KEYS.has(normalized) ||
    SENSITIVE_ANALYTICS_ATTRIBUTE_SUFFIXES.some((suffix) =>
      normalized.endsWith(suffix),
    )
  );
}

function sanitizeValue(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
): unknown {
  if (
    value == null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "object" || depth >= MAX_ANALYTICS_ATTRIBUTE_DEPTH) {
    return undefined;
  }
  if (seen.has(value)) return undefined;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value
        .slice(0, MAX_ANALYTICS_ATTRIBUTE_ITEMS)
        .map((item) => sanitizeValue(item, depth + 1, seen))
        .filter((item) => item !== undefined);
    }
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (isSensitiveAttributeKey(key)) continue;
      const sanitized = sanitizeValue(item, depth + 1, seen);
      if (sanitized !== undefined) output[key] = sanitized;
    }
    return output;
  } finally {
    seen.delete(value);
  }
}

/**
 * Fail-closed privacy boundary for persistent analytics attributes.
 * Identifiers, counters, enums, timing, and outcome codes remain available;
 * user/provider-authored content is dropped by key before queue persistence.
 */
export function sanitizeAnalyticsAttributes(
  attributes: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!attributes) return {};
  const sanitized = sanitizeValue(attributes, 0, new WeakSet<object>());
  return sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)
    ? (sanitized as Record<string, unknown>)
    : {};
}

/** Provider messages are never accepted as an analytics error code. */
export function sanitizeAnalyticsErrorCode(
  errorCode: string | null | undefined,
): string | undefined {
  const normalized = errorCode?.trim();
  if (!normalized) return undefined;
  return SAFE_ANALYTICS_ERROR_CODE.test(normalized) &&
    !UNSAFE_ANALYTICS_ERROR_CODE_FRAGMENT.test(normalized)
    ? normalized
    : "unclassified_error";
}
