export interface ActionFailureFeedback {
  title: string;
  message: string;
  supportCode?: string;
}

export type ActionFailureFallback = Omit<ActionFailureFeedback, "supportCode">;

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
  const nestedDetail = asRecord(details?.detail);
  const directCode =
    record?.request_id ?? details?.request_id ?? nestedDetail?.request_id;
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

const withSupportCode = (
  feedback: ActionFailureFallback,
  failure: unknown,
): ActionFailureFeedback => {
  const supportCode = getSupportCode(failure);
  return supportCode ? { ...feedback, supportCode } : feedback;
};

/**
 * Maps transport-level failures to stable product copy. Raw backend, provider,
 * native, path, and URL details are used only to classify a failure and are
 * never returned as user-facing text.
 */
export function getActionFailureFeedback(
  failure: unknown,
  fallback: ActionFailureFallback,
): ActionFailureFeedback {
  const status = getFailureStatus(failure);
  const message = getFailureMessageForClassification(failure);

  if (status === 401) {
    return withSupportCode(
      {
        title: "Sign-in required",
        message:
          "Your session has expired. Sign in again, then retry this action.",
      },
      failure,
    );
  }

  if (status === 403) {
    return withSupportCode(
      {
        title: "Action not allowed",
        message:
          "This account does not have permission to complete this action.",
      },
      failure,
    );
  }

  if (
    status === 408 ||
    /network request failed|failed to fetch|networkerror|timed?\s*out|offline|unable to resolve host|failed to connect/i.test(
      message,
    )
  ) {
    return withSupportCode(
      {
        title: "Connection problem",
        message: "Check your connection and try again.",
      },
      failure,
    );
  }

  if (status === 413) {
    return withSupportCode(
      {
        title: "File too large",
        message: "The selected file exceeds the server's upload limit.",
      },
      failure,
    );
  }

  if (status === 429) {
    return withSupportCode(
      {
        title: "Please wait",
        message: "The service is busy. Wait a moment, then try again.",
      },
      failure,
    );
  }

  if (status !== null && status >= 500) {
    return withSupportCode(
      {
        title: "Service unavailable",
        message: "The service could not complete this action. Try again later.",
      },
      failure,
    );
  }

  return withSupportCode(fallback, failure);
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
