import { describe, expect, it, vi } from "vitest";

import { PodcastSessionTrackerCore } from "./podcastSessionTracker";

describe("PodcastSessionTrackerCore", () => {
  it("records paused media interaction as an active listening snapshot", async () => {
    const ingestMock = vi.fn(async (payload) => ({
      accepted: true,
      applied_delta_seconds: 5,
      server_total_active_seconds: 5,
      last_seq: payload.seq,
    }));
    const tracker = new PodcastSessionTrackerCore(
      {
        episodeId: 42,
        listeningMode: "intensive",
        getSnapshot: () => ({
          positionSeconds: 120,
          playbackRate: 1,
          isPlaying: false,
          clientTsMs: 1_700_000_000_000,
        }),
      },
      {
        startListeningSessionV2: vi.fn(async () => ({
          session_id: 7,
          session_token: "token-7",
          tracking_version: 2,
          started_at: new Date().toISOString(),
        })),
        ingestListeningSessionV2: ingestMock,
        endListeningSessionV2: vi.fn(async (payload) => ({
          accepted: true,
          applied_delta_seconds: 0,
          server_total_active_seconds: 5,
          last_seq: payload.seq,
        })),
      },
    );

    await tracker.start();
    await tracker.recordInteraction();

    expect(ingestMock).toHaveBeenCalledTimes(1);
    expect(ingestMock.mock.calls[0][0]).toMatchObject({
      is_playing: false,
      is_interacting: true,
      reason: "manual",
    });
  });
});
