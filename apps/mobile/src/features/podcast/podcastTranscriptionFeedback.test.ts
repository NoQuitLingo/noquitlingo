import { describe, expect, it } from "vitest";

import { getPodcastTranscriptionFailureFeedback } from "./podcastTranscriptionFeedback";
import { getAudiobookTranscriptionFailureFeedback } from "../transcription/transcriptionFailureFeedback";

describe("getPodcastTranscriptionFailureFeedback", () => {
  it("explains when the server has no transcription provider", () => {
    expect(
      getPodcastTranscriptionFailureFeedback({
        status: 503,
        message:
          "Transcription provider is disabled. Configure a local or remote transcription provider.",
      }),
    ).toEqual({
      title: "Transcription unavailable",
      message:
        "This server does not have a working transcription provider. Ask the server administrator to configure one, then try again.",
    });
  });

  it("turns a missing backend runtime into the same actionable message", () => {
    expect(
      getPodcastTranscriptionFailureFeedback({
        error_code: "transcription_failed",
        error_message:
          "faster-whisper package not installed. Install the local ASR dependencies.",
      }),
    ).toEqual({
      title: "Transcription unavailable",
      message:
        "This server does not have a working transcription provider. Ask the server administrator to configure one, then try again.",
    });
  });

  it.each([
    {
      status: 503,
      message: "Transcription staging public base URL is not configured",
    },
    { message: "502: Upstream podcast audio URL is not allowed" },
  ])("distinguishes a mobile upload configuration failure", (failure) => {
    expect(getPodcastTranscriptionFailureFeedback(failure)).toEqual({
      title: "Mobile transcription unavailable",
      message:
        "This server cannot accept podcast audio from the mobile app. Ask the server administrator to configure mobile transcription uploads.",
    });
  });

  it("does not expose Expo FormData implementation errors", () => {
    const feedback = getPodcastTranscriptionFailureFeedback(
      new Error("Unsupported FormDataPart implementation"),
    );

    expect(feedback).toEqual({
      title: "Downloaded audio unavailable",
      message:
        "Delete and download this episode again, then retry transcription.",
    });
    expect(feedback.message).not.toContain("FormDataPart");
  });

  it("turns network failures into a retryable connection message", () => {
    expect(
      getPodcastTranscriptionFailureFeedback(
        new Error("Network request failed"),
      ),
    ).toEqual({
      title: "Connection problem",
      message: "Check your internet connection and try again.",
    });
  });

  it("preserves a specific safe backend reason", () => {
    expect(
      getPodcastTranscriptionFailureFeedback({
        status: 400,
        message: "The uploaded file is not a supported audio format.",
      }),
    ).toEqual({
      title: "Transcription failed",
      message: "The uploaded file is not a supported audio format.",
    });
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
    ).toEqual({
      title: "Transcription unavailable",
      message:
        "This server does not have a working transcription provider. Ask the server administrator to configure one, then try again.",
    });
  });
});
