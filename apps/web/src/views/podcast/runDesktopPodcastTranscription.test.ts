import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@noquitlingo/api";
import { getPodcastBackgroundTasks } from "@noquitlingo/shared/current-activity";
import * as policy from "@noquitlingo/shared/client-policy";
import * as audio from "../../utils/desktopAudioLibrary";
import { setPodcastDevicePreferences } from "../../utils/devicePodcast";
import type { getDesktopPodcastTranscription } from "../../utils/desktopBridge";
import { getDesktopLocalTranscriptionJobRecords } from "./podcastTranscriptionJobs";
import { runDesktopPodcastTranscription } from "./runDesktopPodcastTranscription";
import {
  assertPodcastLocalTranscriptionCanPersist,
  runPodcastLocalTranscriptionFlow,
} from "./runPodcastLocalTranscriptionFlow";

vi.mock("./runPodcastLocalTranscriptionFlow", () => ({
  assertPodcastLocalTranscriptionCanPersist: vi.fn(async () => {}),
  runPodcastLocalTranscriptionFlow: vi.fn(async () => {}),
}));
const cache = vi.hoisted(() => {
  const admission = { scope: "podcast-owner" };
  return {
    getAdmission: () => admission,
    refreshScope: vi.fn(async () => true),
  };
});
vi.mock("../../lib/webClientCache", () => ({ getWebClientCache: () => cache }));

function input(localOnly = false) {
  return {
    episodeId: 42,
    force: false,
    localOnly,
    isSurfaceCurrent: () => true,
    onAccepted: vi.fn(),
    onStage: vi.fn(),
    needsDownload: true,
    ensureDownloaded: vi.fn(async () => {}),
  };
}

const ensure = vi.hoisted(() => vi.fn());
vi.mock("@noquitlingo/shared/client-policy", async (original) => ({
  ...(await original<typeof import("@noquitlingo/shared/client-policy")>()),
  ensureClientCapabilities: ensure,
}));
function capabilities(
  desktop_executor: string,
  mobile_input = "mobile_upload",
  state = "available",
) {
  return {
    features: {
      podcast_transcription: {
        state,
        mobile_input,
        desktop_executor,
      },
    },
  };
}

function job(status: string) {
  return Response.json({ id: "job", episode_id: 42, status });
}

beforeEach(() => {
  authService.setSessionScope("podcast-owner");
  ensure.mockResolvedValue(capabilities("server"));
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  authService.setSessionScope(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("private on-device podcast transcription", () => {
  type Bridge = NonNullable<ReturnType<typeof getDesktopPodcastTranscription>>;
  function prepare(connectedOnly = true) {
    const job = Promise.withResolvers<void>();
    const unsubscribe = vi.fn();
    const device = {
      models: vi.fn(async () => [{ id: "full", installed: true }]),
      subscribe: vi.fn(
        (_listener: Parameters<Bridge["subscribe"]>[0]) => unsubscribe,
      ),
      start: vi.fn((_input: Parameters<Bridge["start"]>[0]) => job.promise),
      cancel: vi.fn(async () => {}),
    };
    vi.stubGlobal("window", {
      localStorage,
      noQuitLingoDesktop: { connectedOnly, podcastTranscription: device },
    });
    setPodcastDevicePreferences({
      provider: "device",
      model: "full",
      hardware: "cpu",
    });
    const owner = vi
      .spyOn(authService, "getVerifiedLocalSubject")
      .mockResolvedValue("verified");
    const request = vi.spyOn(authService, "authFetch");
    const resolveAudio = vi
      .spyOn(audio, "resolveDesktopExportedAudioForPlayback")
      .mockResolvedValue({
        path: "C:/private/audio.mp3",
        size: 100,
        mtimeMs: 10,
        updatedAt: "2026-01-01",
      });
    return { device, request, job, owner, resolveAudio, unsubscribe };
  }

  it("reuses verified audio in desktop dev and never creates or publishes a server job", async () => {
    const { device, request, job, unsubscribe } = prepare(false);
    const callbacks = input();
    const result = runDesktopPodcastTranscription(callbacks);
    await vi.advanceTimersByTimeAsync(0);
    expect(device.start).toHaveBeenCalledExactlyOnceWith({
      episodeId: 42,
      scope: "podcast-owner",
      model: "full",
      hardware: "cpu",
      requestId: expect.any(String),
    });
    expect(callbacks.ensureDownloaded).not.toHaveBeenCalled();
    expect(callbacks.onAccepted).toHaveBeenCalledExactlyOnceWith("device");
    const { requestId } = device.start.mock.calls[0][0];
    const report = device.subscribe.mock.calls[0][0];
    report({ type: "job", requestId: "retired", stage: "saving" });
    expect(callbacks.onStage).not.toHaveBeenCalled();
    report({ type: "job", requestId, stage: "transcribing", device: "CPU" });
    report({ type: "job", requestId, stage: "saving" });
    expect(getPodcastBackgroundTasks()).toMatchObject([
      { stage: "saving", progress: undefined, resource: { id: "42" } },
    ]);
    expect(callbacks.onStage.mock.calls).toEqual([
      ["transcribing", "CPU"],
      ["saving"],
    ]);
    job.resolve();
    await expect(result).resolves.toBe(true);
    report({ type: "job", requestId, stage: "transcribing" });
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(getPodcastBackgroundTasks()).toHaveLength(0);
    expect(ensure).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(cache.refreshScope).not.toHaveBeenCalled();
    expect(runPodcastLocalTranscriptionFlow).not.toHaveBeenCalled();
  });

  it("keeps a saved device choice private when the shell restarts without its worker", async () => {
    const { request } = prepare(false);
    vi.stubGlobal("window", {
      localStorage,
      noQuitLingoDesktop: { connectedOnly: false },
    });
    await expect(runDesktopPodcastTranscription(input())).rejects.toThrow();
    expect(ensure).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("does not use installed Full or Cloud when the selected local engine is missing", async () => {
    const { device, request, resolveAudio } = prepare();
    setPodcastDevicePreferences({ model: "qwen3-asr-1.7b" });
    await expect(runDesktopPodcastTranscription(input())).rejects.toThrow();
    expect(device.start).not.toHaveBeenCalled();
    expect(resolveAudio).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(ensure).not.toHaveBeenCalled();
  });

  it("revalidates a requested download, never starts with a partial file, and allows a retry", async () => {
    const { device, resolveAudio, job } = prepare();
    resolveAudio
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    const callbacks = input();
    await expect(runDesktopPodcastTranscription(callbacks)).rejects.toThrow();
    expect(device.start).not.toHaveBeenCalled();
    expect(getPodcastBackgroundTasks()).toHaveLength(0);
    job.resolve();
    await expect(runDesktopPodcastTranscription(callbacks)).resolves.toBe(true);
    expect(callbacks.ensureDownloaded).toHaveBeenCalledTimes(2);
    expect(device.start).toHaveBeenCalledOnce();
  });

  it("blocks an explicit restriction, absent verified owner and Local-Only without provider fallback", async () => {
    const { device, request, owner } = prepare();
    vi.spyOn(policy, "getClientCapabilitiesSnapshot").mockReturnValueOnce({
      schema_version: 1,
      backend_version: null,
      features: {
        podcast_transcription: {
          state: "locked",
          mobile_input: "unavailable",
          desktop_executor: "unavailable",
        },
      },
    });
    await expect(runDesktopPodcastTranscription(input())).rejects.toThrow();
    owner.mockResolvedValueOnce(null);
    await expect(runDesktopPodcastTranscription(input())).rejects.toThrow();
    await expect(runDesktopPodcastTranscription(input(true))).rejects.toThrow();
    expect(device.models).not.toHaveBeenCalled();
    expect(ensure).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps the dev Local-Only executor even with a connected-account device preference", async () => {
    const { device, request } = prepare(false);
    request.mockResolvedValueOnce(
      Response.json({ status: "queued", job_id: "local-only-job" }),
    );
    await expect(
      runDesktopPodcastTranscription({
        ...input(true),
        expectedProvider: "cloud",
      }),
    ).resolves.toBe(true);
    expect(device.start).not.toHaveBeenCalled();
    expect(ensure).not.toHaveBeenCalled();
    expect(runPodcastLocalTranscriptionFlow).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: "local-only-job" }),
    );
  });

  it("retires native progress and ignores late completion after A to B to A", async () => {
    const { device, job } = prepare();
    const callbacks = input();
    const result = runDesktopPodcastTranscription(callbacks);
    await vi.advanceTimersByTimeAsync(0);
    const { requestId } = device.start.mock.calls[0][0];
    authService.setSessionScope("other-owner");
    authService.setSessionScope("podcast-owner");
    expect(device.cancel).toHaveBeenCalledExactlyOnceWith(requestId);
    expect(getPodcastBackgroundTasks()).toHaveLength(0);
    device.subscribe.mock.calls[0][0]({
      type: "job",
      requestId,
      stage: "saving",
    });
    job.resolve();
    await expect(result).resolves.toBe(false);
    expect(callbacks.onStage).not.toHaveBeenCalled();
    expect(getPodcastBackgroundTasks()).toHaveLength(0);
  });
});

describe("Desktop podcast transcription", () => {
  it.each([
    capabilities("desktop_local"),
    capabilities("desktop_local", "unavailable"),
    capabilities("desktop_local", "publisher_url", "locked"),
  ])(
    "rejects connected-only jobs without an available publisher route: %j",
    async (snapshot) => {
      vi.stubGlobal("window", { noQuitLingoDesktop: { connectedOnly: true } });
      ensure.mockResolvedValue(snapshot);
      const request = vi.spyOn(authService, "authFetch");
      await expect(
        runDesktopPodcastTranscription(input()),
      ).rejects.toMatchObject({ status: 503 });
      expect(request).not.toHaveBeenCalled();
      expect(assertPodcastLocalTranscriptionCanPersist).not.toHaveBeenCalled();
    },
  );

  it("preserves an explicit Desktop server route when Mobile uses uploads", async () => {
    vi.stubGlobal("window", { noQuitLingoDesktop: { connectedOnly: true } });
    ensure.mockResolvedValue(capabilities("server", "mobile_upload"));
    const request = vi
      .spyOn(authService, "authFetch")
      .mockResolvedValueOnce(Response.json({ status: "completed" }));
    await expect(
      runDesktopPodcastTranscription({ ...input(), force: true }),
    ).resolves.toBe(true);
    expect(JSON.parse(String(request.mock.lastCall?.[1]?.body))).toEqual({
      force: true,
      executor: "publisher_url",
    });
  });

  it("uses Mobile's publisher route on connected-only Windows and tracks one job to completion", async () => {
    vi.stubGlobal("window", { noQuitLingoDesktop: { connectedOnly: true } });
    ensure.mockResolvedValue(capabilities("desktop_local", "publisher_url"));
    const request = vi
      .spyOn(authService, "authFetch")
      .mockResolvedValueOnce(Response.json({ status: "queued", job_id: "job" }))
      .mockResolvedValueOnce(job("processing"))
      .mockResolvedValueOnce(job("completed"));
    const callbacks = input();
    const outcome = runDesktopPodcastTranscription(callbacks);
    await expect(runDesktopPodcastTranscription(input())).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(callbacks.onAccepted).toHaveBeenCalledExactlyOnceWith(
      "publisher_url",
    );
    expect(ensure).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]?.[0]).toBe(
      "/api/podcast/episode/42/transcription-job",
    );
    expect(request.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({
      force: false,
      executor: "publisher_url",
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(callbacks.onStage).toHaveBeenCalledExactlyOnceWith("transcribing");
    await vi.advanceTimersByTimeAsync(2000);
    await expect(outcome).resolves.toBe(true);
    expect(request.mock.calls.slice(1).map(([path]) => path)).toEqual([
      "/api/podcast/transcription-jobs/job",
      "/api/podcast/transcription-jobs/job",
    ]);
    expect(assertPodcastLocalTranscriptionCanPersist).not.toHaveBeenCalled();
    expect(callbacks.ensureDownloaded).not.toHaveBeenCalled();
    expect(runPodcastLocalTranscriptionFlow).not.toHaveBeenCalled();
  });

  it.each(["local-only", "connected"])(
    "uses device transcription in %s mode regardless of Mobile input",
    async (mode) => {
      const request = vi.spyOn(authService, "authFetch");
      ensure.mockResolvedValue(
        mode === "connected"
          ? capabilities("desktop_local", "publisher_url")
          : null,
      );
      request.mockResolvedValueOnce(
        Response.json({ status: "queued", job_id: "local-job" }),
      );
      await expect(
        runDesktopPodcastTranscription(input(mode === "local-only")),
      ).resolves.toBe(true);
      expect(request).toHaveBeenCalledOnce();
      expect(ensure).toHaveBeenCalledTimes(mode === "local-only" ? 0 : 1);
      expect(
        JSON.parse(String(request.mock.lastCall?.[1]?.body)).executor,
      ).toBe("desktop_local");
      expect(assertPodcastLocalTranscriptionCanPersist).toHaveBeenCalledOnce();
      expect(runPodcastLocalTranscriptionFlow).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ jobId: "local-job" }),
      );
    },
  );

  it("leaves an accepted local job available to resume after leaving the surface", async () => {
    let accept!: (response: Response) => void;
    vi.spyOn(authService, "authFetch").mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        accept = resolve;
      }),
    );
    const isSurfaceCurrent = vi.fn(() => true);
    const callbacks = { ...input(true), isSurfaceCurrent };
    const outcome = runDesktopPodcastTranscription(callbacks);
    await vi.advanceTimersByTimeAsync(0);
    isSurfaceCurrent.mockReturnValue(false);
    accept(Response.json({ status: "pending", job_id: "local-resume" }));
    await expect(outcome).resolves.toBe(false);
    expect(getDesktopLocalTranscriptionJobRecords()).toEqual([
      expect.objectContaining({ episodeId: 42, podcastJobId: "local-resume" }),
    ]);
    expect(callbacks.onAccepted).not.toHaveBeenCalled();
    expect(runPodcastLocalTranscriptionFlow).not.toHaveBeenCalled();
  });

  it.each([
    null,
    capabilities("unavailable"),
    capabilities("desktop_local", "publisher_url", "locked"),
  ])(
    "does not silently run a local job when Desktop is unsupported",
    async (snapshot) => {
      ensure.mockResolvedValue(snapshot);
      const request = vi.spyOn(authService, "authFetch");
      await expect(
        runDesktopPodcastTranscription(input()),
      ).rejects.toMatchObject({ status: 503 });
      expect(request).not.toHaveBeenCalled();
      expect(runPodcastLocalTranscriptionFlow).not.toHaveBeenCalled();
    },
  );

  it("surfaces server admission failure without falling back to device work", async () => {
    const request = vi
      .spyOn(authService, "authFetch")
      .mockResolvedValueOnce(
        Response.json({ status: "pending", job_id: "job" }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "job",
          episode_id: 42,
          status: "failed",
          error_code: "usage.plan.required",
        }),
      );
    const result = expect(
      runDesktopPodcastTranscription(input()),
    ).rejects.toMatchObject({ code: "usage.plan.required" });
    await vi.advanceTimersByTimeAsync(2000);
    await result;
    expect(request).toHaveBeenCalledTimes(2);
    expect(runPodcastLocalTranscriptionFlow).not.toHaveBeenCalled();
  });

  it("refreshes the catalogue when a publisher job completes after leaving the surface", async () => {
    vi.spyOn(authService, "authFetch")
      .mockResolvedValueOnce(
        Response.json({ status: "pending", job_id: "job" }),
      )
      .mockResolvedValueOnce(job("processing"))
      .mockResolvedValueOnce(job("completed"));
    const isSurfaceCurrent = vi.fn(() => true);
    const callbacks = { ...input(), isSurfaceCurrent };
    const result = runDesktopPodcastTranscription(callbacks);
    await vi.advanceTimersByTimeAsync(0);
    expect(callbacks.onAccepted).toHaveBeenCalledWith("publisher_url");
    isSurfaceCurrent.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(4000);
    await expect(result).resolves.toBe(true);
    expect(callbacks.onStage).not.toHaveBeenCalled();
    expect(cache.refreshScope).toHaveBeenCalledExactlyOnceWith(
      "podcast-owner",
      ["podcast-catalog", "player-core"],
    );
  });

  it("follows the episode status when the server gives no job ID", async () => {
    const request = vi
      .spyOn(authService, "authFetch")
      .mockResolvedValueOnce(Response.json({ status: "processing" }))
      .mockResolvedValueOnce(
        Response.json([
          {
            episode: { id: 42, transcript_status: "completed" },
            feed: { id: 1 },
          },
        ]),
      );
    const outcome = runDesktopPodcastTranscription(input());
    await vi.advanceTimersByTimeAsync(2000);
    await expect(outcome).resolves.toBe(true);
    expect(request.mock.lastCall?.[0]).toBe("/api/podcast/episodes/batch");
  });

  it("retires queued progress after an A to B to A account switch", async () => {
    const request = vi
      .spyOn(authService, "authFetch")
      .mockResolvedValueOnce(
        Response.json({ status: "queued", job_id: "job" }),
      );
    const callbacks = input();
    const outcome = runDesktopPodcastTranscription(callbacks);
    await vi.advanceTimersByTimeAsync(0);
    expect(callbacks.onAccepted).toHaveBeenCalledOnce();
    expect(getPodcastBackgroundTasks()).toContainEqual(
      expect.objectContaining({
        id: "podcast-transcription:job",
        stage: "queued",
      }),
    );
    authService.setSessionScope("another-owner");
    authService.setSessionScope("podcast-owner");
    await vi.advanceTimersByTimeAsync(2000);
    await expect(outcome).resolves.toBe(false);
    expect(request).toHaveBeenCalledOnce();
    expect(callbacks.onStage).not.toHaveBeenCalled();
    expect(cache.refreshScope).not.toHaveBeenCalled();
    expect(getPodcastBackgroundTasks()).toHaveLength(0);
  });
});
