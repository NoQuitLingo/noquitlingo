import { beforeEach, describe, expect, it, vi } from "vitest";
import { onlineManager } from "@tanstack/react-query";
import type { LocalAudiobookProgressRecord } from "@noquitlingo/shared";

const mocks = vi.hoisted(() => ({
  activeScope: "account-a",
  runtimeCurrent: true,
  putProgress: vi.fn(),
  getProgress: vi.fn(),
  stageProgress: vi.fn(),
  getStoredProgress: vi.fn(),
  acknowledgeProgress: vi.fn(),
  recordProgressConflict: vi.fn(),
  storeServerProgress: vi.fn(),
  randomUUID: vi.fn(() => "event-1"),
  getNativeSnapshots: vi.fn(),
  ackNativeSnapshots: vi.fn(),
}));

vi.mock("expo-crypto", () => ({ randomUUID: mocks.randomUUID }));

vi.mock("@noquitlingo/api", () => {
  class MockApiError extends Error {
    status: number;

    constructor(status: number, message = "API error") {
      super(message);
      this.status = status;
    }
  }

  return {
    ApiError: MockApiError,
    audiobookApi: {
      putProgress: mocks.putProgress,
      getProgress: mocks.getProgress,
    },
    authService: {
      captureRuntimeGuard: () => () => mocks.runtimeCurrent,
    },
  };
});

vi.mock("../features/podcast/media3Audio", () => ({
  getPendingMedia3AudiobookProgressSnapshots: mocks.getNativeSnapshots,
  ackMedia3AudiobookProgressSnapshots: mocks.ackNativeSnapshots,
}));

vi.mock("../lib/persistenceScope", () => ({
  getActiveMobilePersistenceScope: vi.fn(async () => ({
    scopeId: mocks.activeScope,
  })),
}));

vi.mock("./AudiobookDownloadService", () => ({
  audiobookDownloadService: {
    stageProgress: mocks.stageProgress,
    getProgress: mocks.getStoredProgress,
    acknowledgeProgress: mocks.acknowledgeProgress,
    recordProgressConflict: mocks.recordProgressConflict,
    storeServerProgress: mocks.storeServerProgress,
  },
}));

import { ApiError } from "@noquitlingo/api";
import { audiobookProgressService } from "./AudiobookProgressService";

const pending: LocalAudiobookProgressRecord = {
  schema: 1,
  ownerScope: "account-a",
  bookId: "rss-book",
  origin: "remote",
  trackIndex: 2,
  trackId: "track-2",
  mediaRevision: "media-2",
  positionSeconds: 18,
  durationSeconds: 120,
  isFinished: false,
  lastMode: "intensive",
  updatedAt: null,
  localSequence: 1,
  localUpdatedAt: 1,
  pending: {
    eventId: "event-1",
    sequence: 1,
    basisUpdatedAt: "server-v1",
  },
  conflict: null,
};

const serverResponse = {
  track_index: 2,
  track_id: "track-2",
  media_revision: "media-2",
  position_seconds: 18,
  duration_seconds: 120,
  is_finished: false,
  last_mode: "intensive",
  updated_at: "server-v2",
};

const acknowledged: LocalAudiobookProgressRecord = {
  ...pending,
  updatedAt: "server-v2",
  pending: null,
};

describe("AudiobookProgressService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    onlineManager.setOnline(true);
    mocks.activeScope = "account-a";
    mocks.runtimeCurrent = true;
    mocks.stageProgress.mockResolvedValue(pending);
    mocks.getStoredProgress.mockResolvedValue(null);
    mocks.putProgress.mockResolvedValue(serverResponse);
    mocks.getProgress.mockResolvedValue(serverResponse);
    mocks.acknowledgeProgress.mockResolvedValue(acknowledged);
    mocks.recordProgressConflict.mockImplementation(async ({ server }) => ({
      ...pending,
      conflict: { server },
    }));
    mocks.storeServerProgress.mockResolvedValue(acknowledged);
    mocks.getNativeSnapshots.mockResolvedValue([]);
    mocks.ackNativeSnapshots.mockImplementation(async (acks) =>
      acks.map((ack: object) => ({ ...ack, status: "acked" })),
    );
  });

  it("durably stages an event before synchronizing the same mutation", async () => {
    const staged = await audiobookProgressService.stage({
      snapshot: {
        bookId: pending.bookId,
        origin: pending.origin,
        trackIndex: pending.trackIndex,
        trackId: pending.trackId,
        mediaRevision: pending.mediaRevision,
        positionSeconds: pending.positionSeconds,
        durationSeconds: pending.durationSeconds,
        isFinished: pending.isFinished,
        lastMode: pending.lastMode,
      },
    });
    const synced = await audiobookProgressService.sync(staged);

    expect(mocks.stageProgress).toHaveBeenCalledWith(
      expect.objectContaining({ scopeId: "account-a", eventId: "event-1" }),
    );
    expect(mocks.putProgress).toHaveBeenCalledWith(
      "rss-book",
      expect.objectContaining({
        progress_event_id: "event-1",
        if_updated_at: "server-v1",
        position_seconds: 18,
      }),
      "remote",
    );
    expect(mocks.acknowledgeProgress).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: "event-1" }),
    );
    expect(synced).toBe(acknowledged);
  });

  it("rejects stale staging after an account switch", async () => {
    mocks.activeScope = "account-b";

    await expect(
      audiobookProgressService.stage({
        scopeId: "account-a",
        snapshot: {
          bookId: pending.bookId,
          origin: pending.origin,
          trackIndex: pending.trackIndex,
          trackId: pending.trackId,
          mediaRevision: pending.mediaRevision,
          positionSeconds: pending.positionSeconds,
          durationSeconds: pending.durationSeconds,
          isFinished: pending.isFinished,
          lastMode: pending.lastMode,
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError", code: "account_changed" });
    expect(mocks.stageProgress).not.toHaveBeenCalled();
  });

  it("preserves both cursors when the server reports a conflict", async () => {
    mocks.putProgress.mockRejectedValue(new ApiError(409, "conflict"));

    const result = await audiobookProgressService.sync(pending);

    expect(mocks.getProgress).toHaveBeenCalledWith("rss-book", "remote");
    expect(mocks.recordProgressConflict).toHaveBeenCalledWith({
      scopeId: "account-a",
      eventId: "event-1",
      server: expect.objectContaining({
        positionSeconds: 18,
        updatedAt: "server-v2",
      }),
    });
    expect(result.conflict?.server.updatedAt).toBe("server-v2");
  });

  it("does not publish a stale acknowledgement after an account switch", async () => {
    mocks.putProgress.mockImplementation(async () => {
      mocks.activeScope = "account-b";
      return serverResponse;
    });

    const result = await audiobookProgressService.sync(pending);

    expect(result).toBe(pending);
    expect(mocks.acknowledgeProgress).not.toHaveBeenCalled();
  });

  it("durably adopts and acknowledges a native audiobook fact", async () => {
    mocks.getNativeSnapshots.mockResolvedValue([
      {
        syncScopeId: "account-a",
        bookId: "rss-book",
        trackId: "atrk-next",
        trackIndex: 3,
        origin: "remote",
        mediaRevision: "media-next",
        positionSeconds: 7,
        durationSeconds: 80,
        isFinished: false,
        lastMode: "listen",
        reason: "auto_transition",
        updatedAtMs: 20,
        nativeRunId: "run-1",
        sourceGeneration: 2,
        snapshotSeq: 9,
        eventId: "native-audiobook:run-1:9",
      },
    ]);
    mocks.stageProgress.mockResolvedValue({
      ...pending,
      trackIndex: 3,
      trackId: "atrk-next",
      pending: {
        ...pending.pending!,
        eventId: "native-audiobook:run-1:9",
      },
    });

    await expect(
      audiobookProgressService.reconcileNativeSnapshots(),
    ).resolves.toBe(1);

    expect(mocks.stageProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        scopeId: "account-a",
        eventId: "native-audiobook:run-1:9",
        snapshot: expect.objectContaining({
          trackId: "atrk-next",
          trackIndex: 3,
          positionSeconds: 7,
        }),
      }),
    );
    expect(mocks.ackNativeSnapshots).toHaveBeenCalledWith([
      {
        syncScopeId: "account-a",
        bookId: "rss-book",
        snapshotSeq: 9,
      },
    ]);
    expect(mocks.stageProgress.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.ackNativeSnapshots.mock.invocationCallOrder[0],
    );
  });

  it("sends the durable pending rewind on reconnect even after native ACK", async () => {
    const rewind = { ...pending, positionSeconds: 4 };
    mocks.getStoredProgress.mockResolvedValue(rewind);
    await expect(
      audiobookProgressService.reconcileNativeSnapshots(undefined, {
        ownerScope: rewind.ownerScope,
        bookId: rewind.bookId,
        origin: rewind.origin,
      }),
    ).resolves.toBe(0);
    expect(mocks.putProgress).toHaveBeenCalledWith(
      rewind.bookId,
      expect.objectContaining({
        position_seconds: 4,
        progress_event_id: "event-1",
      }),
      rewind.origin,
    );
    expect(mocks.ackNativeSnapshots).not.toHaveBeenCalled();
  });

  it("uses the first ACK's basis before sending a concurrently staged rewind", async () => {
    const rewind: LocalAudiobookProgressRecord = {
      ...pending,
      positionSeconds: 4,
      pending: { ...pending.pending!, eventId: "rewind" },
    };
    let stored = pending;
    mocks.getStoredProgress.mockImplementation(async () => stored);
    let settle!: (value: typeof serverResponse) => void;
    mocks.putProgress.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    mocks.acknowledgeProgress.mockImplementationOnce(async () => {
      stored = {
        ...rewind,
        pending: { ...rewind.pending!, basisUpdatedAt: "server-v2" },
      };
      return stored;
    });
    const first = audiobookProgressService.sync(pending);
    await vi.waitFor(() => expect(mocks.putProgress).toHaveBeenCalledOnce());
    stored = rewind;
    const second = audiobookProgressService.sync(rewind);
    await Promise.resolve();
    expect(mocks.putProgress).toHaveBeenCalledOnce();
    settle(serverResponse);
    await Promise.all([first, second]);
    expect(mocks.putProgress).toHaveBeenNthCalledWith(
      2,
      rewind.bookId,
      expect.objectContaining({
        position_seconds: 4,
        if_updated_at: "server-v2",
        progress_event_id: "rewind",
      }),
      rewind.origin,
    );
  });

  it("leaves another account's native fact unacknowledged", async () => {
    mocks.getNativeSnapshots.mockResolvedValue([
      {
        syncScopeId: "account-b",
        bookId: "rss-book",
        trackId: "atrk-other",
        trackIndex: 1,
        origin: "remote",
        positionSeconds: 12,
        isFinished: false,
        lastMode: "listen",
        reason: "pause",
        updatedAtMs: 20,
        nativeRunId: "run-other",
        sourceGeneration: 1,
        snapshotSeq: 2,
        eventId: "native-audiobook:run-other:2",
      },
    ]);

    await expect(
      audiobookProgressService.reconcileNativeSnapshots(),
    ).resolves.toBe(0);

    expect(mocks.stageProgress).not.toHaveBeenCalled();
    expect(mocks.ackNativeSnapshots).not.toHaveBeenCalled();
  });

  it("does not let an older native fact overwrite a newer local rewind", async () => {
    mocks.getNativeSnapshots.mockResolvedValue([
      {
        syncScopeId: "account-a",
        bookId: "rss-book",
        trackId: "track-2",
        trackIndex: 2,
        origin: "remote",
        positionSeconds: 99,
        durationSeconds: 120,
        isFinished: false,
        lastMode: "listen",
        reason: "playing_checkpoint",
        updatedAtMs: 5,
        nativeRunId: "run-old",
        sourceGeneration: 1,
        snapshotSeq: 4,
        eventId: "native-audiobook:run-old:4",
      },
    ]);
    mocks.getStoredProgress.mockResolvedValue({
      ...pending,
      positionSeconds: 4,
      localUpdatedAt: 10,
    });

    await expect(
      audiobookProgressService.reconcileNativeSnapshots(),
    ).resolves.toBe(1);

    expect(mocks.stageProgress).not.toHaveBeenCalled();
    expect(mocks.ackNativeSnapshots).toHaveBeenCalledOnce();
  });

  it("resolves to the explicit server cursor without issuing a write", async () => {
    const conflict: LocalAudiobookProgressRecord = {
      ...pending,
      conflict: {
        server: {
          ...pending,
          positionSeconds: 4,
          updatedAt: "server-v3",
        },
        detectedAt: 2,
      },
    };

    const result = await audiobookProgressService.resolveConflict({
      record: conflict,
      choice: "server",
      scopeId: "account-a",
    });

    expect(mocks.storeServerProgress).toHaveBeenCalledWith({
      scopeId: "account-a",
      server: conflict.conflict?.server,
      force: true,
    });
    expect(mocks.putProgress).not.toHaveBeenCalled();
    expect(result).toBe(acknowledged);
  });
});
