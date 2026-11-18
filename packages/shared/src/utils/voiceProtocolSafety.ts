import { isUsageErrorCode } from "@lumoralingo/api";

const SAFE_VOICE_ERROR_CODES = new Set([
  "unauthorized",
  "origin_not_allowed",
  "protocol_version_unsupported",
  "profile_not_found",
  "provider_disabled",
  "invalid_state",
  "utterance_busy",
  "text_chunk_too_large",
  "utterance_too_large",
  "input_queue_full",
  "client_too_slow",
  "provider_rate_limited",
  "provider_unavailable",
  "provider_timeout",
  "provider_protocol_error",
  "provider_auth_failed",
  "provider_output_invalid",
  "audio_format_invalid",
  "session_limit_reached",
  "internal_error",
]);

const VOICE_PROTOCOL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

/**
 * Keeps provider-controlled values out of product state and diagnostics unless
 * they match LumoraLingo's stable voice protocol contract.
 */
export function getSafeVoiceErrorCode(value: unknown): string {
  return typeof value === "string" &&
    (SAFE_VOICE_ERROR_CODES.has(value) || isUsageErrorCode(value))
    ? value
    : "internal_error";
}

export function getSafeVoiceProtocolId(value: unknown): string | null {
  return typeof value === "string" && VOICE_PROTOCOL_ID_PATTERN.test(value)
    ? value
    : null;
}
