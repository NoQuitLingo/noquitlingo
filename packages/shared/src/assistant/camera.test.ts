import { expect, it, vi } from "vitest";
import { CameraCapture, CameraSlot } from "./camera";

it("requests a fresh opening immediately when eligible, but still throttles and compares follow-ups", async () => {
  vi.useFakeTimers();
  const slot = new CameraSlot();
  const events: string[] = [];
  const ids: string[] = [];
  const capture = new CameraCapture(
    { max_edge: 640, max_bytes: 98304, min_interval_ms: 1000 },
    slot,
    {
      available: () => true,
      writable: () => true,
      start: () => true,
      frame: (id) => {
        ids.push(id);
        events.push("send");
        return true;
      },
      failed: () => events.push("failed"),
    },
  );
  function acceptLatest() {
    const id = ids[ids.length - 1];
    capture.acknowledge(id, "accepted");
    slot.receipt(id);
  }
  try {
    capture.attach(
      async () => {
        events.push("request");
        return {
          capturedAt: performance.now(),
          width: 480,
          height: 640,
          jpeg: () => "jpeg",
          thumbnail: () => {
            events.push("compare");
            return new Uint8Array(16 * 12 * 4);
          },
        };
      },
      { startOnProviderEdge: true },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(events.splice(0)).toEqual(["request", "compare", "send"]);
    acceptLatest();
    await vi.advanceTimersByTimeAsync(1000);

    capture.setSpeaking(true);
    expect(events).toEqual(["request"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(events.splice(0)).toEqual(["request", "send", "compare"]);
    acceptLatest();
    await vi.advanceTimersByTimeAsync(999);
    expect(events).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(events).toEqual(["request", "compare"]);
  } finally {
    capture.release();
    slot.disconnect();
    vi.useRealTimers();
  }
});
