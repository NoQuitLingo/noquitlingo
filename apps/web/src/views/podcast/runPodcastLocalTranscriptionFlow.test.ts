import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../utils/desktopBridge", () => ({
  getDesktopRuntimeInfo: vi.fn(async () => null),
  isDesktopRuntime: vi.fn(() => false),
  loadDesktopSettingsSnapshot: vi.fn(async () => ({ desktopRuntimeMode: "cloud" })),
}));

vi.mock("../../api/auth", () => ({
  getAuthBaseUrl: vi.fn(() => ""),
}));

vi.mock("../../api/podcast", () => ({
  saveTranscriptionResult: vi.fn(async (payload: unknown) => payload),
}));

import {
  runDesktopLocalTranscription,
  runPodcastLocalTranscriptionFlow,
} from "./runPodcastLocalTranscriptionFlow";
import {
  getDesktopRuntimeInfo,
  isDesktopRuntime,
  loadDesktopSettingsSnapshot,
} from "../../utils/desktopBridge";
import { getAuthBaseUrl } from "../../api/auth";
import { saveTranscriptionResult } from "../../api/podcast";

describe("runPodcastLocalTranscriptionFlow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getDesktopRuntimeInfo).mockResolvedValue(null);
    vi.mocked(isDesktopRuntime).mockReturnValue(false);
    vi.mocked(loadDesktopSettingsSnapshot).mockResolvedValue({
      desktopRuntimeMode: "cloud",
    });
    vi.mocked(getAuthBaseUrl).mockReturnValue("");
    vi.mocked(saveTranscriptionResult).mockResolvedValue(undefined);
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

  it("blocks Local-Only transcription before remote transcript persistence can run", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(loadDesktopSettingsSnapshot).mockResolvedValue({
      desktopRuntimeMode: "local-only",
    });
    const ensureDownloaded = vi.fn();
    const resolveLocalFilePath = vi.fn();
    const runLocalTranscription = vi.fn();

    await expect(
      runPodcastLocalTranscriptionFlow({
        episodeId: 42,
        needsDownload: true,
        ensureDownloaded,
        resolveLocalFilePath,
        runLocalTranscription,
      }),
    ).rejects.toThrow(
      "Podcast transcript generation in Local-Only mode needs the local transcript artifact adapter before it can run.",
    );

    expect(ensureDownloaded).not.toHaveBeenCalled();
    expect(resolveLocalFilePath).not.toHaveBeenCalled();
    expect(runLocalTranscription).not.toHaveBeenCalled();
  });

  it("allows desktop Local-Only transcription to persist to the active remote backend", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(loadDesktopSettingsSnapshot).mockResolvedValue({
      desktopRuntimeMode: "local-only",
    });
    vi.mocked(getAuthBaseUrl).mockReturnValue("http://203.0.113.10");

    await expect(
      runPodcastLocalTranscriptionFlow({
        episodeId: 42,
        needsDownload: false,
        ensureDownloaded: vi.fn(),
        resolveLocalFilePath: vi.fn(async () => "D:/podcasts/42.mp3"),
        runLocalTranscription: vi.fn(async () => ({
          fullText: "remote save",
          segments: [],
        })),
      }),
    ).resolves.toEqual({ fullText: "remote save", segments: [] });

    expect(saveTranscriptionResult).toHaveBeenCalledWith({
      episodeId: 42,
      fullText: "remote save",
      segments: [],
    });
  });

  it("uses the desktop app origin and submits local_file_path for local transcription jobs", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(getDesktopRuntimeInfo).mockResolvedValue({
      platform: "win32",
      appVersion: "0.0.0-test",
      backendMode: "external",
      backendBaseUrl: "http://127.0.0.1:8000",
      backendIsLocal: true,
      dictionaryMode: "off",
      dictionaryBaseUrl: "",
      dictionaryIsLocal: false,
      appUrl: "http://127.0.0.1:5173/",
      logPath: "C:/temp/desktop.log",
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
    const firstBody = fetchMock.mock.calls[0]?.[1]?.body;
    expect(firstBody).toBeInstanceOf(FormData);
    expect((firstBody as FormData).get("local_file_path")).toBe(
      "C:/Downloads/podcasts/42.mp3",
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

  it("submits configured remote transcription url with desktop local jobs", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ job_id: "job-remote" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: "completed",
          result: { full_text: "remote text", segments: [] },
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    await runDesktopLocalTranscription(
      "C:/Downloads/podcasts/42.mp3",
      "http://worker/api/transcribe",
    );

    const firstBody = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    expect(firstBody.get("local_file_path")).toBe(
      "C:/Downloads/podcasts/42.mp3",
    );
    expect(firstBody.get("remote_url")).toBe("http://worker/api/transcribe");
  });
});
