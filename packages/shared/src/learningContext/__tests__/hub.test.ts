import { describe, expect, it } from "vitest";

import { createContextHub } from "../hub";
import type {
  ContextEventV1,
  ContextProducerFrameV1,
  RegisteredLearningContextSource,
} from "../types";

const BASE_TIME = Date.parse("2026-08-24T12:00:00.000Z");

function source(
  ownerId: string,
  kind: string,
  priority = 20,
): RegisteredLearningContextSource {
  return {
    ownerId,
    domain: kind === "global_media" ? "media" : kind,
    role: kind === "route" ? "ambient" : "primary",
    attention: kind === "route" ? "visible" : "focused",
    updatedAt: new Date(BASE_TIME).toISOString(),
    surface: {
      id: ownerId,
      platform: "desktop",
      kind,
      priority,
      updatedAt: new Date(BASE_TIME).toISOString(),
      resource:
        kind === "route"
          ? undefined
          : {
              type: kind === "media" ? "podcast_episode" : "article",
              id: "r-1",
            },
      focus:
        kind === "route"
          ? { type: "route", pathname: "/reading", routeKind: "reading" }
          : undefined,
    },
  };
}

function replay(
  id: string,
  offsetMs: number,
  resourceId = "episode-1",
): ContextEventV1 {
  return {
    id,
    type: "media.segment_replayed.v1",
    domain: "media",
    observedAt: new Date(BASE_TIME + offsetMs).toISOString(),
    sourceId: "web:unified-player",
    surfaceId: "web:unified-player",
    resource: { type: "podcast_episode", id: resourceId, title: "First Light" },
    payload: {
      segmentIndex: 8,
      segmentNumber: 9,
      trigger: "keyboard",
    },
  };
}

function rewind(id: string, offsetMs: number): ContextEventV1 {
  return {
    id,
    type: "media.playback_rewound.v1",
    domain: "media",
    observedAt: new Date(BASE_TIME + offsetMs).toISOString(),
    sourceId: "web:podcast-provider",
    surfaceId: "web:podcast-provider",
    resource: {
      type: "podcast_episode",
      id: "episode-1",
      title: "First Light",
    },
    payload: {
      fromSec: 55,
      toSec: 43,
      targetBucketSec: 40,
      trigger: "skip",
    },
  };
}

function frame(input: {
  seq: number;
  producerId?: string;
  instanceId?: string;
  sources?: RegisteredLearningContextSource[];
  events?: ContextEventV1[];
  kind?: "snapshot" | "heartbeat" | "disconnect";
}): ContextProducerFrameV1 {
  const base = {
    protocolVersion: 1 as const,
    producer: {
      id: input.producerId ?? "desktop-renderer",
      instanceId: input.instanceId ?? "renderer-1",
      platform: "desktop",
    },
    seq: input.seq,
    sentAt: new Date(BASE_TIME + input.seq * 10).toISOString(),
  };
  if (input.kind === "heartbeat" || input.kind === "disconnect") {
    return { ...base, kind: input.kind };
  }
  return {
    ...base,
    kind: "snapshot",
    sources: input.sources ?? [],
    recentEvents: input.events ?? [],
  };
}

describe("Context Hub", () => {
  it("accepts a producer's first frame without inventing a sequence gap", () => {
    const hub = createContextHub();

    expect(hub.ingest(frame({ seq: 5 }), BASE_TIME)).toEqual({
      accepted: true,
      sequenceGap: undefined,
      instanceReset: undefined,
    });
    expect(hub.getSnapshot(BASE_TIME).diagnostics.sequenceGapCount).toBe(0);
  });

  it("replaces producer sources and reports sequence gaps without rejecting fresh state", () => {
    const hub = createContextHub();

    expect(
      hub.ingest(
        frame({ seq: 1, sources: [source("web:route", "route")] }),
        BASE_TIME,
      ),
    ).toMatchObject({ accepted: true });
    expect(
      hub.ingest(
        frame({ seq: 3, sources: [source("web:reading", "reading", 40)] }),
        BASE_TIME + 20,
      ),
    ).toMatchObject({ accepted: true, sequenceGap: 1 });

    const snapshot = hub.getSnapshot(BASE_TIME + 20);
    expect(snapshot.sources.map((entry) => entry.ownerId)).toEqual([
      "web:reading",
    ]);
    expect(snapshot.activeSource?.ownerId).toBe("web:reading");
    expect(snapshot.diagnostics.sequenceGapCount).toBe(1);
  });

  it("rejects duplicate and retired-instance frames", () => {
    const hub = createContextHub();
    hub.ingest(frame({ seq: 1 }), BASE_TIME);

    expect(hub.ingest(frame({ seq: 1 }), BASE_TIME + 1)).toMatchObject({
      accepted: false,
      reason: "out_of_order",
    });
    expect(
      hub.ingest(frame({ seq: 1, instanceId: "renderer-2" }), BASE_TIME + 2),
    ).toMatchObject({ accepted: true, instanceReset: true });
    expect(hub.ingest(frame({ seq: 2 }), BASE_TIME + 3)).toMatchObject({
      accepted: false,
      reason: "retired_instance",
    });
  });

  it("bounds producer identities and reports frames beyond the hard limit", () => {
    const hub = createContextHub({ maxProducers: 2 });

    expect(
      hub.ingest(frame({ seq: 1, producerId: "producer-1" }), BASE_TIME),
    ).toMatchObject({ accepted: true });
    expect(
      hub.ingest(frame({ seq: 1, producerId: "producer-2" }), BASE_TIME + 1),
    ).toMatchObject({ accepted: true });
    expect(
      hub.ingest(frame({ seq: 1, producerId: "producer-3" }), BASE_TIME + 2),
    ).toEqual({ accepted: false, reason: "producer_limit" });

    const snapshot = hub.getSnapshot(BASE_TIME + 2);
    expect(snapshot.producers).toHaveLength(2);
    expect(snapshot.diagnostics.producerLimitFrameCount).toBe(1);
    expect(snapshot.diagnostics.lastRejectionReason).toBe("producer_limit");
  });

  it("keeps only a bounded window of retired instances per producer", () => {
    const hub = createContextHub({ maxRetiredInstancesPerProducer: 2 });
    hub.ingest(frame({ seq: 1, instanceId: "renderer-1" }), BASE_TIME);
    hub.ingest(frame({ seq: 1, instanceId: "renderer-2" }), BASE_TIME + 1);
    hub.ingest(frame({ seq: 1, instanceId: "renderer-3" }), BASE_TIME + 2);
    hub.ingest(frame({ seq: 1, instanceId: "renderer-4" }), BASE_TIME + 3);

    expect(
      hub.ingest(frame({ seq: 2, instanceId: "renderer-2" }), BASE_TIME + 4),
    ).toEqual({ accepted: false, reason: "retired_instance" });
    expect(
      hub.ingest(frame({ seq: 2, instanceId: "renderer-1" }), BASE_TIME + 5),
    ).toMatchObject({ accepted: true, instanceReset: true });
  });

  it("deduplicates replay events and derives one short-lived repeated-listening signal", () => {
    const hub = createContextHub();
    hub.ingest(frame({ seq: 1, events: [replay("r1", 0)] }), BASE_TIME);
    hub.ingest(
      frame({ seq: 2, events: [replay("r2", 10_000), replay("r1", 0)] }),
      BASE_TIME + 10_000,
    );
    hub.ingest(
      frame({
        seq: 3,
        events: [replay("r3", 20_000), replay("r2", 10_000), replay("r1", 0)],
      }),
      BASE_TIME + 20_000,
    );

    const snapshot = hub.getSnapshot(BASE_TIME + 20_000);
    expect(snapshot.recentEvents).toHaveLength(3);
    expect(snapshot.derivedSignals).toHaveLength(1);
    expect(snapshot.derivedSignals[0]).toMatchObject({
      type: "media.segment_repeated.v1",
      classification: "derived",
      payload: {
        segmentIndex: 8,
        segmentNumber: 9,
        count: 3,
        windowSeconds: 40,
      },
    });

    hub.ingest(
      frame({
        seq: 4,
        events: [replay("r3", 20_000), replay("r2", 10_000), replay("r1", 0)],
      }),
      BASE_TIME + 21_000,
    );
    expect(
      hub.getSnapshot(BASE_TIME + 21_000).derivedSignals[0]?.payload.count,
    ).toBe(3);
    expect(hub.getSnapshot(BASE_TIME + 61_000).derivedSignals).toHaveLength(0);
  });

  it("derives repeated listening from normal podcast rewinds without a transcript", () => {
    const hub = createContextHub();
    hub.ingest(frame({ seq: 1, events: [rewind("w1", 0)] }), BASE_TIME);
    hub.ingest(
      frame({ seq: 2, events: [rewind("w2", 8_000)] }),
      BASE_TIME + 8_000,
    );
    hub.ingest(
      frame({ seq: 3, events: [rewind("w3", 16_000)] }),
      BASE_TIME + 16_000,
    );

    expect(hub.getSnapshot(BASE_TIME + 16_000).derivedSignals[0]).toMatchObject(
      {
        type: "media.range_repeated.v1",
        classification: "derived",
        payload: {
          startSec: 40,
          endSec: 45,
          count: 3,
          windowSeconds: 40,
        },
      },
    );
  });

  it("does not keep expired rewinds in the repeated-listening count", () => {
    const hub = createContextHub();
    hub.ingest(frame({ seq: 1, events: [rewind("w1", 0)] }), BASE_TIME);
    hub.ingest(
      frame({ seq: 2, events: [rewind("w2", 1_000)] }),
      BASE_TIME + 1_000,
    );
    hub.ingest(
      frame({ seq: 3, events: [rewind("w3", 2_000)] }),
      BASE_TIME + 2_000,
    );
    expect(hub.getSnapshot(BASE_TIME + 2_000).derivedSignals).toHaveLength(1);

    hub.ingest(
      frame({ seq: 4, events: [rewind("w4", 45_000)] }),
      BASE_TIME + 45_000,
    );
    expect(hub.getSnapshot(BASE_TIME + 45_000).derivedSignals).toHaveLength(0);
  });

  it("removes stale producer context and exposes a delayed route coverage gap", () => {
    const hub = createContextHub({
      staleAfterMs: 15_000,
      coverageGapDelayMs: 1_000,
    });
    hub.ingest(
      frame({ seq: 1, sources: [source("web:route", "route")] }),
      BASE_TIME,
    );

    expect(hub.getSnapshot(BASE_TIME + 999).coverageGap.active).toBe(false);
    expect(hub.getSnapshot(BASE_TIME + 1_000).coverageGap.active).toBe(true);

    const stale = hub.getSnapshot(BASE_TIME + 15_000);
    expect(stale.sources).toHaveLength(0);
    expect(stale.producers[0]?.health).toBe("stale");
  });

  it("keeps a journey-level source visible while reporting a missing detailed source", () => {
    const hub = createContextHub({ coverageGapDelayMs: 1_000 });
    const route = source("web:route", "route");
    const journey = source("web:product-journey", "reading");
    journey.surface.metadata = {
      contextCoverage: {
        level: "journey",
        expectedDetailSourceId: "web:reading-mode",
      },
    };
    hub.ingest(frame({ seq: 1, sources: [route, journey] }), BASE_TIME);

    const gap = hub.getSnapshot(BASE_TIME + 1_000).coverageGap;
    expect(gap).toMatchObject({
      active: true,
      kind: "missing_detail_source",
      expectedSourceId: "web:reading-mode",
    });
    expect(gap.message).toContain("web:reading-mode");

    hub.ingest(
      frame({
        seq: 2,
        sources: [route, journey, source("web:reading-mode", "reading")],
      }),
      BASE_TIME + 1_001,
    );
    expect(hub.getSnapshot(BASE_TIME + 1_001).coverageGap.active).toBe(false);
  });
});
