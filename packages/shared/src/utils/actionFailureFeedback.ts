import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";

import { isUsageErrorCode, safeUsageParams } from "@noquitlingo/api";
import { isInsecurePodcastAudioError } from "../podcastMedia";

export interface ActionFailureFeedback {
  /** @deprecated Resolve titleDescriptor at the presentation boundary. */
  title: string;
  /** @deprecated Resolve messageDescriptor at the presentation boundary. */
  message: string;
  titleDescriptor: MessageDescriptor;
  messageDescriptor: MessageDescriptor;
  category: ActionFailureCategory;
  supportCode?: string;
}

export interface ActionFailureFallback {
  /** @deprecated Supply titleDescriptor for locale-neutral product copy. */
  title?: string;
  /** @deprecated Supply messageDescriptor for locale-neutral product copy. */
  message?: string;
  titleDescriptor?: MessageDescriptor;
  messageDescriptor?: MessageDescriptor;
}

export type ActionFailureSeverity = "warning" | "error";

export type ActionFailureCategory =
  | "cancelled"
  | "authentication"
  | "authorization"
  | "connection"
  | "file_too_large"
  | "rate_limited"
  | "service"
  | "unknown";

export interface ActionFailureDiagnosticContext {
  operation: string;
  severity?: ActionFailureSeverity;
}

export interface ActionFailureDiagnostics {
  event: "client.action_failure";
  operation: string;
  severity: ActionFailureSeverity;
  category: ActionFailureCategory;
  status?: number;
  code?: string;
  errorName?: string;
  supportCode?: string;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;

const getFailureStatus = (failure: unknown) => {
  const record = asRecord(failure);
  const response = asRecord(record?.response);
  const status = Number(record?.status ?? response?.status ?? NaN);
  return Number.isFinite(status) ? status : null;
};

const getFailureMessageForClassification = (failure: unknown) => {
  if (failure instanceof Error && failure.message.trim()) {
    return failure.message.trim();
  }

  const record = asRecord(failure);
  const details = asRecord(record?.details);
  for (const value of [record?.message, details?.message, record?.detail]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }

  return "";
};

const sanitizeDiagnosticToken = (
  value: unknown,
  fallback?: string,
): string | undefined => {
  if (typeof value !== "string") return fallback;
  const normalized = value.trim().replace(/[^a-zA-Z0-9_.:-]+/g, "_");
  return normalized ? normalized.slice(0, 120) : fallback;
};

const getFailureCode = (failure: unknown): string | undefined => {
  const record = asRecord(failure);
  const details = asRecord(record?.details);
  const nestedDetail = asRecord(details?.detail);
  const value =
    record?.code ??
    record?.error_code ??
    details?.code ??
    details?.error_code ??
    nestedDetail?.code ??
    nestedDetail?.error_code;
  if (typeof value !== "string") return undefined;
  const code = value.trim();
  return /^[a-z][a-z0-9_.:-]{0,79}$/.test(code) ? code : undefined;
};

const SAFE_ERROR_NAMES = new Set([
  "AbortError",
  "ApiError",
  "AxiosError",
  "DOMException",
  "Error",
  "InteractiveTTSClientError",
  "NetworkError",
  "NotAllowedError",
  "NotFoundError",
  "QuotaExceededError",
  "RangeError",
  "RealtimeCaptionClientError",
  "RealtimeConversationClientError",
  "ReferenceError",
  "SecurityError",
  "SpeechSynthesisApiError",
  "SyntaxError",
  "TimeoutError",
  "TypeError",
]);

const getSafeErrorName = (failure: unknown): string | undefined => {
  const value =
    failure instanceof Error ? failure.name : asRecord(failure)?.name;
  return typeof value === "string" && SAFE_ERROR_NAMES.has(value)
    ? value
    : undefined;
};

const getFailureCategory = (failure: unknown): ActionFailureCategory => {
  const status = getFailureStatus(failure);
  const message = getFailureMessageForClassification(failure);
  const errorName =
    failure instanceof Error ? failure.name : asRecord(failure)?.name;

  if (errorName === "AbortError") return "cancelled";
  if (status === 401) return "authentication";
  if (status === 403) return "authorization";
  if (
    status === 408 ||
    /network request failed|failed to fetch|networkerror|timed?\s*out|offline|unable to resolve host|failed to connect/i.test(
      message,
    )
  ) {
    return "connection";
  }
  if (status === 413) return "file_too_large";
  if (status === 429) return "rate_limited";
  if (status !== null && status >= 500) return "service";
  return "unknown";
};

const getSupportCode = (failure: unknown): string | undefined => {
  const record = asRecord(failure);
  const details = asRecord(record?.details);
  const params = asRecord(record?.params);
  const nestedDetail = asRecord(details?.detail);
  const directCode =
    record?.requestId ??
    record?.request_id ??
    params?.request_id ??
    details?.request_id ??
    nestedDetail?.request_id;
  if (typeof directCode === "string" && directCode.trim()) {
    return sanitizeDiagnosticToken(directCode);
  }

  const response = asRecord(record?.response);
  const headers = response?.headers;
  if (
    headers &&
    typeof headers === "object" &&
    "get" in headers &&
    typeof headers.get === "function"
  ) {
    const headerCode = headers.get("X-Request-ID");
    if (typeof headerCode === "string" && headerCode.trim()) {
      return sanitizeDiagnosticToken(headerCode);
    }
  }

  return undefined;
};

const ERROR_DESCRIPTORS = {
  authentication: {
    title: describeMessage("errors:authentication.title"),
    message: describeMessage("errors:authentication.message"),
  },
  authorization: {
    title: describeMessage("errors:authorization.title"),
    message: describeMessage("errors:authorization.message"),
  },
  connection: {
    title: describeMessage("errors:connection.title"),
    message: describeMessage("errors:connection.message"),
  },
  file_too_large: {
    title: describeMessage("errors:fileTooLarge.title"),
    message: describeMessage("errors:fileTooLarge.message"),
  },
  rate_limited: {
    title: describeMessage("errors:rateLimited.title"),
    message: describeMessage("errors:rateLimited.message"),
  },
  service: {
    title: describeMessage("errors:service.title"),
    message: describeMessage("errors:service.message"),
  },
  unknown: {
    title: describeMessage("errors:generic.title"),
    message: describeMessage("errors:generic.message"),
  },
} as const;

const withSupportCode = (
  feedback: ActionFailureFallback,
  failure: unknown,
  category: ActionFailureCategory,
): ActionFailureFeedback => {
  const descriptors =
    category in ERROR_DESCRIPTORS
      ? ERROR_DESCRIPTORS[category as keyof typeof ERROR_DESCRIPTORS]
      : ERROR_DESCRIPTORS.unknown;
  const result: ActionFailureFeedback = {
    title: feedback.title ?? "",
    message: feedback.message ?? "",
    titleDescriptor: feedback.titleDescriptor ?? descriptors.title,
    messageDescriptor: feedback.messageDescriptor ?? descriptors.message,
    category,
  };
  const supportCode = getSupportCode(failure);
  return supportCode ? { ...result, supportCode } : result;
};

/**
 * Maps transport-level failures to stable locale-neutral descriptors. Raw
 * backend, provider, native, path, and URL details are used only to classify a
 * failure and are never returned as user-facing text.
 */
export function getActionFailureFeedback(
  failure: unknown,
  fallback: ActionFailureFallback = {},
): ActionFailureFeedback {
  const status = getFailureStatus(failure);
  const message = getFailureMessageForClassification(failure);
  const code = getFailureCode(failure);
  if (isInsecurePodcastAudioError(failure)) {
    return withSupportCode(
      {
        titleDescriptor: describeMessage("podcast:audioSecurity.title"),
        messageDescriptor: describeMessage("podcast:audioSecurity.message"),
      },
      failure,
      "unknown",
    );
  }
  if (code === "ai.consent.required") {
    return withSupportCode(
      {
        titleDescriptor: describeMessage("settings:aiConsent.title"),
        messageDescriptor: describeMessage(
          "settings:aiConsent.permissionRequired",
        ),
      },
      failure,
      "authorization",
    );
  }
  if (
    code === "content.upload.monthly.limit" ||
    (status === 403 && code === "content.upload.disabled")
  ) {
    const monthly = code === "content.upload.monthly.limit";
    return withSupportCode(
      {
        titleDescriptor: describeMessage("sources:uploads.errors.title"),
        messageDescriptor: describeMessage(
          monthly
            ? "sources:uploads.errors.monthlyLimit"
            : "sources:uploads.errors.typeDisabled",
        ),
      },
      failure,
      monthly ? "rate_limited" : "authorization",
    );
  }
  if (isUsageErrorCode(code)) {
    const key = {
      "usage.rate_limited": "errors:usage.rateLimited",
      "usage.concurrency_limited": "errors:usage.concurrencyLimited",
      "usage.quota_exhausted": "errors:usage.quotaExhausted",
      "usage.temporarily_unavailable": "errors:usage.temporarilyUnavailable",
      "usage.operation_conflict": "errors:usage.operationConflict",
      "usage.email_verification_required":
        "errors:usage.emailVerificationRequired",
    } as const;
    const params = safeUsageParams(asRecord(failure)?.params);
    const resetAt =
      typeof params.reset_at === "string" ? new Date(params.reset_at) : null;
    return withSupportCode(
      {
        titleDescriptor: describeMessage("errors:usage.title"),
        messageDescriptor:
          code === "usage.quota_exhausted" && resetAt
            ? describeMessage("errors:usage.quotaResets", { resetAt })
            : describeMessage(key[code]),
      },
      failure,
      code === "usage.email_verification_required"
        ? "authorization"
        : code === "usage.temporarily_unavailable"
          ? "service"
          : "rate_limited",
    );
  }

  if (status === 401) {
    return withSupportCode({}, failure, "authentication");
  }

  if (status === 403) {
    return withSupportCode({}, failure, "authorization");
  }

  if (
    status === 408 ||
    /network request failed|failed to fetch|networkerror|timed?\s*out|offline|unable to resolve host|failed to connect/i.test(
      message,
    )
  ) {
    return withSupportCode({}, failure, "connection");
  }

  if (status === 413) {
    return withSupportCode({}, failure, "file_too_large");
  }

  if (status === 429) {
    return withSupportCode({}, failure, "rate_limited");
  }

  if (status !== null && status >= 500) {
    return withSupportCode({}, failure, "service");
  }

  return withSupportCode(fallback, failure, getFailureCategory(failure));
}

/**
 * Produces bounded diagnostic metadata for developer logs. It intentionally
 * excludes exception messages, URLs, file paths, request bodies, and content.
 */
export function getActionFailureDiagnostics(
  failure: unknown,
  context: ActionFailureDiagnosticContext,
): ActionFailureDiagnostics {
  const status = getFailureStatus(failure);
  const code = getFailureCode(failure);
  const supportCode = getSupportCode(failure);
  const errorName = getSafeErrorName(failure);
  const operation = sanitizeDiagnosticToken(context.operation, "unknown")!;

  return {
    event: "client.action_failure",
    operation,
    severity: context.severity ?? "error",
    category: getFailureCategory(failure),
    ...(status === null ? {} : { status }),
    ...(code ? { code } : {}),
    ...(errorName ? { errorName } : {}),
    ...(supportCode ? { supportCode } : {}),
  };
}

/**
 * Reports failures raised inside cross-platform hooks without exposing raw
 * exceptions. Platform-specific callers may use their own reporter when they
 * need different routing or presentation behavior.
 */
export function reportSharedActionFailure(
  failure: unknown,
  context: ActionFailureDiagnosticContext,
): ActionFailureDiagnostics {
  const diagnostics = getActionFailureDiagnostics(failure, context);
  if (diagnostics.category !== "cancelled") {
    console.warn(`[${diagnostics.event}]`, diagnostics);
  }
  return diagnostics;
}
