import { getActionFailureFeedback } from "@lumoralingo/shared";

export interface TranscriptionFailureFeedback {
  title: string;
  message: string;
}

export type TranscriptionFailureSource = "audiobook" | "podcast" | "voice";

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;

const getFailureMessage = (failure: unknown) => {
  if (failure instanceof Error && failure.message.trim()) {
    return failure.message.trim();
  }

  const record = asRecord(failure);
  const details = asRecord(record?.details);
  for (const key of ["error_message", "detail", "message"] as const) {
    const value = record?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  if (typeof details?.message === "string" && details.message.trim()) {
    return details.message.trim();
  }

  return "";
};

const getFailureStatus = (failure: unknown) => {
  const record = asRecord(failure);
  const response = asRecord(record?.response);
  const status = Number(record?.status ?? response?.status ?? NaN);
  return Number.isFinite(status) ? status : null;
};

const getFailureCode = (failure: unknown) => {
  const record = asRecord(failure);
  const details = asRecord(record?.details);
  const code =
    record?.error_code ?? record?.code ?? details?.error_code ?? details?.code;
  return typeof code === "string" ? code.trim().toLowerCase() : "";
};

export function getTranscriptionFailureFeedback(
  failure: unknown,
  source: TranscriptionFailureSource,
): TranscriptionFailureFeedback {
  const status = getFailureStatus(failure);
  const code = getFailureCode(failure);
  const message = getFailureMessage(failure);

  if (
    source === "podcast" &&
    /staging public base url|mobile transcription upload|upstream podcast audio url is not allowed/i.test(
      message,
    )
  ) {
    return {
      title: "Mobile transcription unavailable",
      message:
        "This server isn't ready to receive podcast audio from mobile. Ask its administrator to enable mobile transcription, then try again.",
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
        "Transcription isn't available on this server. Ask its administrator to enable transcription, then try again.",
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
        "This account does not have access to transcribe this audio. Check the active account and try again.",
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
      title:
        source === "podcast" ? "Episode is too large" : "Audio is too large",
      message:
        source === "podcast"
          ? "This episode exceeds the server's transcription upload limit."
          : source === "audiobook"
            ? "This audiobook track exceeds the server's transcription limit."
            : "This recording exceeds the server's transcription limit.",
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
    source === "podcast" &&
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

  if (/unsupported audio format|not a supported audio format/i.test(message)) {
    return {
      title: "Audio format not supported",
      message:
        source === "podcast"
          ? "This episode's audio format isn't supported for transcription."
          : source === "audiobook"
            ? "This audiobook's audio format isn't supported for transcription."
            : "This recording format isn't supported. Record it again and try once more.",
    };
  }

  const fallbackMessage =
    source === "podcast"
      ? "We couldn't start transcription for this episode. Try again."
      : source === "audiobook"
        ? "We couldn't start transcription for this audiobook. Try again."
        : "We couldn't transcribe this recording. Try again.";
  return getActionFailureFeedback(failure, {
    title: "Transcription not started",
    message: fallbackMessage,
  });
}

export const getAudiobookTranscriptionFailureFeedback = (failure: unknown) =>
  getTranscriptionFailureFeedback(failure, "audiobook");

export const getPodcastTranscriptionFailureFeedback = (failure: unknown) =>
  getTranscriptionFailureFeedback(failure, "podcast");
