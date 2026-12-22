import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalAudiobookProgressRecord } from "@noquitlingo/shared";

const mocks = vi.hoisted(() => ({
  activeScope: "account-a",
  runtimeCurrent: true,
  saveRemote: vi.fn(),
  getRemote: vi.fn(),
  saveLocal: vi.fn(),
  getLocal: vi.fn(),
  acknowledge: vi.fn(),
  conflict: vi.fn(),
  storeServer: vi.fn(),
  eventId: vi.fn(() => "event-1"),
}));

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
    authService: {
      getSessionScope: () => mocks.activeScope,
      captureRuntimeGuard: () => () => mocks.runtimeCurrent,
    },
  };
});

vi.mock("../api/audiobook", () => ({
  saveAudiobookProgress: mocks.saveRemote,
  getAudiobookProgress: mocks.getRemote,
}));

vi.mock("./audiobookDownloads", () => ({
  acknowledgeAudiobookProgress: mocks.acknowledge,
  createAudiobookProgressEventId: mocks.eventId,
  getLocalAudiobookProgress: mocks.getLocal,
  recordAudiobookProgressConflict: mocks.conflict,
  saveLocalAudiobookProgress: mocks.saveLocal,
  storeServerAudiobookProgress: mocks.storeServer,
}));

import { ApiError } from "@noquitlingo/api";
import {
  loadAudiobookProgress,
  persistAudiobookProgress,
  resolveAudiobookProgressConflict,
  syncLocalAudiobookProgress,
} from "./audiobookProgressPersistence";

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
  updatedAt: "server-v1",
  localSequence: 2,
  localUpdatedAt: 2,
  pending: {
    eventId: "event-1",
    sequence: 2,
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

describe("audiobookProgressPersistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.activeScope = "account-a";
    mocks.runtimeCurrent = true;
    mocks.saveLocal.mockResolvedValue(pending);
    mocks.getLocal.mockResolvedValue(null);
    mocks.saveRemote.mockResolvedValue(serverResponse);
    mocks.getRemote.mockResolvedValue(serverResponse);
    mocks.acknowledge.mockResolvedValue(acknowledged);
    mocks.conflict.mockImplementation(async ({ server }) => ({
      ...pending,
      conflict: { server, detectedAt: 3 },
    }));
    mocks.storeServer.mockResolvedValue(acknowledged);
  });

  it("stages locally before synchronizing the same conditional event", async () => {
    const result = await persistAudiobookProgress({
      ownerScope: "account-a",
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

    expect(mocks.saveLocal.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.saveRemote.mock.invocationCallOrder[0],
    );
    expect(mocks.saveRemote).toHaveBeenCalledWith(
      "rss-book",
      expect.objectContaining({
        progress_event_id: "event-1",
        if_updated_at: "server-v1",
        position_seconds: 18,
      }),
      "remote",
    );
    expect(result).toBe(acknowledged);
  });

  it("serializes same-book sends and uses the latest event and basis after an ACK", async () => {
    let finish!: (response: typeof serverResponse) => void;
    mocks.saveRemote.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mocks.getLocal.mockResolvedValue(pending);
    const first = syncLocalAudiobookProgress(pending);
    await vi.waitFor(() => expect(mocks.saveRemote).toHaveBeenCalledTimes(1));
    const second = syncLocalAudiobookProgress(pending);
    const latest = {
      ...pending,
      positionSeconds: 9,
      localSequence: 3,
      pending: { eventId: "rewind", sequence: 3, basisUpdatedAt: "server-v2" },
    } satisfies LocalAudiobookProgressRecord;
    mocks.acknowledge.mockImplementationOnce(async () => {
      mocks.getLocal.mockResolvedValue(latest);
      return latest;
    });
    finish(serverResponse);
    await Promise.all([first, second]);
    expect(
      mocks.saveRemote.mock.calls.map(([, args]) => [
        args.progress_event_id,
        args.position_seconds,
        args.if_updated_at,
      ]),
    ).toEqual([
      ["event-1", 18, "server-v1"],
      ["rewind", 9, "server-v2"],
    ]);
  });

  it("makes a durable pending bookmark available before its reconciliation finishes", async () => {
    const server = Promise.withResolvers<typeof serverResponse>();
    const onPendingLocal = vi.fn();
    mocks.getLocal.mockResolvedValue(pending);
    mocks.saveRemote.mockReturnValueOnce(server.promise);
    const loaded = loadAudiobookProgress({
      ownerScope: pending.ownerScope,
      bookId: pending.bookId,
      origin: pending.origin,
      onPendingLocal,
    });
    await vi.waitFor(() => expect(mocks.saveRemote).toHaveBeenCalledOnce());
    expect(onPendingLocal).toHaveBeenCalledExactlyOnceWith(pending);
    expect(mocks.acknowledge).not.toHaveBeenCalled();
    server.resolve(serverResponse);
    expect(await loaded).toBe(acknowledged);
  });

  it("preserves device and server cursors on a conditional conflict", async () => {
    mocks.saveRemote.mockRejectedValue(new ApiError(409, "conflict"));

    const result = await syncLocalAudiobookProgress(pending);

    expect(mocks.getRemote).toHaveBeenCalledWith("rss-book", "remote");
    expect(mocks.conflict).toHaveBeenCalledWith({
      ownerScope: "account-a",
      eventId: "event-1",
      server: expect.objectContaining({ updatedAt: "server-v2" }),
    });
    expect(result.conflict?.server.updatedAt).toBe("server-v2");
  });

  it("rejects stale staging after an account switch", async () => {
    mocks.activeScope = "account-b";

    await expect(
      persistAudiobookProgress({
        ownerScope: "account-a",
        snapshot: {
          bookId: pending.bookId,
          origin: pending.origin,
          trackIndex: pending.trackIndex,
          trackId: pending.trackId,
          mediaRevision: pending.mediaRevision,
          positionSeconds: 4,
          durationSeconds: pending.durationSeconds,
          isFinished: false,
          lastMode: "listen",
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError", code: "account_changed" });
    expect(mocks.saveLocal).not.toHaveBeenCalled();
  });

  it("does not resolve an old account's conflict in the active runtime", async () => {
    const record: LocalAudiobookProgressRecord = {
      ...pending,
      conflict: {
        server: { ...pending, positionSeconds: 3, updatedAt: "server-v3" },
        detectedAt: 3,
      },
    };
    mocks.activeScope = "account-b";

    const result = await resolveAudiobookProgressConflict({
      record,
      choice: "server",
    });

    expect(result).toBe(record);
    expect(mocks.storeServer).not.toHaveBeenCalled();
  });
});
