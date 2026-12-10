import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@lumoralingo/api";
import { getPodcastBackgroundTasks } from "@lumoralingo/shared/current-activity";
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

const serverCapability = () =>
  Response.json({ mobile_input: "mobile_upload", desktop_executor: "server" });

function job(status: string) {
  return Response.json({ id: "job", episode_id: 42, status });
}

beforeEach(() => {
  authService.setSessionScope("podcast-owner");
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  authService.setSessionScope(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("Desktop podcast transcription", () => {
  it("tracks the publisher job through completion and deduplicates an in-flight episode", async () => {
    const request = vi
      .spyOn(authService, "authFetch")
      .mockResolvedValueOnce(serverCapability())
      .mockResolvedValueOnce(Response.json({ status: "queued", job_id: "job" }))
      .mockResolvedValueOnce(job("processing"))
      .mockResolvedValueOnce(job("completed"));
    const callbacks = input();
    const outcome = runDesktopPodcastTranscription(callbacks);
    await expect(runDesktopPodcastTranscription(input())).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(callbacks.onAccepted).toHaveBeenCalledOnce();
    expect(request).toHaveBeenNthCalledWith(
      1,
      "/api/podcast/transcription/capability",
      expect.anything(),
    );
    expect(request.mock.calls[1]?.[0]).toBe(
      "/api/podcast/episode/42/transcription-job",
    );
    expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).toEqual({
      force: false,
      executor: "publisher_url",
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(callbacks.onStage).toHaveBeenCalledExactlyOnceWith("transcribing");
    await vi.advanceTimersByTimeAsync(2000);
    await expect(outcome).resolves.toBe(true);
    expect(request.mock.calls.slice(2).map(([path]) => path)).toEqual([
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
      if (mode === "connected")
        request.mockResolvedValueOnce(
          Response.json({
            mobile_input: "publisher_url",
            desktop_executor: "desktop_local",
          }),
        );
      request.mockResolvedValueOnce(
        Response.json({ status: "queued", job_id: "local-job" }),
      );
      await expect(
        runDesktopPodcastTranscription(input(mode === "local-only")),
      ).resolves.toBe(true);
      expect(request).toHaveBeenCalledTimes(mode === "local-only" ? 1 : 2);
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

  it("does not silently run a local job when the Desktop executor is unavailable", async () => {
    const request = vi.spyOn(authService, "authFetch").mockResolvedValueOnce(
      Response.json({
        mobile_input: "publisher_url",
        desktop_executor: "unavailable",
      }),
    );
    await expect(runDesktopPodcastTranscription(input())).rejects.toMatchObject(
      { status: 503 },
    );
    expect(request).toHaveBeenCalledOnce();
    expect(runPodcastLocalTranscriptionFlow).not.toHaveBeenCalled();
  });

  it("surfaces server admission failure without falling back to device work", async () => {
    const request = vi
      .spyOn(authService, "authFetch")
      .mockResolvedValueOnce(serverCapability())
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
    expect(request).toHaveBeenCalledTimes(3);
    expect(runPodcastLocalTranscriptionFlow).not.toHaveBeenCalled();
  });

  it("refreshes the catalogue when a publisher job completes after leaving the surface", async () => {
    vi.spyOn(authService, "authFetch")
      .mockResolvedValueOnce(serverCapability())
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
      .mockResolvedValueOnce(serverCapability())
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
      .mockResolvedValueOnce(serverCapability())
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
    expect(request).toHaveBeenCalledTimes(2);
    expect(callbacks.onStage).not.toHaveBeenCalled();
    expect(cache.refreshScope).not.toHaveBeenCalled();
    expect(getPodcastBackgroundTasks()).toHaveLength(0);
  });
});
