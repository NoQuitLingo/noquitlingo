import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WarmMediaLeases } from "./warmMediaLeases";
import { MediaReadCache, type MediaReadResult } from "./mediaReadCache";
import { MEDIA_CACHE_LIMITS, type MediaStorage } from "./types";

const image = (uri = "blob:cover", bytes = 12, age = 0): MediaReadResult => ({
  file: { uri, bytes, release: vi.fn() },
  updatedAt: Date.now() - age,
  source: "disk",
  refreshFailed: false,
});
let warm: WarmMediaLeases;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000_000);
  warm = new WarmMediaLeases(MEDIA_CACHE_LIMITS.displayMs);
});
afterEach(() => {
  warm.clear();
  vi.useRealTimers();
});

it("retains one local lease across navigation and releases it only after all owners finish", () => {
  const input = image();
  const first = warm.remember("cover", "a", input);
  first.file!.release();
  expect(input.file!.release).not.toHaveBeenCalled();
  const second = warm.acquire("cover")!;
  const third = warm.acquire("cover")!;
  warm.clear();
  expect(warm.peek("cover")).toBeUndefined();
  second.file!.release();
  second.file!.release();
  expect(input.file!.release).not.toHaveBeenCalled();
  third.file!.release();
  expect(input.file!.release).toHaveBeenCalledOnce();
});

it("keeps the same object URL when disk returns another lease for the same validation", () => {
  const input = image();
  warm.remember("cover", "a", input).file!.release();
  const duplicate = image("blob:another-allocation");
  const next = warm.remember("cover", "a", duplicate);
  expect(next.file!.uri).toBe("blob:cover");
  expect(duplicate.file!.release).toHaveBeenCalledOnce();
  next.file!.release();
  warm.clear();
  expect(input.file!.release).toHaveBeenCalledOnce();
});

it("does not retain online-only fallback images or extend the validation deadline", async () => {
  const old = image("blob:old", 12, MEDIA_CACHE_LIMITS.displayMs - 10);
  warm.remember("old", "a", old).file!.release();
  await vi.advanceTimersByTimeAsync(9);
  warm.acquire("old")!.file!.release();
  await vi.advanceTimersByTimeAsync(1);
  expect(warm.peek("old")).toBeUndefined();
  expect(old.file!.release).toHaveBeenCalledOnce();
  const live = { ...image(), file: null };
  expect(warm.remember("live", "b", live)).toBe(live);
  expect(warm.peek("live")).toBeUndefined();
});

it("bounds idle retention even for fresh images", async () => {
  const input = image();
  warm.remember("cover", "a", input).file!.release();
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(warm.peek("cover")).toBeUndefined();
  expect(input.file!.release).toHaveBeenCalledOnce();
});

it("bounds entries and bytes without revoking a mounted image on eviction", () => {
  const input = image();
  const visible = warm.remember("cover", "a", input);
  for (let i = 0; i < 64; i++)
    warm.remember(`cover-${i}`, `${i}`, image()).file!.release();
  expect(warm.peek("cover")).toBeUndefined();
  expect(input.file!.release).not.toHaveBeenCalled();
  visible.file!.release();
  expect(input.file!.release).toHaveBeenCalledOnce();
  warm.clear();
  const large = image("blob:large", 8 * 1024 * 1024);
  warm.remember("large", "a", large).file!.release();
  warm
    .remember("second", "b", image("blob:2", 8 * 1024 * 1024))
    .file!.release();
  warm.remember("third", "c", image()).file!.release();
  expect(warm.peek("large")).toBeUndefined();
  expect(large.file!.release).toHaveBeenCalledOnce();
});

it("shares one in-flight preparation without admitting another descriptor", async () => {
  let finish!: () => void;
  const work = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  const first = warm.prepare("cover", work);
  expect(warm.prepare("cover", work)).toBe(first);
  expect(warm.pending("cover")).toBe(first);
  const unrelated = vi.fn(async () => undefined);
  await warm.prepare("another", unrelated);
  expect(unrelated).not.toHaveBeenCalled();
  expect(warm.pending("another")).toBeUndefined();
  expect(work).toHaveBeenCalledOnce();
  finish();
  await first;
  expect(warm.pending("cover")).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it("bounds a stalled preparation without extending its lifetime for joiners", async () => {
  let signal!: AbortSignal;
  const pending = warm.prepare("cover", (owned) => {
    signal = owned;
    return new Promise<void>(() => undefined);
  });
  await vi.advanceTimersByTimeAsync(1_500);
  expect(warm.pending("cover")).toBe(pending);
  await vi.advanceTimersByTimeAsync(500);
  await pending;
  expect(signal.aborted).toBe(true);
  expect(warm.pending("cover")).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["scope", "clear", "peer", "denied", "revision", "dispose"])(
  "the actual cache retires detached warm covers on %s",
  async (event) => {
    const cache = new MediaReadCache({
      invalidate: async () => undefined,
    } as unknown as MediaStorage);
    cache.setScope("alice");
    const input = image();
    cache.warm.remember("cover", "a", input).file!.release();
    cache.acceptInvalidation("bob");
    cache.acceptInvalidation("alice", undefined, "b");
    expect(cache.warm.peek("cover")).toBeDefined();
    let signal!: AbortSignal;
    const pending = cache.warm.prepare("preparing", (owned) => {
      signal = owned;
      return new Promise<void>(() => undefined);
    });
    await Promise.resolve();
    if (event === "scope") {
      cache.setScope("bob");
      cache.setScope("alice");
    } else if (event === "clear") await cache.invalidateScope("alice");
    else if (event === "peer") cache.acceptInvalidation("alice");
    else if (event === "denied")
      cache.acceptInvalidation("alice", "forbidden", "a");
    else if (event === "revision")
      cache.acceptInvalidation("alice", "revision-changed", "a");
    else cache.dispose();
    expect(cache.warm.peek("cover")).toBeUndefined();
    expect(input.file!.release).toHaveBeenCalledOnce();
    expect(signal.aborted).toBe(true);
    expect(cache.warm.pending("preparing")).toBeUndefined();
    await pending;
    cache.dispose();
    expect(vi.getTimerCount()).toBe(0);
  },
);
