import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../utils/desktopBridge", () => ({
  getDesktopRuntimeInfo: vi.fn(async () => null),
  isDesktopRuntime: vi.fn(() => false),
  loadDesktopSettingsSnapshot: vi.fn(async () => ({
    desktopRuntimeMode: "cloud",
  })),
}));

vi.mock("../../api/auth", () => ({
  getAuthBaseUrl: vi.fn(() => ""),
}));

vi.mock("../../api/podcast", () => ({
  failPodcastTranscriptionJob: vi.fn(async () => undefined),
  saveTranscriptionResult: vi.fn(async (payload: unknown) => payload),
}));

vi.mock("./applyPodcastPlaybackAudioRepair", () => ({
  applyPodcastPlaybackAudioRepair: vi.fn(async () => undefined),
}));

import {
  resumePendingPodcastLocalTranscriptionJobs,
  runDesktopLocalTranscription,
  runPodcastLocalTranscriptionFlow,
} from "./runPodcastLocalTranscriptionFlow";
import {
  forgetDesktopLocalTranscriptionJob,
  getDesktopLocalTranscriptionJobRecords,
  rememberDesktopLocalTranscriptionJob,
} from "./podcastTranscriptionJobs";
import {
  getDesktopRuntimeInfo,
  isDesktopRuntime,
  loadDesktopSettingsSnapshot,
} from "../../utils/desktopBridge";
import { getAuthBaseUrl } from "../../api/auth";
import {
  failPodcastTranscriptionJob,
  saveTranscriptionResult,
} from "../../api/podcast";
import { applyPodcastPlaybackAudioRepair } from "./applyPodcastPlaybackAudioRepair";

describe("runPodcastLocalTranscriptionFlow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getDesktopRuntimeInfo).mockResolvedValue(null);
    vi.mocked(isDesktopRuntime).mockReturnValue(false);
    vi.mocked(loadDesktopSettingsSnapshot).mockResolvedValue({
      desktopRuntimeMode: "cloud",
    });
    vi.mocked(getAuthBaseUrl).mockReturnValue("");
    vi.mocked(failPodcastTranscriptionJob).mockResolvedValue(undefined);
    vi.mocked(saveTranscriptionResult).mockResolvedValue(undefined);
    vi.mocked(applyPodcastPlaybackAudioRepair).mockResolvedValue(undefined);
    forgetDesktopLocalTranscriptionJob("job-42");
    localStorage.clear();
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

  it("registers repaired playback audio before saving its transcript", async () => {
    const events: string[] = [];
    vi.mocked(applyPodcastPlaybackAudioRepair).mockImplementationOnce(
      async () => {
        events.push("repair");
      },
    );
    const persist = vi.fn(async () => {
      events.push("save");
    });
    const repair = {
      sourcePath: "D:/podcasts/42_episode.mp3",
      repairedPath: "D:/podcasts/42_episode.noquitlingo-repaired.mp3",
      sourceDurationSeconds: 7007.5,
      repairedDurationSeconds: 6997.3,
      reason: "duration_mismatch" as const,
      sourceSizeBytes: 83_968_732,
      repairedSizeBytes: 111_957_000,
    };

    await runPodcastLocalTranscriptionFlow({
      episodeId: 42,
      jobId: "job-42",
      needsDownload: false,
      ensureDownloaded: vi.fn(),
      resolveLocalFilePath: vi.fn(async () => repair.sourcePath),
      runLocalTranscription: vi.fn(async () => ({
        fullText: "repaired transcript",
        segments: [],
        playbackAudioRepair: repair,
      })),
      saveTranscriptionResult: persist,
      onStage: (stage) => events.push(`stage:${stage}`),
    });

    expect(applyPodcastPlaybackAudioRepair).toHaveBeenCalledWith({
      episodeId: 42,
      repair,
    });
    expect(events).toEqual([
      "stage:transcribing",
      "repair",
      "stage:saving",
      "save",
    ]);
  });

  it("saves desktop local transcription results through the registered job when jobId is provided", async () => {
    const saveTranscriptionResult = vi.fn(async (payload: unknown) => payload);

    await runPodcastLocalTranscriptionFlow({
      episodeId: 42,
      jobId: "job-42",
      needsDownload: false,
      ensureDownloaded: vi.fn(),
      resolveLocalFilePath: vi.fn(async () => "C:/Downloads/podcasts/42.mp3"),
      runLocalTranscription: vi.fn(async () => ({
        fullText: "hello world",
        segments: [{ start_time: 0, end_time: 1.2, text: "hello world" }],
      })),
      saveTranscriptionResult,
    });

    expect(saveTranscriptionResult).toHaveBeenCalledWith({
      episodeId: 42,
      jobId: "job-42",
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

  it("reports a desktop local failure so durable job status does not keep spinning", async () => {
    const localFailure = new Error(
      "Couldn't generate transcript from local audio.",
    );

    await expect(
      runPodcastLocalTranscriptionFlow({
        episodeId: 42,
        jobId: "job-42",
        needsDownload: true,
        ensureDownloaded: vi.fn(async () => undefined),
        resolveLocalFilePath: vi.fn(async () => "D:/podcasts/42.mp3"),
        runLocalTranscription: vi.fn(async () => {
          throw localFailure;
        }),
        saveTranscriptionResult: vi.fn(),
      }),
    ).rejects.toThrow(localFailure.message);

    expect(failPodcastTranscriptionJob).toHaveBeenCalledWith({
      jobId: "job-42",
    });
  });

  it("preserves the local executor error when an older backend rejects failure reporting", async () => {
    const localFailure = new Error(
      "Couldn't generate transcript from local audio.",
    );
    vi.mocked(failPodcastTranscriptionJob).mockRejectedValueOnce(
      new Error("Method Not Allowed"),
    );

    await expect(
      runPodcastLocalTranscriptionFlow({
        episodeId: 42,
        jobId: "job-42",
        needsDownload: false,
        ensureDownloaded: vi.fn(),
        resolveLocalFilePath: vi.fn(async () => "D:/podcasts/42.mp3"),
        runLocalTranscription: vi.fn(async () => {
          throw localFailure;
        }),
        saveTranscriptionResult: vi.fn(),
      }),
    ).rejects.toThrow(localFailure.message);
  });

  it("allows desktop Local-Only transcription to persist to the local backend", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    vi.mocked(loadDesktopSettingsSnapshot).mockResolvedValue({
      desktopRuntimeMode: "local-only",
    });
    vi.mocked(getAuthBaseUrl).mockReturnValue("http://127.0.0.1:8000");
    const ensureDownloaded = vi.fn(async () => undefined);
    const resolveLocalFilePath = vi.fn(async () => "D:/podcasts/42.mp3");
    const runLocalTranscription = vi.fn(async () => ({
      fullText: "local save",
      segments: [],
    }));

    await expect(
      runPodcastLocalTranscriptionFlow({
        episodeId: 42,
        needsDownload: false,
        ensureDownloaded,
        resolveLocalFilePath,
        runLocalTranscription,
      }),
    ).resolves.toEqual({ fullText: "local save", segments: [] });

    expect(ensureDownloaded).not.toHaveBeenCalled();
    expect(resolveLocalFilePath).toHaveBeenCalledWith(42);
    expect(runLocalTranscription).toHaveBeenCalledWith("D:/podcasts/42.mp3");
    expect(saveTranscriptionResult).toHaveBeenCalledWith({
      episodeId: 42,
      fullText: "local save",
      segments: [],
    });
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
            playback_audio_repair: {
              source_path: "C:/Downloads/podcasts/42.mp3",
              repaired_path:
                "C:/Downloads/podcasts/42.noquitlingo-repaired.mp3",
              source_duration_seconds: 7007.5,
              repaired_duration_seconds: 6997.3,
              reason: "duration_mismatch",
              source_size_bytes: 83968732,
              repaired_size_bytes: 111957000,
            },
          },
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      runDesktopLocalTranscription("C:/Downloads/podcasts/42.mp3", undefined, {
        episodeId: 42,
        podcastJobId: "job-42",
      }),
    ).resolves.toEqual({
      fullText: "hello world",
      segments: [],
      playbackAudioRepair: {
        sourcePath: "C:/Downloads/podcasts/42.mp3",
        repairedPath: "C:/Downloads/podcasts/42.noquitlingo-repaired.mp3",
        sourceDurationSeconds: 7007.5,
        repairedDurationSeconds: 6997.3,
        reason: "duration_mismatch",
        sourceSizeBytes: 83968732,
        repairedSizeBytes: 111957000,
      },
    });
    expect(getDesktopLocalTranscriptionJobRecords()).toEqual([
      expect.objectContaining({
        episodeId: 42,
        podcastJobId: "job-42",
        localAsrJobId: "job-42",
        runtimeOrigin: "http://127.0.0.1:5173",
      }),
    ]);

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
    expect((firstBody as FormData).get("repair_playback_audio")).toBe("true");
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

  it("surfaces setup guidance when the local transcription runtime is unavailable", async () => {
    vi.mocked(isDesktopRuntime).mockReturnValue(true);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ job_id: "asr-job-42" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: "failed",
          error_code: "transcription_runtime_unavailable",
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      runPodcastLocalTranscriptionFlow({
        episodeId: 42,
        jobId: "podcast-job-42",
        needsDownload: false,
        ensureDownloaded: vi.fn(),
        resolveLocalFilePath: vi.fn(async () => "D:/podcasts/42.mp3"),
      }),
    ).rejects.toThrow(
      "Local transcription isn't installed on this device. Install the local ASR dependencies or configure a transcription worker, restart NoQuitLingo, and retry.",
    );

    expect(failPodcastTranscriptionJob).toHaveBeenCalledWith({
      jobId: "podcast-job-42",
      errorCode: "transcription_runtime_unavailable",
      errorMessage: expect.stringContaining("local ASR dependencies"),
    });
    expect(saveTranscriptionResult).not.toHaveBeenCalled();
  });

  it.each([
    {
      errorCode: "ffmpeg_required_for_audio_recovery",
      expectedMessage: "contains decode errors",
    },
    {
      errorCode: "ffmpeg_required_for_playback_repair",
      expectedMessage: "inconsistent playback timeline",
    },
  ])(
    "surfaces FFmpeg guidance for $errorCode and persists the structured failure",
    async ({ errorCode, expectedMessage }) => {
      vi.mocked(isDesktopRuntime).mockReturnValue(true);
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ job_id: "asr-job-42" }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            status: "failed",
            error_code: errorCode,
            error: "raw backend recovery message",
          }),
        });
      vi.stubGlobal("fetch", fetchMock);

      await expect(
        runPodcastLocalTranscriptionFlow({
          episodeId: 42,
          jobId: "podcast-job-42",
          needsDownload: false,
          ensureDownloaded: vi.fn(),
          resolveLocalFilePath: vi.fn(async () => "D:/podcasts/42.mp3"),
        }),
      ).rejects.toThrow(expectedMessage);

      expect(failPodcastTranscriptionJob).toHaveBeenCalledWith({
        jobId: "podcast-job-42",
        errorCode,
        errorMessage: expect.stringContaining(
          "winget install --id Gyan.FFmpeg -e",
        ),
      });
      expect(saveTranscriptionResult).not.toHaveBeenCalled();
    },
  );

  it("resumes queued desktop local jobs by submitting ASR after the download is available", async () => {
    rememberDesktopLocalTranscriptionJob("job-42", { episodeId: 42 });
    const runLocalTranscription = vi.fn(async () => ({
      fullText: "resumed transcript",
      segments: [{ text: "resumed transcript" }],
    }));
    const persistTranscriptionResult = vi.fn(
      async (payload: unknown) => payload,
    );

    await resumePendingPodcastLocalTranscriptionJobs({
      resolveLocalFilePath: vi.fn(async () => "D:/podcasts/42.mp3"),
      runLocalTranscription,
      saveTranscriptionResult: persistTranscriptionResult,
    });

    expect(runLocalTranscription).toHaveBeenCalledWith("D:/podcasts/42.mp3");
    expect(persistTranscriptionResult).toHaveBeenCalledWith({
      episodeId: 42,
      jobId: "job-42",
      fullText: "resumed transcript",
      segments: [{ text: "resumed transcript" }],
    });
    expect(getDesktopLocalTranscriptionJobRecords()).toEqual([]);
  });

  it("does not resume a queued job while the current renderer flow is still downloading it", async () => {
    rememberDesktopLocalTranscriptionJob("job-42", { episodeId: 42 });
    let releaseDownload: (() => void) | undefined;
    const directFlow = runPodcastLocalTranscriptionFlow({
      episodeId: 42,
      jobId: "job-42",
      needsDownload: true,
      ensureDownloaded: () =>
        new Promise<void>((resolve) => {
          releaseDownload = resolve;
        }),
      resolveLocalFilePath: vi.fn(async () => "D:/podcasts/42.mp3"),
      runLocalTranscription: vi.fn(async () => ({
        fullText: "direct transcript",
        segments: [],
      })),
      saveTranscriptionResult: vi.fn(async () => undefined),
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    const resumeTranscription = vi.fn(async () => ({
      fullText: "duplicate transcript",
      segments: [],
    }));

    await resumePendingPodcastLocalTranscriptionJobs({
      resolveLocalFilePath: vi.fn(async () => "D:/podcasts/42.mp3"),
      runLocalTranscription: resumeTranscription,
      saveTranscriptionResult: vi.fn(async () => undefined),
    });

    expect(resumeTranscription).not.toHaveBeenCalled();

    releaseDownload?.();
    await directFlow;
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

  it("never contacts a stored ASR origin without a local runtime", async () => {
    vi.stubGlobal("window", { noQuitLingoDesktop: { connectedOnly: true } });
    const key = "noquitlingo.podcast.desktopLocalTranscriptionJobs.v1";
    const record = JSON.stringify({
      job: {
        podcastJobId: "job",
        episodeId: 42,
        localAsrJobId: "asr",
        runtimeOrigin: "http://127.0.0.1:8000",
        updatedAt: new Date().toISOString(),
      },
    });
    localStorage.setItem(key, record);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await resumePendingPodcastLocalTranscriptionJobs();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.getItem(key)).toBe(record);
  });

  it("resumes a persisted desktop local ASR job and saves the transcript", async () => {
    localStorage.setItem(
      "noquitlingo.podcast.desktopLocalTranscriptionJobs.v1",
      JSON.stringify({
        "podcast-job-42": {
          podcastJobId: "podcast-job-42",
          episodeId: 42,
          localAsrJobId: "asr-job-42",
          runtimeOrigin: "http://127.0.0.1:5173",
          updatedAt: "2026-07-06T00:00:00.000Z",
        },
      }),
    );
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        status: "completed",
        result: {
          full_text: "resumed transcript",
          segments: [{ text: "resumed transcript" }],
          playback_audio_repair: {
            source_path: "D:/podcasts/42.mp3",
            repaired_path: "D:/podcasts/42.noquitlingo-repaired.mp3",
            source_duration_seconds: 120,
            repaired_duration_seconds: 119,
            reason: "duration_mismatch",
            source_size_bytes: 1000,
            repaired_size_bytes: 1500,
          },
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const saveResult = vi.fn(async () => undefined);

    await resumePendingPodcastLocalTranscriptionJobs({
      saveTranscriptionResult: saveResult,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:5173/api/transcribe/jobs/asr-job-42",
      expect.any(Object),
    );
    expect(applyPodcastPlaybackAudioRepair).toHaveBeenCalledWith({
      episodeId: 42,
      repair: {
        sourcePath: "D:/podcasts/42.mp3",
        repairedPath: "D:/podcasts/42.noquitlingo-repaired.mp3",
        sourceDurationSeconds: 120,
        repairedDurationSeconds: 119,
        reason: "duration_mismatch",
        sourceSizeBytes: 1000,
        repairedSizeBytes: 1500,
      },
    });
    expect(saveResult).toHaveBeenCalledWith({
      episodeId: 42,
      jobId: "podcast-job-42",
      fullText: "resumed transcript",
      segments: [{ text: "resumed transcript" }],
    });
    expect(getDesktopLocalTranscriptionJobRecords()).toEqual([]);
  });

  it("forgets failed persisted desktop local ASR jobs so they cannot keep overriding retries", async () => {
    localStorage.setItem(
      "noquitlingo.podcast.desktopLocalTranscriptionJobs.v1",
      JSON.stringify({
        "podcast-job-42": {
          podcastJobId: "podcast-job-42",
          episodeId: 42,
          localAsrJobId: "asr-job-42",
          runtimeOrigin: "http://127.0.0.1:5173",
          updatedAt: "2026-07-06T00:00:00.000Z",
        },
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          status: "failed",
          error: "previous local ASR job failed",
        }),
      }),
    );
    const onFailed = vi.fn();

    await resumePendingPodcastLocalTranscriptionJobs({ onFailed });

    expect(onFailed).toHaveBeenCalledWith(42, expect.any(Error));
    expect(failPodcastTranscriptionJob).toHaveBeenCalledWith({
      jobId: "podcast-job-42",
    });
    expect(getDesktopLocalTranscriptionJobRecords()).toEqual([]);
  });
});
