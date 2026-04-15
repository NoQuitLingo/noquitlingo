import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../utils/desktopBridge", () => ({
  getDesktopRuntimeInfo: vi.fn(async () => null),
  isDesktopRuntime: vi.fn(() => false),
  readDesktopBinaryFile: vi.fn(async () => null),
}));

import {
  runDesktopLocalTranscription,
  runPodcastLocalTranscriptionFlow,
} from "./runPodcastLocalTranscriptionFlow";
import {
  getDesktopRuntimeInfo,
  isDesktopRuntime,
  readDesktopBinaryFile,
} from "../../utils/desktopBridge";

describe("runPodcastLocalTranscriptionFlow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getDesktopRuntimeInfo).mockResolvedValue(null);
    vi.mocked(isDesktopRuntime).mockReturnValue(false);
    vi.mocked(readDesktopBinaryFile).mockResolvedValue(null);
    vi.unstubAllGlobals();
  });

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

  it("uses the desktop app origin for local transcription requests in dev", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(getDesktopRuntimeInfo).mockResolvedValue({
      platform: "win32",
      appVersion: "0.0.0-test",
      backendMode: "external",
      appUrl: "http://127.0.0.1:5173/",
      logPath: "C:/temp/desktop.log",
    });
    vi.mocked(readDesktopBinaryFile).mockResolvedValue({
      fileName: "42.mp3",
      mimeType: "audio/mpeg",
      dataBase64: "AQID",
    });

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ job_id: "job-42" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: "completed",
          result: {
            full_text: "hello world",
            segments: [],
          },
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      runDesktopLocalTranscription("C:/Downloads/podcasts/42.mp3"),
    ).resolves.toEqual({
      fullText: "hello world",
      segments: [],
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "http://127.0.0.1:5173/api/transcribe/jobs",
      expect.objectContaining({
        method: "POST",
      }),
    );
    expect(fetchMock.mock.calls[0]?.[1]).not.toEqual(
      expect.objectContaining({
        headers: expect.objectContaining({
          "x-api-key": expect.any(String),
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "http://127.0.0.1:5173/api/transcribe/jobs/job-42",
      expect.any(Object),
    );
  });
});
