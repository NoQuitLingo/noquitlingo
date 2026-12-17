import { afterEach, expect, it, vi } from "vitest";
import { nextCameraFrame } from "./nextCameraFrame";

function camera() {
  vi.useFakeTimers();
  let callback: VideoFrameRequestCallback | undefined;
  const video = {
    requestVideoFrameCallback(fn: VideoFrameRequestCallback) {
      callback = fn;
      return 1;
    },
    cancelVideoFrameCallback() {
      callback = undefined;
    },
  };
  const owner = new AbortController();
  return {
    start: () => nextCameraFrame(video, owner.signal, () => true),
    present(captureTime?: number) {
      const pending = callback;
      callback = undefined;
      pending?.(performance.now(), {
        captureTime,
      } as VideoFrameCallbackMetadata);
    },
    stop: () => owner.abort(),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

it("skips buffered frames even if they are presented after the speech request", async () => {
  const preview = camera();
  vi.advanceTimersByTime(100);
  const next = preview.start();
  vi.advanceTimersByTime(45);
  preview.present(90);
  preview.present(100);
  preview.present(130);
  await expect(next).resolves.toBe(130);
});

it("never substitutes paint time or the cached preview for a missing capture time", async () => {
  const preview = camera();
  const next = preview.start();
  preview.present();
  await expect(next).rejects.toThrow("fresh_frame_unavailable");
});

it("does not extend the deadline while discarding incompatible timestamps", async () => {
  const preview = camera();
  const next = preview.start();
  vi.advanceTimersByTime(950);
  preview.present(1200);
  vi.advanceTimersByTime(50);
  await expect(next).rejects.toThrow("fresh_frame_unavailable");
});

it("releases an outstanding request when camera sharing is stopped", async () => {
  const preview = camera();
  const next = preview.start();
  preview.stop();
  await expect(next).resolves.toBeNull();
});
