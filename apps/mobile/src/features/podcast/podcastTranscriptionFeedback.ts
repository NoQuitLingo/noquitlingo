export interface PodcastTranscriptionFailureFeedback {
  title: string;
  message: string;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;

const getFailureMessage = (failure: unknown) => {
  if (failure instanceof Error && failure.message.trim()) {
    return failure.message.trim();
  }

  const record = asRecord(failure);
  for (const key of ["error_message", "detail", "message"] as const) {
    const value = record?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }

  return "";
};

const getFailureStatus = (failure: unknown) => {
  const status = Number(asRecord(failure)?.status ?? NaN);
  return Number.isFinite(status) ? status : null;
};

const getFailureCode = (failure: unknown) => {
  const record = asRecord(failure);
  const code = record?.error_code ?? record?.code;
  return typeof code === "string" ? code.trim().toLowerCase() : "";
};

const truncateMessage = (message: string) =>
  message.length > 280 ? `${message.slice(0, 277).trimEnd()}...` : message;

export function getPodcastTranscriptionFailureFeedback(
  failure: unknown,
): PodcastTranscriptionFailureFeedback {
  const status = getFailureStatus(failure);
  const code = getFailureCode(failure);
  const message = getFailureMessage(failure);

  if (
    /staging public base url|mobile transcription upload|upstream podcast audio url is not allowed/i.test(
      message,
    )
  ) {
    return {
      title: "Mobile transcription unavailable",
      message:
        "This server cannot accept podcast audio from the mobile app. Ask the server administrator to configure mobile transcription uploads.",
    };
  }

  if (
    status === 503 ||
    code === "transcription_runtime_unavailable" ||
    /provider is disabled|provider.*not configured|engine.*unavailable|not installed|local asr dependencies|transcription worker/i.test(
      message,
    )
  ) {
    return {
      title: "Transcription unavailable",
      message:
        "This server does not have a working transcription provider. Ask the server administrator to configure one, then try again.",
    };
  }

  if (status === 401) {
    return {
      title: "Sign-in required",
      message:
        "Your session has expired. Sign in again, then retry transcription.",
    };
  }

  if (status === 403) {
    return {
      title: "Transcription not allowed",
      message:
        "This account does not have access to transcribe the episode. Check the active account and try again.",
    };
  }

  if (status === 429) {
    return {
      title: "Transcription service busy",
      message: "Wait a moment for another transcription to finish, then retry.",
    };
  }

  if (
    status === 413 ||
    /too large|maximum upload|upload.*limit|exceeds?.*bytes/i.test(message)
  ) {
    return {
      title: "Episode is too large",
      message: "This episode exceeds the server's transcription upload limit.",
    };
  }

  if (
    /network request failed|failed to fetch|networkerror|timed?\s*out|offline|unable to resolve host|failed to connect/i.test(
      message,
    )
  ) {
    return {
      title: "Connection problem",
      message: "Check your internet connection and try again.",
    };
  }

  if (
    /unsupported formdatapart|downloaded podcast audio is unavailable|no such file|enoent|prepared podcast.*missing/i.test(
      message,
    )
  ) {
    return {
      title: "Downloaded audio unavailable",
      message:
        "Delete and download this episode again, then retry transcription.",
    };
  }

  if (
    message &&
    !/^(failed to start (mobile )?transcription|could not start transcription\.?|request failed( with status \d+)?)$/i.test(
      message,
    )
  ) {
    return {
      title: "Transcription failed",
      message: truncateMessage(message),
    };
  }

  return {
    title: "Transcription failed",
    message: "The server could not start transcription. Please try again.",
  };
}
