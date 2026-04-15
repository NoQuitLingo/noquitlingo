import { describe, expect, it, vi } from "vitest";

import { runPodcastLocalTranscriptionFlow } from "./runPodcastLocalTranscriptionFlow";

describe("runPodcastLocalTranscriptionFlow", () => {
  it("downloads when needed, resolves the local file, transcribes locally, and saves the result", async () => {
    const events: string[] = [];
    const ensureDownloaded = vi.fn(async () => {
      events.push("download");
    });
    const resolveLocalFilePath = vi.fn(async () => {
      events.push("resolve");
      return "C:/Downloads/podcasts/42.mp3";
    });
    const runLocalTranscription = vi.fn(async (localFilePath: string) => {
      events.push(`transcribe:${localFilePath}`);
      return {
        fullText: "hello world",
        segments: [{ start_time: 0, end_time: 1.2, text: "hello world" }],
      };
    });
    const saveTranscriptionResult = vi.fn(async (payload: unknown) => {
      events.push("save");
      return payload;
    });
    const onStage = vi.fn((stage: string) => {
      events.push(`stage:${stage}`);
    });

    const result = await runPodcastLocalTranscriptionFlow({
      episodeId: 42,
      needsDownload: true,
      ensureDownloaded,
      resolveLocalFilePath,
      runLocalTranscription,
      saveTranscriptionResult,
      onStage,
    });

    expect(events).toEqual([
      "stage:downloading",
      "download",
      "resolve",
      "stage:transcribing",
      "transcribe:C:/Downloads/podcasts/42.mp3",
      "stage:saving",
      "save",
    ]);
    expect(runLocalTranscription).toHaveBeenCalledWith(
      "C:/Downloads/podcasts/42.mp3",
    );
    expect(saveTranscriptionResult).toHaveBeenCalledWith({
      episodeId: 42,
      fullText: "hello world",
      segments: [{ start_time: 0, end_time: 1.2, text: "hello world" }],
    });
    expect(result).toEqual({
      fullText: "hello world",
      segments: [{ start_time: 0, end_time: 1.2, text: "hello world" }],
    });
  });

  it("fails when the desktop local file cannot be resolved", async () => {
    await expect(
      runPodcastLocalTranscriptionFlow({
        episodeId: 9,
        needsDownload: false,
        ensureDownloaded: vi.fn(),
        resolveLocalFilePath: vi.fn(async () => null),
        runLocalTranscription: vi.fn(),
        saveTranscriptionResult: vi.fn(),
      }),
    ).rejects.toThrow("Couldn't find downloaded audio for transcription.");
  });
});
