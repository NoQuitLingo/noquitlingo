import { describe, expect, it } from "vitest";

import { getPodcastTranscriptionFailureFeedback } from "./podcastTranscriptionFeedback";
import { getAudiobookTranscriptionFailureFeedback } from "../transcription/transcriptionFailureFeedback";

const unavailableFeedback = {
  title: { id: "errors:transcription.unavailableTitle" },
  message: { id: "errors:transcription.unavailableMessage" },
};

describe("getPodcastTranscriptionFailureFeedback", () => {
  it("explains when the server has no transcription provider", () => {
    expect(
      getPodcastTranscriptionFailureFeedback({
        status: 503,
        message:
          "Transcription provider is disabled. Configure a local or remote transcription provider.",
      }),
    ).toEqual(unavailableFeedback);
  });

  it("turns a missing backend runtime into the same actionable message", () => {
    expect(
      getPodcastTranscriptionFailureFeedback({
        error_code: "transcription_failed",
        error_message:
          "faster-whisper package not installed. Install the local ASR dependencies.",
      }),
    ).toEqual(unavailableFeedback);
  });

  it.each([
    {
      status: 503,
      message: "Transcription staging public base URL is not configured",
    },
    { message: "502: Upstream podcast audio URL is not allowed" },
  ])("distinguishes a mobile upload configuration failure", (failure) => {
    expect(getPodcastTranscriptionFailureFeedback(failure)).toEqual({
      title: { id: "errors:transcription.mobileUnavailableTitle" },
      message: { id: "errors:transcription.mobileUnavailableMessage" },
    });
  });

  it("does not expose Expo FormData implementation errors", () => {
    const feedback = getPodcastTranscriptionFailureFeedback(
      new Error("Unsupported FormDataPart implementation"),
    );

    expect(feedback).toEqual({
      title: { id: "errors:transcription.downloadUnavailableTitle" },
      message: { id: "errors:transcription.downloadUnavailableMessage" },
    });
    expect(JSON.stringify(feedback)).not.toContain("FormDataPart");
  });

  it("turns network failures into a retryable connection message", () => {
    expect(
      getPodcastTranscriptionFailureFeedback(
        new Error("Network request failed"),
      ),
    ).toEqual({
      title: { id: "errors:transcription.connectionTitle" },
      message: { id: "errors:transcription.connectionMessage" },
    });
  });

  it("maps a known unsupported format without returning backend copy", () => {
    expect(
      getPodcastTranscriptionFailureFeedback({
        status: 400,
        message: "The uploaded file is not a supported audio format.",
      }),
    ).toEqual({
      title: { id: "errors:transcription.formatUnsupportedTitle" },
      message: {
        id: "errors:transcription.episodeFormatUnsupportedMessage",
      },
    });
  });

  it("does not expose an unknown backend reason", () => {
    const feedback = getPodcastTranscriptionFailureFeedback({
      status: 400,
      message: "POST https://private.example?token=secret failed",
    });

    expect(feedback).toEqual({
      title: { id: "errors:transcription.notStartedTitle" },
      message: { id: "errors:transcription.episodeNotStartedMessage" },
    });
    expect(JSON.stringify(feedback)).not.toContain("secret");
  });

  it("maps the audiobook runtime preflight error to actionable copy", () => {
    expect(
      getAudiobookTranscriptionFailureFeedback({
        status: 503,
        message: "Audiobook transcription is not configured on this server.",
        details: {
          code: "transcription_runtime_unavailable",
          message: "Audiobook transcription is not configured on this server.",
        },
      }),
    ).toEqual(unavailableFeedback);
  });
});
