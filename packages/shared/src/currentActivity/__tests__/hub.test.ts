import { describe, expect, it, vi } from "vitest";

import { createActivityHub } from "../hub";
import type {
  ActivityFactV1,
  ActivityProducerFrameV1,
  RegisteredActivitySourceV1,
} from "../types";

const source = (
  ownerId: string,
  domain: string,
  activity: string,
  options: Partial<RegisteredActivitySourceV1> = {},
): RegisteredActivitySourceV1 => ({
  ownerId,
  contribution: {
    id: ownerId,
    platform: "web",
    domain,
    activity,
    priority: activity === "listening" ? 100 : 40,
    updatedAt: "2026-08-24T00:00:00.000Z",
    state:
      activity === "listening"
        ? {
            type: "podcast_playback",
            playback: { isPlaying: true, positionSec: 151 },
            currentEpisode: { id: "episode-1", title: "Episode" },
          }
        : { type: "generic", kind: domain, data: {} },
  },
  role: options.role || "primary",
  attention: options.attention || "focused",
  updatedAt: "2026-08-24T00:00:00.000Z",
  signature: options.signature,
});

const frame = (
  seq: number,
  sources: RegisteredActivitySourceV1[],
  recentFacts: ActivityFactV1[] = [],
  instanceId = "instance-1",
): ActivityProducerFrameV1 => ({
  protocolVersion: 1,
  producer: { id: "desktop-renderer", instanceId, platform: "desktop" },
  seq,
  sentAt: "2026-08-24T00:00:00.000Z",
  kind: "snapshot",
  sources,
  recentFacts,
});

describe("Activity Hub", () => {
  it("projects one primary plus a background Podcast companion", () => {
    const hub = createActivityHub();
    hub.ingest(
      frame(1, [
        source("web:reading", "reading", "reading"),
        source("web:podcast", "podcast", "listening", {
          role: "companion",
          attention: "background",
        }),
      ]),
      Date.parse("2026-08-24T00:00:01.000Z"),
    );

    const context = hub.getSnapshot(
      Date.parse("2026-08-24T00:00:02.000Z"),
    ).context;
    expect(context.ongoing.primary?.source.sourceId).toBe("web:reading");
    expect(context.ongoing.companions[0]).toMatchObject({
      domain: "podcast",
      activity: "listening",
      source: { producerId: "desktop-renderer" },
    });
  });

  it("deduplicates facts and rejects out-of-order frames", () => {
    const hub = createActivityHub();
    const activityFact: ActivityFactV1 = {
      id: "fact-1",
      type: "podcast.playback_rate_changed.v1",
      domain: "podcast",
      sourceId: "web:podcast",
      occurredAt: "2026-08-24T00:00:01.000Z",
      projection: "recent_action",
      payload: { rate: 1.5 },
    };
    const receivedAt = Date.parse("2026-08-24T00:00:01.000Z");
    expect(hub.ingest(frame(1, [], [activityFact]), receivedAt)).toMatchObject({
      accepted: true,
    });
    expect(hub.ingest(frame(2, [], [activityFact]), receivedAt)).toMatchObject({
      accepted: true,
    });
    expect(
      hub.getSnapshot(Date.parse("2026-08-24T00:00:02.000Z")).context.recent,
    ).toEqual([
      expect.objectContaining({
        kind: "action",
        type: "podcast.playback_rate_changed.v1",
      }),
    ]);
    expect(hub.ingest(frame(2, []), receivedAt)).toEqual({
      accepted: false,
      reason: "out_of_order",
    });
  });

  it("expires producer state independently from the recent activity window", () => {
    vi.useFakeTimers();
    const base = Date.parse("2026-08-24T00:00:00.000Z");
    vi.setSystemTime(base);
    const hub = createActivityHub({ staleAfterMs: 1_000 });
    hub.ingest(frame(1, [source("web:reading", "reading", "reading")]), base);
    expect(hub.getSnapshot(base + 500).context.ongoing.primary).toBeDefined();
    const stale = hub.getSnapshot(base + 1_001);
    expect(stale.context.ongoing.primary).toBeUndefined();
    expect(stale.context.freshness.stale).toBe(true);
    vi.useRealTimers();
  });

  it("expires internal facts after the recent action window", () => {
    const base = Date.parse("2026-08-24T00:00:00.000Z");
    const hub = createActivityHub();
    hub.ingest(
      frame(
        1,
        [],
        [
          {
            id: "fact-1",
            type: "podcast.playback_rate_changed.v1",
            domain: "podcast",
            sourceId: "web:podcast",
            occurredAt: new Date(base).toISOString(),
            projection: "recent_action",
            payload: { rate: 1.5 },
          },
        ],
      ),
      base,
    );

    const snapshot = hub.getSnapshot(base + 6 * 60_000);
    expect(snapshot.recentFacts).toHaveLength(0);
    expect(snapshot.context.recent).toHaveLength(0);
  });

  it("isolates subscribers", () => {
    const hub = createActivityHub();
    const broken = vi.fn(() => {
      throw new Error("broken");
    });
    const healthy = vi.fn();
    hub.subscribe(broken);
    hub.subscribe(healthy);
    hub.ingest(frame(1, []));
    expect(broken).toHaveBeenCalledOnce();
    expect(healthy).toHaveBeenCalledOnce();
  });
});
