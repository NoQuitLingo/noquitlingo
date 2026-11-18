import { describe, expect, it } from "vitest";

import {
  acceptServerAudiobookProgress,
  acknowledgeLocalAudiobookProgress,
  conflictLocalAudiobookProgress,
  createLocalAudiobookProgressMutation,
  type AudiobookProgressSnapshot,
  type LocalAudiobookProgressRecord,
} from "./audiobookProgress";

const server = (
  positionSeconds: number,
  updatedAt: string,
): AudiobookProgressSnapshot => ({
  bookId: "book",
  origin: "remote",
  trackIndex: 0,
  trackId: "track",
  mediaRevision: "a".repeat(64),
  positionSeconds,
  durationSeconds: 100,
  isFinished: false,
  lastMode: "listen",
  updatedAt,
});

const localSnapshot = (positionSeconds: number) => ({
  bookId: "book",
  origin: "remote" as const,
  trackIndex: 0,
  trackId: "track",
  mediaRevision: "a".repeat(64),
  positionSeconds,
  durationSeconds: 100,
  isFinished: false,
  lastMode: "listen" as const,
});

const localMutation = (
  previous: LocalAudiobookProgressRecord | null = null,
  eventId = "event-1",
) =>
  createLocalAudiobookProgressMutation({
    previous,
    ownerScope: "owner",
    eventId,
    now: 1,
    snapshot: localSnapshot(20),
  });

describe("audiobook progress reconciliation", () => {
  it("persists rewinds as normal pending mutations", () => {
    const initial = acceptServerAudiobookProgress({
      ownerScope: "owner",
      server: server(80, "2026-01-01T00:00:00Z"),
      now: 1,
    });
    const rewind = createLocalAudiobookProgressMutation({
      previous: initial,
      ownerScope: "owner",
      eventId: "rewind",
      now: 2,
      snapshot: localSnapshot(10),
    });

    expect(rewind.positionSeconds).toBe(10);
    expect(rewind.pending?.basisUpdatedAt).toBe("2026-01-01T00:00:00Z");
  });

  it("does not let a late ACK erase a newer local cursor", () => {
    const first = localMutation();
    const second = createLocalAudiobookProgressMutation({
      previous: first,
      ownerScope: "owner",
      eventId: "event-2",
      now: 2,
      snapshot: localSnapshot(45),
    });
    const acknowledged = acknowledgeLocalAudiobookProgress({
      record: second,
      eventId: "event-1",
      server: server(20, "2026-01-01T00:00:01Z"),
      now: 3,
    });

    expect(acknowledged.positionSeconds).toBe(45);
    expect(acknowledged.pending?.eventId).toBe("event-2");
    expect(acknowledged.pending?.basisUpdatedAt).toBe("2026-01-01T00:00:01Z");
  });

  it("requires an explicit choice after further checkpoints and late ACKs", () => {
    const conflict = conflictLocalAudiobookProgress({
      record: localMutation(),
      eventId: "event-1",
      server: server(80, "2026-01-01T00:00:02Z"),
    });
    const checkpoint = createLocalAudiobookProgressMutation({
      previous: conflict,
      ownerScope: "owner",
      eventId: "checkpoint",
      snapshot: localSnapshot(15),
    });
    expect(checkpoint.positionSeconds).toBe(15);
    expect(checkpoint.conflict).toEqual(conflict.conflict);
    expect(checkpoint.pending).toBeNull();
    expect(
      acknowledgeLocalAudiobookProgress({
        record: checkpoint,
        eventId: "event-1",
        server: server(20, "older"),
      }),
    ).toEqual(checkpoint);
    const resolved = createLocalAudiobookProgressMutation({
      previous: checkpoint,
      ownerScope: "owner",
      eventId: "explicit-device",
      snapshot: localSnapshot(15),
      resolveConflict: "device",
    });
    expect(resolved.conflict).toBeNull();
    expect(resolved.pending?.basisUpdatedAt).toBe("2026-01-01T00:00:02Z");
  });

  it("retains both positions after a stale-basis conflict", () => {
    const record = localMutation();
    const conflicted = conflictLocalAudiobookProgress({
      record,
      eventId: "event-1",
      server: server(70, "2026-01-01T00:00:02Z"),
      now: 4,
    });

    expect(conflicted.positionSeconds).toBe(20);
    expect(conflicted.pending).toBeNull();
    expect(conflicted.conflict?.server.positionSeconds).toBe(70);
  });
});
