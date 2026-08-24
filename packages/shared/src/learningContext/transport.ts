import { DEFAULT_LEARNING_CONTEXT_LIMITS } from "./limits";
import { sanitizeLearningContextValueWithStats } from "./sanitize";
import type {
  ContextEventV1,
  ContextProducerFrameV1,
  RegisteredLearningContextSource,
} from "./types";

export const CONTEXT_PRODUCER_FRAME_MAX_BYTES = 128 * 1024;
const CONTEXT_EVENT_TYPE_PATTERN =
  /^[a-z][a-z0-9_-]*\.[a-z][a-z0-9_-]*\.v[1-9][0-9]*$/i;

export type ContextProducerFrameRejectionReason =
  | "not_serializable"
  | "frame_too_large"
  | "unsupported_protocol"
  | "invalid_frame"
  | "producer_identity_mismatch";

export type ContextProducerFrameValidationResult =
  | {
      ok: true;
      frame: ContextProducerFrameV1;
      approximateJsonSize: number;
      droppedFieldCount: number;
    }
  | {
      ok: false;
      reason: ContextProducerFrameRejectionReason;
      approximateJsonSize?: number;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isTimestamp(value: unknown): value is string {
  return isNonEmptyString(value) && Number.isFinite(Date.parse(value));
}

function isOptionalSafeCount(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
  );
}

function isValidFrameDiagnostics(value: unknown): boolean {
  return (
    value === undefined ||
    (isRecord(value) &&
      isOptionalSafeCount(value.droppedFieldCount) &&
      isOptionalSafeCount(value.approximateJsonSize))
  );
}

function isValidSource(
  value: unknown,
): value is RegisteredLearningContextSource {
  if (!isRecord(value) || !isRecord(value.surface)) return false;
  const surface = value.surface;
  return (
    isNonEmptyString(value.ownerId) &&
    isNonEmptyString(value.domain) &&
    (value.role === "primary" ||
      value.role === "companion" ||
      value.role === "ambient") &&
    (value.attention === "focused" ||
      value.attention === "visible" ||
      value.attention === "background" ||
      value.attention === "stale") &&
    isTimestamp(value.updatedAt) &&
    isNonEmptyString(surface.id) &&
    isNonEmptyString(surface.platform) &&
    isNonEmptyString(surface.kind) &&
    typeof surface.priority === "number" &&
    Number.isFinite(surface.priority) &&
    isTimestamp(surface.updatedAt)
  );
}

function isValidEvent(value: unknown): value is ContextEventV1 {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.type) &&
    CONTEXT_EVENT_TYPE_PATTERN.test(value.type) &&
    isNonEmptyString(value.domain) &&
    isTimestamp(value.observedAt) &&
    isNonEmptyString(value.sourceId) &&
    (value.surfaceId === undefined || isNonEmptyString(value.surfaceId)) &&
    (value.payload === undefined || isRecord(value.payload))
  );
}

function isValidBaseFrame(value: Record<string, unknown>): boolean {
  if (!isRecord(value.producer)) return false;
  return (
    value.protocolVersion === 1 &&
    isNonEmptyString(value.producer.id) &&
    isNonEmptyString(value.producer.instanceId) &&
    isNonEmptyString(value.producer.platform) &&
    (value.producer.version === undefined ||
      isNonEmptyString(value.producer.version)) &&
    Number.isSafeInteger(value.seq) &&
    Number(value.seq) > 0 &&
    isTimestamp(value.sentAt) &&
    isValidFrameDiagnostics(value.diagnostics)
  );
}

function validateSanitizedFrame(
  value: unknown,
): value is ContextProducerFrameV1 {
  if (!isRecord(value) || !isValidBaseFrame(value)) return false;
  if (value.kind === "heartbeat" || value.kind === "disconnect") return true;
  if (value.kind !== "snapshot") return false;
  if (!Array.isArray(value.sources) || !Array.isArray(value.recentEvents)) {
    return false;
  }
  if (
    value.sources.length > DEFAULT_LEARNING_CONTEXT_LIMITS.genericArrayItems ||
    value.recentEvents.length > DEFAULT_LEARNING_CONTEXT_LIMITS.recentEvents
  ) {
    return false;
  }
  return (
    value.sources.every(isValidSource) && value.recentEvents.every(isValidEvent)
  );
}

export function validateAndSanitizeContextProducerFrame(
  rawFrame: unknown,
): ContextProducerFrameValidationResult {
  let serialized: string;
  try {
    serialized = JSON.stringify(rawFrame);
  } catch {
    return { ok: false, reason: "not_serializable" };
  }

  const approximateJsonSize = new TextEncoder().encode(serialized).byteLength;
  if (approximateJsonSize > CONTEXT_PRODUCER_FRAME_MAX_BYTES) {
    return { ok: false, reason: "frame_too_large", approximateJsonSize };
  }
  if (
    isRecord(rawFrame) &&
    rawFrame.protocolVersion !== undefined &&
    rawFrame.protocolVersion !== 1
  ) {
    return { ok: false, reason: "unsupported_protocol", approximateJsonSize };
  }

  const sanitized = sanitizeLearningContextValueWithStats(rawFrame);
  if (!validateSanitizedFrame(sanitized.value)) {
    return { ok: false, reason: "invalid_frame", approximateJsonSize };
  }

  return {
    ok: true,
    frame: sanitized.value,
    approximateJsonSize,
    droppedFieldCount: sanitized.droppedFieldCount,
  };
}
