import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ContextProducerFrameV1,
  LearningContextTransportSnapshot,
} from "@lumoralingo/shared";
import { createDesktopContextPublisher } from "./desktopContextPublisher";

function projection(
  revision: number,
  eventId?: string,
): LearningContextTransportSnapshot {
  return {
    revision,
    sources: [],
    recentEvents: eventId
      ? [
          {
            id: eventId,
            type: "reading.lookup.v1",
            domain: "reading",
            observedAt: "2026-08-24T12:00:00.000Z",
            sourceId: "web:reading",
          },
        ]
      : [],
    diagnostics: {
      droppedFieldCount: 0,
      approximateJsonSize: 100,
      lastUpdateReason: eventId ? "event.emit" : "source.upsert",
    },
  };
}

describe("Desktop Context Publisher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-24T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stays idle while capture is disabled, then snapshots, coalesces state, and flushes events", async () => {
    let captureEnabled = false;
    let currentProjection = projection(0);
    let captureListener: ((enabled: boolean) => void) | undefined;
    let storeListener: (() => void) | undefined;
    const frames: ContextProducerFrameV1[] = [];

    const publisher = createDesktopContextPublisher({
      api: {
        getContextCaptureEnabled: async () => captureEnabled,
        publishContextFrame: (frame) => frames.push(frame),
        subscribeContextCaptureEnabled: (listener) => {
          captureListener = listener;
          return () => {
            captureListener = undefined;
          };
        },
      },
      getProjection: () => currentProjection,
      subscribeStore: (listener) => {
        storeListener = listener;
        return () => {
          storeListener = undefined;
        };
      },
      createInstanceId: () => "renderer-instance-1",
    });

    await publisher.start();
    expect(frames).toEqual([]);

    captureEnabled = true;
    captureListener?.(true);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      kind: "snapshot",
      seq: 1,
      producer: {
        id: "desktop-renderer",
        instanceId: "renderer-instance-1",
        platform: "desktop",
      },
    });

    currentProjection = projection(1);
    storeListener?.();
    currentProjection = projection(2);
    storeListener?.();
    expect(frames).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(249);
    expect(frames).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(frames).toHaveLength(2);
    expect(frames[1]).toMatchObject({ kind: "snapshot", seq: 2 });

    currentProjection = projection(3, "lookup-1");
    storeListener?.();
    expect(frames).toHaveLength(3);
    expect(frames[2]).toMatchObject({
      kind: "snapshot",
      seq: 3,
      recentEvents: [{ id: "lookup-1" }],
    });

    await vi.advanceTimersByTimeAsync(5_000);
    expect(frames.at(-1)).toMatchObject({ kind: "heartbeat", seq: 4 });

    captureListener?.(false);
    expect(frames.at(-1)).toMatchObject({ kind: "disconnect", seq: 5 });
    publisher.stop();
  });
});
