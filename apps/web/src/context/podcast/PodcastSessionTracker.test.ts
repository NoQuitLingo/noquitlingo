import { beforeEach, describe, expect, it, vi } from "vitest";

import { PodcastSessionTracker } from "./PodcastSessionTracker";

describe("PodcastSessionTracker", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("increments seq for ingest and end", async () => {
    const ingestMock = vi.fn(async (payload) => ({
      accepted: true,
      applied_delta_seconds: 2,
      server_total_active_seconds: payload.seq * 2,
      last_seq: payload.seq,
    }));
    const endMock = vi.fn(async (payload) => ({
      accepted: true,
      applied_delta_seconds: 1,
      server_total_active_seconds: payload.seq * 2,
      last_seq: payload.seq,
    }));

    const tracker = new PodcastSessionTracker(
      {
        episodeId: 42,
        listeningMode: "normal",
        getSnapshot: () => ({
          positionSeconds: 10,
          playbackRate: 1,
          isPlaying: true,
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
        endListeningSessionV2: endMock,
      },
    );

    await tracker.start();
    await tracker.ingest("heartbeat");
    await tracker.ingest("pause");
    await tracker.end(true);

    expect(ingestMock).toHaveBeenCalledTimes(2);
    expect(ingestMock.mock.calls[0][0].seq).toBe(1);
    expect(ingestMock.mock.calls[1][0].seq).toBe(2);
    expect(endMock).toHaveBeenCalledTimes(1);
    expect(endMock.mock.calls[0][0].seq).toBe(3);
  });

  it("sends hidden/pagehide via beacon with v2 payload", async () => {
    const sendBeacon = vi.fn(() => true);
    Object.defineProperty(globalThis, "navigator", {
      value: { sendBeacon },
      configurable: true,
    });

    const tracker = new PodcastSessionTracker(
      {
        episodeId: 1,
        listeningMode: "intensive",
        getSnapshot: () => ({
          positionSeconds: 33.5,
          playbackRate: 1.25,
          isPlaying: false,
          clientTsMs: 1_700_000_000_111,
        }),
      },
      {
        startListeningSessionV2: vi.fn(async () => ({
          session_id: 9,
          session_token: "token-9",
          tracking_version: 2,
          started_at: new Date().toISOString(),
        })),
        ingestListeningSessionV2: vi.fn(async () => ({
          accepted: true,
          applied_delta_seconds: 0,
          server_total_active_seconds: 0,
          last_seq: 0,
        })),
        endListeningSessionV2: vi.fn(async () => ({
          accepted: true,
          applied_delta_seconds: 0,
          server_total_active_seconds: 0,
          last_seq: 0,
        })),
      },
    );

    await tracker.start();

    const hiddenOk = tracker.sendBeacon("hidden");
    const pageHideOk = tracker.sendBeacon("pagehide");

    expect(hiddenOk).toBe(true);
    expect(pageHideOk).toBe(true);
    expect(sendBeacon).toHaveBeenCalledTimes(2);
    const firstCall = sendBeacon.mock.calls[0] as unknown as [string, Blob];
    expect(firstCall[0]).toBe("/api/podcast/session/ingest-v2");

    const payload = JSON.parse(await firstCall[1].text());
    expect(payload).toMatchObject({
      session_id: 9,
      session_token: "token-9",
      seq: 1,
      position_seconds: 33.5,
      playback_rate: 1.25,
      is_playing: false,
      reason: "hidden",
    });
  });
});
