import { beforeEach, describe, expect, it, vi } from "vitest";
import { authService, podcastApi } from "@lumoralingo/api";
import { PodcastSessionTracker } from "./PodcastSessionTracker";

vi.mock("@lumoralingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/api")>()),
  podcastApi: {
    session: {
      startV2: vi.fn(),
      ingestV2: vi.fn(),
      endV2: vi.fn(),
    },
  },
}));

describe("PodcastSessionTracker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(authService, "captureRuntimeGuard").mockReturnValue(() => true);
    vi.mocked(podcastApi.session.startV2).mockResolvedValue({
      session_id: 77,
      session_token: "token-77",
      tracking_version: 2,
      started_at: "2026-01-01T00:00:00Z",
    });
    vi.mocked(podcastApi.session.ingestV2).mockResolvedValue({
      accepted: true,
      applied_delta_seconds: 5,
      server_total_active_seconds: 5,
      last_seq: 1,
    });
    vi.mocked(podcastApi.session.endV2).mockResolvedValue({
      accepted: true,
      applied_delta_seconds: 1,
      server_total_active_seconds: 6,
      last_seq: 2,
    });
  });

  it("starts v2 tracking and sends ordered podcast snapshots", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      const tracker = new PodcastSessionTracker({
        episodeId: 42,
        listeningMode: "intensive",
        getSnapshot: () => ({
          positionSeconds: 12.5,
          playbackRate: 1.25,
          isPlaying: true,
          isInteracting: true,
        }),
      });

      await tracker.start();
      await tracker.ingest("manual");
      await tracker.end(false);

      expect(podcastApi.session.startV2).toHaveBeenCalledWith(42, "intensive");
      expect(podcastApi.session.ingestV2).toHaveBeenCalledWith(
        expect.objectContaining({
          session_id: 77,
          session_token: "token-77",
          seq: 1,
          position_seconds: 12.5,
          playback_rate: 1.25,
          is_playing: true,
          is_interacting: true,
          reason: "manual",
          is_finished: false,
        }),
      );
      expect(podcastApi.session.endV2).toHaveBeenCalledWith(
        expect.objectContaining({
          session_id: 77,
          session_token: "token-77",
          seq: 2,
          reason: "end",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
