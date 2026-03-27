import { describe, expect, it, vi } from "vitest";

import { PodcastSessionTracker } from "../../context/podcast/PodcastSessionTracker";

describe("UnifiedPlayer podcast session wiring", () => {
  it("uses intensive mode and submits ordered snapshots", async () => {
    const startMock = vi.fn(async () => ({
      session_id: 101,
      session_token: "token-101",
      tracking_version: 2,
      started_at: new Date().toISOString(),
    }));
    const ingestMock = vi.fn(async (payload) => ({
      accepted: true,
      applied_delta_seconds: payload.seq,
      server_total_active_seconds: payload.seq,
      last_seq: payload.seq,
    }));
    const endMock = vi.fn(async (payload) => ({
      accepted: true,
      applied_delta_seconds: payload.seq,
      server_total_active_seconds: payload.seq,
      last_seq: payload.seq,
    }));

    const tracker = new PodcastSessionTracker(
      {
        episodeId: 55,
        listeningMode: "intensive",
        getSnapshot: () => ({
          positionSeconds: 88,
          playbackRate: 1,
          isPlaying: true,
          clientTsMs: 1_700_000_010_000,
        }),
      },
      {
        startListeningSessionV2: startMock,
        ingestListeningSessionV2: ingestMock,
        endListeningSessionV2: endMock,
      },
    );

    await tracker.start();
    await tracker.ingest("heartbeat");
    await tracker.ingest("pause");
    await tracker.end(true);

    expect(startMock).toHaveBeenCalledWith(55, "intensive");
    expect(ingestMock.mock.calls[0][0].seq).toBe(1);
    expect(ingestMock.mock.calls[1][0].seq).toBe(2);
    expect(endMock.mock.calls[0][0].seq).toBe(3);
    expect(endMock.mock.calls[0][0].reason).toBe("end");
  });
});
