import { describe, expect, it } from "vitest";

import {
  getPodcastTranscriptAction,
  getPodcastTranscriptStartRequirement,
  isPodcastTranscriptActionPressDisabled,
  resolveCanonicalPodcastTranscriptAction,
} from "./transcriptionAction";

describe("getPodcastTranscriptAction", () => {
  it("opens intensive listening when the transcript is ready", () => {
    expect(getPodcastTranscriptAction("completed")).toEqual({
      kind: "open",
      labelDescriptor: { id: "podcast:transcription.action.label" },
      descriptionDescriptor: { id: "podcast:transcription.action.open" },
      disabled: false,
      force: false,
    });
  });

  it("starts transcript generation for intensive listening", () => {
    expect(getPodcastTranscriptAction("none")).toEqual({
      kind: "start",
      labelDescriptor: { id: "podcast:transcription.action.label" },
      descriptionDescriptor: { id: "podcast:transcription.action.start" },
      disabled: false,
      force: false,
    });
  });

  it("waits while transcription is already running", () => {
    expect(getPodcastTranscriptAction("processing")).toMatchObject({
      kind: "wait",
      labelDescriptor: { id: "podcast:transcription.action.label" },
      descriptionDescriptor: { id: "podcast:transcription.action.wait" },
      disabled: true,
      force: false,
    });
  });

  it("retries failed transcription jobs with force", () => {
    expect(getPodcastTranscriptAction("failed")).toMatchObject({
      kind: "retry",
      labelDescriptor: { id: "podcast:transcription.action.label" },
      descriptionDescriptor: { id: "podcast:transcription.action.retry" },
      disabled: false,
      force: true,
    });
  });

  it("does not introduce study vocabulary in transcript action descriptions", () => {
    for (const status of [
      "none",
      "completed",
      "failed",
      "pending",
      "processing",
    ]) {
      expect(
        getPodcastTranscriptAction(status).descriptionDescriptor.id,
      ).not.toMatch(/study/i);
    }
  });

  it("requires a downloaded audio file before starting exact-audio transcription", () => {
    expect(
      getPodcastTranscriptStartRequirement({
        action: getPodcastTranscriptAction("none"),
        hasDownloadedAudio: false,
        hasActiveDownload: false,
      }),
    ).toBe("download-first");
  });

  it("waits for an active download before starting exact-audio transcription", () => {
    expect(
      getPodcastTranscriptStartRequirement({
        action: getPodcastTranscriptAction("none"),
        hasDownloadedAudio: false,
        hasActiveDownload: true,
      }),
    ).toBe("wait-for-download");
  });

  it("allows upload transcription when the downloaded audio is available", () => {
    expect(
      getPodcastTranscriptStartRequirement({
        action: getPodcastTranscriptAction("failed"),
        hasDownloadedAudio: true,
        hasActiveDownload: false,
      }),
    ).toBe("upload-and-start");
  });

  it("opens immediately when a transcript is already completed", () => {
    expect(
      getPodcastTranscriptStartRequirement({
        action: getPodcastTranscriptAction("completed"),
        hasDownloadedAudio: false,
        hasActiveDownload: false,
      }),
    ).toBe("open");
  });

  it("uploads downloaded audio when a new transcript is needed", () => {
    expect(
      getPodcastTranscriptStartRequirement({
        action: getPodcastTranscriptAction("none"),
        hasDownloadedAudio: true,
        hasActiveDownload: false,
      }),
    ).toBe("upload-and-start");
  });

  it("keeps pending transcript actions pressable so the shared flow can wait and poll", () => {
    const action = getPodcastTranscriptAction("processing");

    expect(action.kind).toBe("wait");
    expect(isPodcastTranscriptActionPressDisabled(action)).toBe(false);
  });

  it("opens when canonical status is completed even if local metadata is stale", async () => {
    const upserts: Array<[number, string]> = [];

    const action = await resolveCanonicalPodcastTranscriptAction({
      episodeId: 42,
      localStatus: "none",
      fetchEpisodeStatus: async () => "completed",
      upsertEpisodeTranscriptStatus: (episodeId, status) => {
        upserts.push([episodeId, status]);
      },
    });

    expect(action.kind).toBe("open");
    expect(action.descriptionDescriptor).toEqual({
      id: "podcast:transcription.action.open",
    });
    expect(upserts).toEqual([[42, "completed"]]);
  });

  it("falls back to local action when canonical status cannot be fetched", async () => {
    const action = await resolveCanonicalPodcastTranscriptAction({
      episodeId: 42,
      localStatus: "failed",
      fetchEpisodeStatus: async () => {
        throw new Error("offline");
      },
    });

    expect(action.kind).toBe("retry");
    expect(action.force).toBe(true);
  });
});
