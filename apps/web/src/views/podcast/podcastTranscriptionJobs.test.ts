import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  forgetDesktopLocalTranscriptionJob,
  getDesktopLocalTranscriptionJobRecords,
  mapActiveTranscriptionJobsToTranscriptStatus,
  normalizeLocalOnlyTranscriptStatus,
  resolveLocalOnlyTranscriptStatus,
  rememberDesktopLocalTranscriptionJob,
} from "./podcastTranscriptionJobs";

describe("podcastTranscriptionJobs", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    forgetDesktopLocalTranscriptionJob("job-42");
  });

  it("maps active durable job statuses to transcript visual statuses", () => {
    expect(
      mapActiveTranscriptionJobsToTranscriptStatus({
        jobs: {
          42: {
            id: "job-42",
            episode_id: 42,
            status: "queued",
            created_at: "2026-07-06T00:00:00Z",
            updated_at: "2026-07-06T00:00:00Z",
          },
          43: {
            id: "job-43",
            episode_id: 43,
            status: "running",
            created_at: "2026-07-06T00:00:00Z",
            updated_at: "2026-07-06T00:00:00Z",
          },
          44: {
            id: "job-44",
            episode_id: 44,
            status: "completed",
            created_at: "2026-07-06T00:00:00Z",
            updated_at: "2026-07-06T00:00:00Z",
          },
        },
      }),
    ).toEqual({
      42: "pending",
      43: "processing",
      44: "completed",
    });
  });

  it.each([
    [false, "failed"],
    [true, "pending"],
  ] as const)(
    "only the desktop executor can infer an orphaned job (connected-only: %s)",
    (connectedOnly, expected) => {
      vi.stubGlobal("window", { noQuitLingoDesktop: { connectedOnly } });
      expect(
        mapActiveTranscriptionJobsToTranscriptStatus({
          jobs: {
            42: {
              id: "job-42",
              episode_id: 42,
              status: "queued",
              trigger: "desktop_local",
              created_at: "2026-07-06T00:00:00Z",
              updated_at: "2026-07-06T00:00:00Z",
            },
          },
        }),
      ).toEqual({
        42: expected,
      });
    },
  );

  it("keeps current-session desktop local queued jobs active", () => {
    rememberDesktopLocalTranscriptionJob("job-42", {
      episodeId: 42,
      localAsrJobId: "asr-42",
      runtimeOrigin: "http://127.0.0.1:5173",
    });

    expect(
      mapActiveTranscriptionJobsToTranscriptStatus({
        jobs: {
          42: {
            id: "job-42",
            episode_id: 42,
            status: "queued",
            trigger: "desktop_local",
            created_at: "2026-07-06T00:00:00Z",
            updated_at: "2026-07-06T00:00:00Z",
          },
        },
      }),
    ).toEqual({
      42: "pending",
    });
    expect(getDesktopLocalTranscriptionJobRecords()).toEqual([
      expect.objectContaining({
        episodeId: 42,
        podcastJobId: "job-42",
        localAsrJobId: "asr-42",
        runtimeOrigin: "http://127.0.0.1:5173",
      }),
    ]);
  });

  it("replaces stale desktop local job records when retrying the same episode", () => {
    rememberDesktopLocalTranscriptionJob("old-job-42", {
      episodeId: 42,
      localAsrJobId: "old-asr-42",
      runtimeOrigin: "http://127.0.0.1:5173",
    });

    rememberDesktopLocalTranscriptionJob("new-job-42", { episodeId: 42 });

    expect(getDesktopLocalTranscriptionJobRecords()).toEqual([
      expect.objectContaining({
        episodeId: 42,
        podcastJobId: "new-job-42",
      }),
    ]);
    expect(
      mapActiveTranscriptionJobsToTranscriptStatus({
        jobs: {
          42: {
            id: "old-job-42",
            episode_id: 42,
            status: "running",
            trigger: "desktop_local",
            created_at: "2026-07-06T00:00:00Z",
            updated_at: "2026-07-06T00:00:00Z",
          },
        },
      }),
    ).toEqual({ 42: "failed" });
  });

  it("keeps persisted desktop local jobs active after a renderer reload", () => {
    localStorage.setItem(
      "noquitlingo.podcast.desktopLocalTranscriptionJobs.v1",
      JSON.stringify({
        "job-42": {
          podcastJobId: "job-42",
          episodeId: 42,
          localAsrJobId: "asr-42",
          runtimeOrigin: "http://127.0.0.1:5173",
          updatedAt: "2026-07-06T00:00:00.000Z",
        },
      }),
    );

    expect(
      mapActiveTranscriptionJobsToTranscriptStatus({
        jobs: {
          42: {
            id: "job-42",
            episode_id: 42,
            status: "queued",
            trigger: "desktop_local",
            created_at: "2026-07-06T00:00:00Z",
            updated_at: "2026-07-06T00:00:00Z",
          },
        },
      }),
    ).toEqual({
      42: "pending",
    });
  });

  it("does not treat persisted desktop local jobs without local ASR ids as recoverable", () => {
    localStorage.setItem(
      "noquitlingo.podcast.desktopLocalTranscriptionJobs.v1",
      JSON.stringify({
        "job-42": {
          podcastJobId: "job-42",
          episodeId: 42,
          updatedAt: "2026-07-06T00:00:00.000Z",
        },
      }),
    );

    expect(
      mapActiveTranscriptionJobsToTranscriptStatus({
        jobs: {
          42: {
            id: "job-42",
            episode_id: 42,
            status: "running",
            trigger: "desktop_local",
            created_at: "2026-07-06T00:00:00Z",
            updated_at: "2026-07-06T00:00:00Z",
          },
        },
      }),
    ).toEqual({
      42: "failed",
    });
  });

  it("keeps queued desktop local jobs with an episode id pending until downloaded audio can resume them", () => {
    localStorage.setItem(
      "noquitlingo.podcast.desktopLocalTranscriptionJobs.v1",
      JSON.stringify({
        "job-42": {
          podcastJobId: "job-42",
          episodeId: 42,
          updatedAt: "2026-07-06T00:00:00.000Z",
        },
      }),
    );

    expect(
      mapActiveTranscriptionJobsToTranscriptStatus({
        jobs: {
          42: {
            id: "job-42",
            episode_id: 42,
            status: "queued",
            trigger: "desktop_local",
            created_at: "2026-07-06T00:00:00Z",
            updated_at: "2026-07-06T00:00:00Z",
          },
        },
      }),
    ).toEqual({
      42: "pending",
    });
  });

  it("normalizes local-only orphaned active transcript summaries to failed", () => {
    expect(normalizeLocalOnlyTranscriptStatus("pending")).toBe("failed");
    expect(normalizeLocalOnlyTranscriptStatus("processing")).toBe("failed");
    expect(normalizeLocalOnlyTranscriptStatus("completed")).toBe("completed");
    expect(normalizeLocalOnlyTranscriptStatus(null)).toBe(null);
  });

  it("uses persisted desktop local job records before local-only failed summaries", () => {
    rememberDesktopLocalTranscriptionJob("job-42", { episodeId: 42 });

    expect(resolveLocalOnlyTranscriptStatus(42, "failed")).toBe("pending");

    rememberDesktopLocalTranscriptionJob("job-42", {
      episodeId: 42,
      localAsrJobId: "asr-42",
      runtimeOrigin: "http://127.0.0.1:5173",
    });

    expect(resolveLocalOnlyTranscriptStatus(42, "failed")).toBe("processing");
  });
});
