import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react-native/pure";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  getCurrentTranscriptionJob: vi.fn(),
  getTranscriptionJob: vi.fn(),
  getEpisodesBatch: vi.fn(),
  capabilities: vi.fn(),
  startTranscriptionJob: vi.fn(),
  startMobileTranscriptionJob: vi.fn(),
  downloadEpisode: vi.fn(),
  showNativeAlert: vi.fn(),
  showNativeNotice: vi.fn(),
  dismissNativeNotice: vi.fn(),
  transcriptionStarted: vi.fn(),
  transcriptionStage: vi.fn(),
  transcriptionCompleted: vi.fn(),
  transcriptionFailed: vi.fn(),
  fileExists: true,
  runtime: 0,
  storeState: {
    downloads: {} as Record<
      string,
      {
        episode: { id: number; transcript_status: string };
        localPath: string;
        scopeId: string;
      }
    >,
    activeDownloads: {} as Record<string, unknown>,
    updateDownloadEpisode:
      vi.fn<
        (
          id: number,
          update: { transcript_status: string },
          scope: string,
        ) => void
      >(),
  },
}));

vi.mock("@noquitlingo/shared/client-policy", async (original) => ({
  ...(await original<typeof import("@noquitlingo/shared/client-policy")>()),
  useClientCapabilities: mocks.capabilities,
  ensureClientCapabilities: async () => mocks.capabilities(),
}));
function offered(mobile_input: string, state = "available") {
  return {
    features: {
      podcast_transcription: {
        state,
        mobile_input,
        desktop_executor: "server",
      },
    },
  };
}

vi.mock("expo-router", () => ({
  useRouter: () => ({ push: mocks.push }),
  useFocusEffect: (effect: React.EffectCallback) =>
    React.useEffect(effect, [effect]),
}));

vi.mock("expo-file-system", () => ({
  File: class ExpoFileMock {
    readonly exists = mocks.fileExists;

    constructor(readonly uri: string) {}
  },
}));

vi.mock("@noquitlingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@noquitlingo/api")>()),
  authService: {
    captureRuntimeGuard: () => {
      const runtime = mocks.runtime;
      return () => runtime === mocks.runtime;
    },
  },
  podcastApi: {
    getCurrentTranscriptionJob: mocks.getCurrentTranscriptionJob,
    getTranscriptionJob: mocks.getTranscriptionJob,
    getEpisodesBatch: mocks.getEpisodesBatch,
    startTranscriptionJob: mocks.startTranscriptionJob,
    startMobileTranscriptionJob: mocks.startMobileTranscriptionJob,
  },
}));

vi.mock("@noquitlingo/store", () => {
  const useDownloadStore = (selector: (state: unknown) => unknown) =>
    selector(mocks.storeState);
  useDownloadStore.getState = () => mocks.storeState;
  return { useDownloadStore };
});

vi.mock("@noquitlingo/shared/current-activity", () => ({
  podcastTaskActivity: {
    transcriptionStarted: mocks.transcriptionStarted,
    transcriptionStage: mocks.transcriptionStage,
    transcriptionCompleted: mocks.transcriptionCompleted,
    transcriptionFailed: mocks.transcriptionFailed,
  },
}));

vi.mock("../../services/DownloadService", () => ({
  downloadService: { downloadEpisode: mocks.downloadEpisode },
}));

vi.mock("../../components/ui/nativeDialog", () => ({
  showNativeAlert: mocks.showNativeAlert,
}));

vi.mock("../../components/ui/nativeNotice", () => ({
  showNativeNotice: mocks.showNativeNotice,
  dismissNativeNotice: mocks.dismissNativeNotice,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

import { nativeMultipartFetch } from "../../lib/nativeMultipartFetch";
import { usePodcastIntensiveListeningAction } from "./usePodcastIntensiveListeningAction";

const episode = {
  id: 42,
  guid: "episode-42",
  title: "Episode 42",
  audio_url: "https://example.com/42.mp3",
  transcript_status: "none",
  position_seconds: 0,
  is_finished: false,
};

const renderAction = () =>
  renderHook(() =>
    usePodcastIntensiveListeningAction({
      feedId: 7,
      podcastScopeKey: "scope-1",
    }),
  );

const openEpisode = async (hook: ReturnType<typeof renderAction>) => {
  await act(async () => {
    await hook.result.current.openIntensiveListening(episode);
  });
};

describe("usePodcastIntensiveListeningAction", () => {
  it("does not navigate or start a job after the action's account becomes inactive", async () => {
    let active = true;
    let finish!: (value: null) => void;
    mocks.getCurrentTranscriptionJob.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const hook = renderHook(() =>
      usePodcastIntensiveListeningAction({
        feedId: 7,
        podcastScopeKey: "scope-1",
        isStillActive: () => active,
      }),
    );
    let pending!: Promise<void>;
    await act(async () => {
      pending = hook.result.current.openIntensiveListening(episode);
    });
    active = false;
    await act(async () => {
      finish(null);
      await pending;
    });
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.startMobileTranscriptionJob).not.toHaveBeenCalled();
    expect(mocks.downloadEpisode).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fileExists = true;
    mocks.storeState.downloads = {
      episode: {
        episode,
        localPath: "file:///downloads/42.mp3",
        scopeId: "scope-1",
      },
    };
    mocks.storeState.activeDownloads = {};
    mocks.storeState.updateDownloadEpisode.mockImplementation(
      (id, update, scope) => {
        for (const record of Object.values(mocks.storeState.downloads)) {
          if (record.episode.id === id && record.scopeId === scope) {
            record.episode = { ...record.episode, ...update };
          }
        }
      },
    );
    mocks.getCurrentTranscriptionJob.mockResolvedValue(null);
    mocks.getTranscriptionJob.mockReset();
    mocks.showNativeNotice.mockReturnValue(10);
    mocks.getEpisodesBatch.mockResolvedValue([{ episode }]);
    mocks.capabilities.mockReturnValue(offered("mobile_upload"));
    mocks.startMobileTranscriptionJob.mockResolvedValue({
      status: "pending",
      message: "Uploaded audio queued for transcription.",
      job_id: "job-42",
    });
    mocks.showNativeAlert.mockResolvedValue(undefined);
  });

  afterEach(() => {
    mocks.runtime += 1;
  });

  it("streams the downloaded audio through the native multipart transport", async () => {
    const hook = renderAction();

    await openEpisode(hook);

    expect(mocks.startMobileTranscriptionJob).toHaveBeenCalledWith(
      42,
      { fileUri: "file:///downloads/42.mp3", force: false },
      nativeMultipartFetch,
    );
  });

  it("shows a single-line notice when starting the audio download", async () => {
    const downloads = mocks.storeState.downloads;
    mocks.storeState.downloads = {};
    mocks.downloadEpisode.mockImplementationOnce(async () => {
      mocks.storeState.downloads = downloads;
    });
    mocks.startMobileTranscriptionJob.mockResolvedValueOnce({
      status: "completed",
    });

    await openEpisode(renderAction());

    expect(mocks.showNativeNotice).toHaveBeenCalledWith({
      message: { id: "podcast:transcription.downloadingTitle" },
      singleLine: true,
      tone: "info",
    });
    expect(mocks.push).toHaveBeenCalledWith("/player/podcast/42");
  });

  it("does not upload or switch to a publisher job if the upload offer changes during the download", async () => {
    const downloads = mocks.storeState.downloads;
    mocks.storeState.downloads = {};
    mocks.downloadEpisode.mockImplementationOnce(async () => {
      mocks.storeState.downloads = downloads;
      mocks.capabilities.mockReturnValue(offered("publisher_url"));
    });

    await openEpisode(renderAction());

    expect(mocks.downloadEpisode).toHaveBeenCalledOnce();
    expect(mocks.startMobileTranscriptionJob).not.toHaveBeenCalled();
    expect(mocks.startTranscriptionJob).not.toHaveBeenCalled();
  });

  it("shows a single-line notice when the audio is already downloading", async () => {
    mocks.storeState.downloads = {};
    mocks.storeState.activeDownloads = {
      episode: { episodeId: episode.id, scopeId: "scope-1" },
    };

    await openEpisode(renderAction());

    expect(mocks.showNativeNotice).toHaveBeenCalledWith({
      message: { id: "podcast:transcription.downloadInProgressTitle" },
      singleLine: true,
      tone: "info",
    });
    expect(mocks.downloadEpisode).not.toHaveBeenCalled();
  });

  it.each([
    ["pending", "podcast:transcription.queuedTitle"],
    ["processing", "podcast:transcription.processingNotice"],
  ])(
    "uses the actual %s status for a job that already exists",
    async (status, id) => {
      mocks.getCurrentTranscriptionJob.mockResolvedValue({
        id: "existing",
        status,
      });
      const hook = renderAction();
      await openEpisode(hook);
      expect(mocks.showNativeNotice).toHaveBeenCalledExactlyOnceWith({
        message: { id },
        tone: "info",
      });
      expect(mocks.startMobileTranscriptionJob).not.toHaveBeenCalled();
      hook.unmount();
    },
  );

  it("publishes a late admission and live job progress across surfaces without repeating start or navigating", async () => {
    vi.useFakeTimers();
    try {
      mocks.storeState.downloads.other = {
        episode,
        localPath: "file:///other/42.mp3",
        scopeId: "scope-2",
      };
      let accepted!: (job: { job_id: string; status: string }) => void;
      mocks.startMobileTranscriptionJob.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            accepted = resolve;
          }),
      );

      const player = renderAction();
      const downloads = renderAction();
      let pending!: Promise<void>;
      await act(async () => {
        pending = player.result.current.openIntensiveListening(episode);
      });
      player.unmount();
      expect(downloads.result.current.transcriptStatuses[42]).toBe("pending");

      await openEpisode(downloads);
      expect(mocks.startMobileTranscriptionJob).toHaveBeenCalledTimes(1);
      await act(async () => {
        accepted({ job_id: "job-42", status: "queued" });
        await pending;
      });
      // The first canonical read still sees no active task or updated summary.
      expect(mocks.storeState.downloads.episode.episode.transcript_status).toBe(
        "pending",
      );
      expect(mocks.storeState.downloads.other.episode.transcript_status).toBe(
        "none",
      );

      mocks.getCurrentTranscriptionJob.mockResolvedValueOnce({
        id: "job-42",
        status: "running",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(mocks.storeState.downloads.episode.episode.transcript_status).toBe(
        "processing",
      );

      mocks.getTranscriptionJob.mockResolvedValueOnce({
        id: "job-42",
        status: "completed",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(mocks.storeState.downloads.episode.episode.transcript_status).toBe(
        "completed",
      );
      expect(mocks.push).not.toHaveBeenCalled();
      await openEpisode(downloads);
      expect(mocks.push).toHaveBeenCalledTimes(1);
      expect(mocks.startMobileTranscriptionJob).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a late admission after the captured account runtime changes", async () => {
    let accepted!: (job: { job_id: string; status: string }) => void;
    mocks.startMobileTranscriptionJob.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accepted = resolve;
        }),
    );
    const player = renderAction();
    let pending!: Promise<void>;
    await act(async () => {
      pending = player.result.current.openIntensiveListening(episode);
    });
    player.unmount();
    mocks.runtime += 1;

    await act(async () => {
      accepted({ job_id: "job-42", status: "queued" });
      await pending;
    });
    expect(mocks.storeState.updateDownloadEpisode).not.toHaveBeenCalled();
    expect(mocks.transcriptionStarted).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("announces only transcription started when the first status check finds the job running", async () => {
    mocks.getCurrentTranscriptionJob
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "job-42", status: "running" });

    await openEpisode(renderAction());

    expect(mocks.showNativeNotice).toHaveBeenCalledExactlyOnceWith({
      message: { id: "podcast:transcription.startedNotice" },
      tone: "success",
    });
    expect(mocks.storeState.downloads.episode.episode.transcript_status).toBe(
      "processing",
    );
  });

  it("announces start once the queued job begins and still opens the ready transcript", async () => {
    vi.useFakeTimers();
    const hook = renderAction();
    try {
      mocks.getTranscriptionJob
        .mockResolvedValueOnce({ id: "job-42", status: "pending" })
        .mockResolvedValueOnce({ id: "job-42", status: "processing" })
        .mockResolvedValueOnce({ id: "job-42", status: "completed" });
      await openEpisode(hook);
      expect(mocks.showNativeNotice).toHaveBeenCalledExactlyOnceWith({
        message: { id: "podcast:transcription.queuedTitle" },
        tone: "success",
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(mocks.dismissNativeNotice).toHaveBeenCalledWith(10);
      expect(mocks.showNativeNotice).toHaveBeenLastCalledWith({
        message: { id: "podcast:transcription.startedNotice" },
        tone: "success",
      });
      expect(mocks.push).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(mocks.showNativeNotice).toHaveBeenCalledTimes(2);
      expect(mocks.push).toHaveBeenCalledOnce();
    } finally {
      hook.unmount();
      vi.useRealTimers();
    }
  });

  it.each([
    [
      "podcast.transcription.not.started",
      "errors:transcription.notStartedTitle",
    ],
    ["podcast.transcription.retry.later", "errors:service.message"],
  ])(
    "starts the publisher job without waiting for the download and shows a safe notice for %s",
    async (code, notice) => {
      mocks.storeState.downloads = {};
      mocks.downloadEpisode.mockReturnValueOnce(new Promise(() => {}));
      mocks.capabilities.mockReturnValue(offered("publisher_url"));
      mocks.startTranscriptionJob.mockResolvedValueOnce({
        status: "pending",
        job_id: "publisher-42",
      });
      mocks.getTranscriptionJob.mockResolvedValueOnce({
        id: "publisher-42",
        status: "failed",
        error_code: code,
        error_message: "Internal publisher reason must not appear",
      });
      await openEpisode(renderAction());

      expect(mocks.startTranscriptionJob).toHaveBeenCalledWith(42, {
        force: false,
        executor: "publisher_url",
      });
      expect(mocks.downloadEpisode).toHaveBeenCalledExactlyOnceWith(
        episode,
        false,
        "scope-1",
      );
      expect(mocks.startMobileTranscriptionJob).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(mocks.showNativeNotice).toHaveBeenCalledExactlyOnceWith({
          message: { id: notice },
          tone: "warning",
          dedupeKey: "podcast-transcription-failed:42:publisher-42",
        }),
      );
    },
  );

  it("starts a publisher job without sending the existing Mobile download", async () => {
    mocks.capabilities.mockReturnValue(offered("publisher_url"));
    mocks.startTranscriptionJob.mockResolvedValueOnce({ status: "completed" });

    await openEpisode(renderAction());

    expect(mocks.startTranscriptionJob).toHaveBeenCalledExactlyOnceWith(42, {
      force: false,
      executor: "publisher_url",
    });
    expect(mocks.startMobileTranscriptionJob).not.toHaveBeenCalled();
    expect(mocks.downloadEpisode).not.toHaveBeenCalled();
    expect(mocks.push).toHaveBeenCalledOnce();
  });

  it.each([null, offered("unavailable"), offered("mobile_upload", "locked")])(
    "does not start a job when Mobile input is unavailable",
    async (snapshot) => {
      mocks.capabilities.mockReturnValue(snapshot);
      const hook = renderAction();
      expect(hook.result.current.canTranscribe).toBe(false);
      await openEpisode(hook);

      expect(mocks.startTranscriptionJob).not.toHaveBeenCalled();
      expect(mocks.startMobileTranscriptionJob).not.toHaveBeenCalled();
      expect(mocks.downloadEpisode).not.toHaveBeenCalled();
      expect(mocks.showNativeNotice).toHaveBeenCalledExactlyOnceWith({
        message: { id: "errors:transcription.unavailableTitle" },
        tone: "warning",
      });
    },
  );

  it("reports an unsupported backend without opening the development LogBox", async () => {
    mocks.startMobileTranscriptionJob.mockRejectedValue({
      status: 503,
      message:
        "Transcription provider is disabled. Configure a local or remote transcription provider.",
    });
    const hook = renderAction();
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    await openEpisode(hook);

    expect(mocks.showNativeNotice).toHaveBeenCalledTimes(1);
    expect(mocks.showNativeNotice).toHaveBeenCalledWith({
      message: { id: "errors:transcription.unavailableTitle" },
      tone: "warning",
      dedupeKey: "podcast-transcription-failed:42:start",
    });
    expect(mocks.showNativeAlert).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("does not fabricate a failed task when admission rejects the start", async () => {
    mocks.startMobileTranscriptionJob.mockRejectedValueOnce({
      code: "usage.quota_exhausted",
      status: 429,
    });
    const upsert = vi.fn();
    const hook = renderHook(() =>
      usePodcastIntensiveListeningAction({
        feedId: 7,
        podcastScopeKey: "scope-1",
        upsertEpisodeTranscriptStatus: upsert,
      }),
    );
    await act(async () => {
      await hook.result.current.openIntensiveListening(episode);
    });
    expect(upsert).not.toHaveBeenCalledWith(42, "pending");
    expect(upsert).not.toHaveBeenCalledWith(42, "failed");
    expect(mocks.transcriptionStarted).not.toHaveBeenCalled();
    expect(mocks.transcriptionFailed).not.toHaveBeenCalled();
    expect(mocks.showNativeNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        message: { id: "errors:usage.quotaExhausted" },
        tone: "warning",
      }),
    );
    expect(mocks.showNativeAlert).not.toHaveBeenCalled();
  });

  it("surfaces a missing transcription runtime reported by a queued job", async () => {
    mocks.getTranscriptionJob.mockResolvedValueOnce({
      id: "job-42",
      episode_id: 42,
      status: "failed",
      error_code: "transcription_failed",
      error_message: "faster-whisper package not installed",
    });
    const hook = renderAction();

    await openEpisode(hook);

    await waitFor(() => {
      expect(mocks.showNativeNotice).toHaveBeenCalledWith({
        message: { id: "errors:transcription.unavailableTitle" },
        tone: "warning",
        dedupeKey: "podcast-transcription-failed:42:job-42",
      });
    });
    expect(mocks.transcriptionFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: "transcription_failed",
      }),
    );
  });
});
