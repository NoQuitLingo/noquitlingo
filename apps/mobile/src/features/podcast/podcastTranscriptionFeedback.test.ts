import { describe, expect, it } from "vitest";

import { getPodcastTranscriptionFailureFeedback } from "./podcastTranscriptionFeedback";
import { getAudiobookTranscriptionFailureFeedback } from "../transcription/transcriptionFailureFeedback";

const unavailableMessage =
  "Transcription isn't available on this server. Ask its administrator to enable transcription, then try again.";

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
      message: unavailableMessage,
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
      message: unavailableMessage,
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
        "This server isn't ready to receive podcast audio from mobile. Ask its administrator to enable mobile transcription, then try again.",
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

  it("maps a known unsupported format without returning backend copy", () => {
    expect(
      getPodcastTranscriptionFailureFeedback({
        status: 400,
        message: "The uploaded file is not a supported audio format.",
      }),
    ).toEqual({
      title: "Audio format not supported",
      message: "This episode's audio format isn't supported for transcription.",
    });
  });

  it("does not expose an unknown backend reason", () => {
    const feedback = getPodcastTranscriptionFailureFeedback({
      status: 400,
      message: "POST https://private.example?token=secret failed",
    });

    expect(feedback).toEqual({
      title: "Transcription not started",
      message: "We couldn't start transcription for this episode. Try again.",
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
    ).toEqual({
      title: "Transcription unavailable",
      message: unavailableMessage,
    });
  });
});
