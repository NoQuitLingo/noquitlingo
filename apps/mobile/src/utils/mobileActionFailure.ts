export interface MobileActionFailureFeedback {
  title: string;
  message: string;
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

const getFailureMessage = (failure: unknown) => {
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

/**
 * Maps transport-level failures to stable product copy while keeping each
 * caller's domain-specific fallback. Raw backend and native error strings are
 * intentionally not exposed by this generic seam.
 */
export function getMobileActionFailureFeedback(
  failure: unknown,
  fallback: MobileActionFailureFeedback,
): MobileActionFailureFeedback {
  const status = getFailureStatus(failure);
  const message = getFailureMessage(failure);

  if (status === 401) {
    return {
      title: "Sign-in required",
      message:
        "Your session has expired. Sign in again, then retry this action.",
    };
  }

  if (status === 403) {
    return {
      title: "Action not allowed",
      message: "This account does not have permission to complete this action.",
    };
  }

  if (
    status === 408 ||
    /network request failed|failed to fetch|networkerror|timed?\s*out|offline|unable to resolve host|failed to connect/i.test(
      message,
    )
  ) {
    return {
      title: "Connection problem",
      message: "Check your connection and try again.",
    };
  }

  if (status === 413) {
    return {
      title: "File too large",
      message: "The selected file exceeds the server's upload limit.",
    };
  }

  if (status === 429) {
    return {
      title: "Please wait",
      message: "The service is busy. Wait a moment, then try again.",
    };
  }

  if (status !== null && status >= 500) {
    return {
      title: "Service unavailable",
      message: "The server could not complete this action. Try again later.",
    };
  }

  return fallback;
}
