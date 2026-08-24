import { describe, expect, it } from "vitest";

import { createNarrationProjector } from "../narration";
import type { ContextHubSnapshotV1 } from "../types";

const NOW = Date.parse("2026-08-24T12:00:20.000Z");

function emptySnapshot(): ContextHubSnapshotV1 {
  return {
    version: 1,
    generatedAt: new Date(NOW).toISOString(),
    sources: [],
    recentEvents: [],
    derivedSignals: [],
    producers: [],
    diagnostics: {
      rejectedFrameCount: 0,
      sizeRejectionCount: 0,
      duplicateFrameCount: 0,
      retiredInstanceFrameCount: 0,
      sequenceGapCount: 0,
      droppedEventCount: 0,
      sanitizerDroppedFieldCount: 0,
    },
    coverageGap: { active: false },
  };
}

describe("Context narration projection", () => {
  it("narrates a repeated-listening signal as an observed fact only once", () => {
    const projector = createNarrationProjector({ minimumIntervalMs: 0 });
    const snapshot = emptySnapshot();
    snapshot.derivedSignals = [
      {
        id: "signal-1",
        type: "media.segment_repeated.v1",
        domain: "media",
        classification: "derived",
        startedAt: "2026-08-24T12:00:00.000Z",
        updatedAt: "2026-08-24T12:00:20.000Z",
        expiresAt: "2026-08-24T12:01:00.000Z",
        sourceEventIds: ["r1", "r2", "r3"],
        resource: { type: "podcast_episode", id: "episode-1" },
        payload: { segmentNumber: 9, count: 3, windowSeconds: 40 },
      },
    ];

    const narration = projector.project(snapshot, NOW);
    expect(narration).toMatchObject({
      kind: "derived_signal",
      text: "40 秒内回放第 9 句 3 次",
      priority: 80,
    });
    expect(narration?.text).not.toContain("听懂");
    expect(projector.project(snapshot, NOW + 1)).toBeUndefined();
  });

  it("prioritizes diagnostics and renders external text as bounded plain text", () => {
    const projector = createNarrationProjector({ minimumIntervalMs: 0 });
    const snapshot = emptySnapshot();
    snapshot.coverageGap = {
      active: true,
      routePathname: "/reading",
      detectedAt: "2026-08-24T12:00:19.000Z",
      message: "当前页面仅捕获到路由，尚无领域 Context",
    };
    snapshot.recentEvents = [
      {
        id: "lookup-1",
        type: "reading.lookup.v1",
        domain: "reading",
        observedAt: new Date(NOW).toISOString(),
        sourceId: "web:reading",
        receivedAt: new Date(NOW).toISOString(),
        producerId: "desktop-renderer",
        producerInstanceId: "renderer-1",
        payload: { term: "<img src=x onerror=alert(1)>" },
      },
    ];

    expect(projector.project(snapshot, NOW)).toMatchObject({
      kind: "diagnostic",
      text: "当前页面仅捕获到路由，尚无领域 Context",
      priority: 100,
    });
    const eventNarration = projector.project(
      { ...snapshot, coverageGap: { active: false } },
      NOW + 1,
    );
    expect(eventNarration?.kind).toBe("event");
    expect(eventNarration?.text).not.toContain("<img");
    expect(eventNarration?.text).toContain("‹img");
  });

  it("bounds narration deduplication memory", () => {
    const projector = createNarrationProjector({
      minimumIntervalMs: 0,
      rememberedKeyLimit: 2,
    });
    const snapshot = emptySnapshot();
    const event = (id: string) => ({
      id,
      type: "reading.lookup.v1" as const,
      domain: "reading",
      observedAt: new Date(NOW).toISOString(),
      sourceId: "web:reading",
      receivedAt: new Date(NOW).toISOString(),
      producerId: "desktop-renderer",
      producerInstanceId: "renderer-1",
      payload: { term: id },
    });

    for (const id of ["one", "two", "three"]) {
      snapshot.recentEvents = [event(id)];
      expect(projector.project(snapshot, NOW)?.kind).toBe("event");
    }
    snapshot.recentEvents = [event("one")];
    expect(projector.project(snapshot, NOW)?.kind).toBe("event");
  });

  it("narrates semantic changes inside a generic domain focus", () => {
    const projector = createNarrationProjector({ minimumIntervalMs: 0 });
    const snapshot = emptySnapshot();
    const source = (sourceId: string, sourceTitle: string) => ({
      ownerId: "web:source-library",
      domain: "library",
      role: "primary" as const,
      attention: "focused" as const,
      updatedAt: new Date(NOW).toISOString(),
      producerId: "desktop-renderer",
      producerInstanceId: "renderer-1",
      receivedAt: new Date(NOW).toISOString(),
      surface: {
        id: "web:source-library",
        platform: "desktop" as const,
        kind: "library",
        title: "Source library",
        priority: 40,
        updatedAt: new Date(NOW).toISOString(),
        focus: {
          type: "library",
          data: { sourceId, sourceTitle, visibleResultCount: 12 },
        },
      },
    });

    snapshot.activeSource = source("reading", "Reading");
    expect(projector.project(snapshot, NOW)?.text).toBe("正在浏览 Reading");

    snapshot.activeSource = source("comics", "Comics");
    expect(projector.project(snapshot, NOW + 1)?.text).toBe("正在浏览 Comics");
  });

  it("describes normal-player repeated listening without calling it a sentence", () => {
    const projector = createNarrationProjector({ minimumIntervalMs: 0 });
    const snapshot = emptySnapshot();
    snapshot.derivedSignals = [
      {
        id: "range-signal-1",
        type: "media.range_repeated.v1",
        domain: "media",
        classification: "derived",
        startedAt: "2026-08-24T12:00:00.000Z",
        updatedAt: "2026-08-24T12:00:20.000Z",
        expiresAt: "2026-08-24T12:01:00.000Z",
        sourceEventIds: ["w1", "w2", "w3"],
        resource: { type: "podcast_episode", id: "episode-1" },
        payload: { startSec: 40, endSec: 45, count: 3, windowSeconds: 40 },
      },
    ];

    expect(projector.project(snapshot, NOW)?.text).toBe(
      "40 秒内反复回听 40 秒附近 3 次",
    );
  });

  it("narrates the selected Continue Listening episode", () => {
    const projector = createNarrationProjector({ minimumIntervalMs: 0 });
    const snapshot = emptySnapshot();
    snapshot.activeSource = {
      ownerId: "web:podcast-library",
      domain: "podcast",
      role: "primary",
      attention: "focused",
      updatedAt: new Date(NOW).toISOString(),
      producerId: "desktop-renderer",
      producerInstanceId: "renderer-1",
      receivedAt: new Date(NOW).toISOString(),
      surface: {
        id: "web:podcast-library",
        platform: "desktop",
        kind: "podcast",
        title: "Podcasts",
        priority: 40,
        updatedAt: new Date(NOW).toISOString(),
        focus: {
          type: "podcast",
          data: {
            selectedContinueItem: {
              episodeId: 17,
              episodeTitle: "The First Light",
              positionSec: 42,
            },
          },
        },
      },
    };

    expect(projector.project(snapshot, NOW)?.text).toBe(
      "继续收听《The First Light》",
    );
  });
});
