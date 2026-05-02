import { describe, expect, it } from "vitest";

import { getPodcastTranscriptAction } from "./transcriptionAction";

describe("getPodcastTranscriptAction", () => {
  it("opens intensive listening when the transcript is ready", () => {
    expect(getPodcastTranscriptAction("completed")).toMatchObject({
      kind: "open",
      label: "Transcript Ready",
      disabled: false,
      force: false,
    });
  });

  it("waits while transcription is already running", () => {
    expect(getPodcastTranscriptAction("processing")).toMatchObject({
      kind: "wait",
      label: "Transcribing",
      disabled: true,
      force: false,
    });
  });

  it("retries failed transcription jobs with force", () => {
    expect(getPodcastTranscriptAction("failed")).toMatchObject({
      kind: "retry",
      label: "Retry Transcript",
      disabled: false,
      force: true,
    });
  });

  it("starts a new transcription job when no transcript exists", () => {
    expect(getPodcastTranscriptAction("none")).toMatchObject({
      kind: "start",
      label: "Generate Transcript",
      disabled: false,
      force: false,
    });
  });
});
