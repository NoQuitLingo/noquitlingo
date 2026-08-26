import { DEFAULT_CURRENT_ACTIVITY_LIMITS } from "./limits";
import { sanitizeCurrentActivityValueWithStats } from "./sanitize";
import type {
  ActivityFactV1,
  ActivityProducerFrameV1,
  RegisteredActivitySourceV1,
} from "./types";

export const ACTIVITY_PRODUCER_FRAME_MAX_BYTES = 128 * 1024;
const FACT_TYPE_PATTERN = /^[a-z][a-z0-9_-]*\.[a-z][a-z0-9_-]*\.v[1-9][0-9]*$/i;

export type ActivityProducerFrameRejectionReason =
  | "not_serializable"
  | "frame_too_large"
  | "unsupported_protocol"
  | "invalid_frame"
  | "producer_identity_mismatch";

export type ActivityProducerFrameValidationResult =
  | {
      ok: true;
      frame: ActivityProducerFrameV1;
      approximateJsonSize: number;
      droppedFieldCount: number;
    }
  | {
      ok: false;
      reason: ActivityProducerFrameRejectionReason;
      approximateJsonSize?: number;
    };

function record(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function timestamp(value: unknown): value is string {
  return nonEmptyString(value) && Number.isFinite(Date.parse(value));
}

function optionalSafeCount(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
  );
}

function validDiagnostics(value: unknown): boolean {
  return (
    value === undefined ||
    (record(value) &&
      optionalSafeCount(value.droppedFieldCount) &&
      optionalSafeCount(value.approximateJsonSize))
  );
}

function validSource(value: unknown): value is RegisteredActivitySourceV1 {
  if (!record(value) || !record(value.contribution)) return false;
  const contribution = value.contribution;
  return (
    nonEmptyString(value.ownerId) &&
    (value.role === "primary" ||
      value.role === "companion" ||
      value.role === "ambient") &&
    (value.attention === "focused" ||
      value.attention === "visible" ||
      value.attention === "background" ||
      value.attention === "stale") &&
    timestamp(value.updatedAt) &&
    nonEmptyString(contribution.id) &&
    nonEmptyString(contribution.platform) &&
    nonEmptyString(contribution.domain) &&
    nonEmptyString(contribution.activity) &&
    typeof contribution.priority === "number" &&
    Number.isFinite(contribution.priority) &&
    timestamp(contribution.updatedAt)
  );
}

function validFact(value: unknown): value is ActivityFactV1 {
  if (!record(value)) return false;
  return (
    nonEmptyString(value.id) &&
    nonEmptyString(value.type) &&
    FACT_TYPE_PATTERN.test(value.type) &&
    nonEmptyString(value.domain) &&
    timestamp(value.occurredAt) &&
    nonEmptyString(value.sourceId) &&
    (value.sessionId === undefined || nonEmptyString(value.sessionId)) &&
    (value.sequence === undefined ||
      (Number.isSafeInteger(value.sequence) && Number(value.sequence) > 0)) &&
    (value.projection === "recent_action" ||
      value.projection === "pattern_input" ||
      value.projection === "recent_action_and_pattern" ||
      value.projection === "diagnostic" ||
      value.projection === "none") &&
    (value.payload === undefined || record(value.payload))
  );
}

function validBaseFrame(value: Record<string, unknown>): boolean {
  if (!record(value.producer)) return false;
  return (
    value.protocolVersion === 1 &&
    nonEmptyString(value.producer.id) &&
    nonEmptyString(value.producer.instanceId) &&
    nonEmptyString(value.producer.platform) &&
    (value.producer.version === undefined ||
      nonEmptyString(value.producer.version)) &&
    Number.isSafeInteger(value.seq) &&
    Number(value.seq) > 0 &&
    timestamp(value.sentAt) &&
    validDiagnostics(value.diagnostics)
  );
}

function validSanitizedFrame(value: unknown): value is ActivityProducerFrameV1 {
  if (!record(value) || !validBaseFrame(value)) return false;
  if (value.kind === "heartbeat" || value.kind === "disconnect") return true;
  if (value.kind !== "snapshot") return false;
  if (!Array.isArray(value.sources) || !Array.isArray(value.recentFacts)) {
    return false;
  }
  if (
    value.sources.length > DEFAULT_CURRENT_ACTIVITY_LIMITS.genericArrayItems ||
    value.recentFacts.length > DEFAULT_CURRENT_ACTIVITY_LIMITS.recentFacts
  ) {
    return false;
  }
  return value.sources.every(validSource) && value.recentFacts.every(validFact);
}

export function validateAndSanitizeActivityProducerFrame(
  rawFrame: unknown,
): ActivityProducerFrameValidationResult {
  let serialized: string;
  try {
    serialized = JSON.stringify(rawFrame);
  } catch {
    return { ok: false, reason: "not_serializable" };
  }
  const approximateJsonSize = new TextEncoder().encode(serialized).byteLength;
  if (approximateJsonSize > ACTIVITY_PRODUCER_FRAME_MAX_BYTES) {
    return { ok: false, reason: "frame_too_large", approximateJsonSize };
  }
  if (
    record(rawFrame) &&
    rawFrame.protocolVersion !== undefined &&
    rawFrame.protocolVersion !== 1
  ) {
    return { ok: false, reason: "unsupported_protocol", approximateJsonSize };
  }
  const sanitized = sanitizeCurrentActivityValueWithStats(rawFrame);
  if (!validSanitizedFrame(sanitized.value)) {
    return { ok: false, reason: "invalid_frame", approximateJsonSize };
  }
  return {
    ok: true,
    frame: sanitized.value,
    approximateJsonSize,
    droppedFieldCount: sanitized.droppedFieldCount,
  };
}
