import { isUsageErrorCode, safeUsageParams } from "@noquitlingo/api";
import type {
  ContextualLookupErrorCode,
  ContextualLookupSseEvent,
} from "./contracts";

const KNOWN_ERROR_CODES = new Set<ContextualLookupErrorCode>([
  "ai.consent.required",
  "provider_unavailable",
  "provider_timeout",
  "upstream_error",
  "empty_response",
  "invalid_request",
  "feature_unavailable",
  "network_error",
  "protocol_error",
]);

export class ContextualLookupSseProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContextualLookupSseProtocolError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Runtime validation for the hand-written event contract OpenAPI cannot model. */
export function parseContextualLookupSseEvent(
  value: unknown,
): ContextualLookupSseEvent {
  if (!isRecord(value) || typeof value.type !== "string") {
    throw new ContextualLookupSseProtocolError("Invalid SSE event shape.");
  }
  if (value.type === "chunk") {
    if (typeof value.content !== "string" || !value.content) {
      throw new ContextualLookupSseProtocolError("Invalid chunk event.");
    }
    return { type: "chunk", content: value.content };
  }
  if (value.type === "done") return { type: "done" };
  if (value.type === "error") {
    if (
      typeof value.code !== "string" ||
      (!KNOWN_ERROR_CODES.has(value.code as ContextualLookupErrorCode) &&
        !isUsageErrorCode(value.code)) ||
      typeof value.message !== "string" ||
      !value.message ||
      typeof value.retryable !== "boolean"
    ) {
      throw new ContextualLookupSseProtocolError("Invalid error event.");
    }
    return {
      type: "error",
      code: value.code as ContextualLookupErrorCode,
      message: value.message,
      retryable:
        value.code !== "ai.consent.required" &&
        !isUsageErrorCode(value.code) &&
        value.retryable,
      ...(isUsageErrorCode(value.code)
        ? { params: safeUsageParams(value.params) }
        : {}),
    };
  }
  throw new ContextualLookupSseProtocolError("Unknown SSE event type.");
}
