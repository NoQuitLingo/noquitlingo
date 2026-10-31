import { getActionFailureFeedback } from "@lumoralingo/shared";
import { isUsageErrorCode } from "@lumoralingo/api";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";

export interface TranscriptionFailureFeedback {
  title: MessageDescriptor;
  message: MessageDescriptor;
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

  if (isUsageErrorCode(code)) {
    const feedback = getActionFailureFeedback({ ...asRecord(failure), code });
    return {
      title: feedback.titleDescriptor,
      message: feedback.messageDescriptor,
    };
  }

  if (
    source === "podcast" &&
    /staging public base url|mobile transcription upload|upstream podcast audio url is not allowed/i.test(
      message,
    )
  ) {
    return {
      title: describeMessage("errors:transcription.mobileUnavailableTitle"),
      message: describeMessage("errors:transcription.mobileUnavailableMessage"),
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
      title: describeMessage("errors:transcription.unavailableTitle"),
      message: describeMessage("errors:transcription.unavailableMessage"),
    };
  }

  if (status === 401) {
    return {
      title: describeMessage("errors:transcription.signInTitle"),
      message: describeMessage("errors:transcription.signInMessage"),
    };
  }

  if (status === 403) {
    return {
      title: describeMessage("errors:transcription.notAllowedTitle"),
      message: describeMessage("errors:transcription.notAllowedMessage"),
    };
  }

  if (status === 429) {
    return {
      title: describeMessage("errors:transcription.busyTitle"),
      message: describeMessage("errors:transcription.busyMessage"),
    };
  }

  if (
    status === 413 ||
    /too large|maximum upload|upload.*limit|exceeds?.*bytes/i.test(message)
  ) {
    return {
      title: describeMessage(
        source === "podcast"
          ? "errors:transcription.episodeTooLargeTitle"
          : "errors:transcription.audioTooLargeTitle",
      ),
      message: describeMessage(
        source === "podcast"
          ? "errors:transcription.episodeTooLargeMessage"
          : source === "audiobook"
            ? "errors:transcription.audiobookTooLargeMessage"
            : "errors:transcription.recordingTooLargeMessage",
      ),
    };
  }

  if (
    /network request failed|failed to fetch|networkerror|timed?\s*out|offline|unable to resolve host|failed to connect/i.test(
      message,
    )
  ) {
    return {
      title: describeMessage("errors:transcription.connectionTitle"),
      message: describeMessage("errors:transcription.connectionMessage"),
    };
  }

  if (
    source === "podcast" &&
    /unsupported formdatapart|downloaded podcast audio is unavailable|no such file|enoent|prepared podcast.*missing/i.test(
      message,
    )
  ) {
    return {
      title: describeMessage("errors:transcription.downloadUnavailableTitle"),
      message: describeMessage(
        "errors:transcription.downloadUnavailableMessage",
      ),
    };
  }

  if (/unsupported audio format|not a supported audio format/i.test(message)) {
    return {
      title: describeMessage("errors:transcription.formatUnsupportedTitle"),
      message: describeMessage(
        source === "podcast"
          ? "errors:transcription.episodeFormatUnsupportedMessage"
          : source === "audiobook"
            ? "errors:transcription.audiobookFormatUnsupportedMessage"
            : "errors:transcription.recordingFormatUnsupportedMessage",
      ),
    };
  }

  const feedback = getActionFailureFeedback(failure, {
    titleDescriptor: describeMessage("errors:transcription.notStartedTitle"),
    messageDescriptor: describeMessage(
      source === "podcast"
        ? "errors:transcription.episodeNotStartedMessage"
        : source === "audiobook"
          ? "errors:transcription.audiobookNotStartedMessage"
          : "errors:transcription.recordingNotStartedMessage",
    ),
  });
  return {
    title: feedback.titleDescriptor,
    message: feedback.messageDescriptor,
  };
}

export const getAudiobookTranscriptionFailureFeedback = (failure: unknown) =>
  getTranscriptionFailureFeedback(failure, "audiobook");

export const getPodcastTranscriptionFailureFeedback = (failure: unknown) =>
  getTranscriptionFailureFeedback(failure, "podcast");
