import { afterEach, expect, it, vi } from "vitest";
import { deferMediaStorage } from "./deferredMediaStorage";
import type { MediaInvalidation, MediaStorage } from "./types";

afterEach(() => vi.useRealTimers());
it("does not open on subscription, attaches after recovery, and releases native listeners", async () => {
  vi.useFakeTimers();
  let send!: (change: MediaInvalidation) => void;
  const unsubscribe = vi.fn();
  const storage = {
    usage: async () => ({ entries: 0, bytes: 0 }),
    subscribe: vi.fn((listener: typeof send) => {
      send = listener;
      return unsubscribe;
    }),
  } as unknown as MediaStorage;
  const open = vi
    .fn<() => Promise<MediaStorage>>()
    .mockRejectedValueOnce(new Error("native unavailable"))
    .mockResolvedValue(storage);
  const deferred = deferMediaStorage(open);
  const listener = vi.fn();
  const stop = deferred.subscribe!(listener);
  expect(open).not.toHaveBeenCalled();
  await expect(deferred.usage()).rejects.toThrow();
  await expect(deferred.usage()).rejects.toThrow();
  expect(open).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(30_001);
  await deferred.usage();
  send({ scope: "alice", key: "a".repeat(64), reason: "forbidden" });
  expect(listener).toHaveBeenCalledExactlyOnceWith({
    scope: "alice",
    key: "a".repeat(64),
    reason: "forbidden",
  });
  stop();
  expect(unsubscribe).toHaveBeenCalledOnce();
  const again = deferred.subscribe!(listener);
  expect(storage.subscribe).toHaveBeenCalledTimes(2);
  expect(open).toHaveBeenCalledTimes(2);
  again();
});
