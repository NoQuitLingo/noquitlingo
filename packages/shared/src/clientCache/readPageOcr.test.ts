import { afterEach, expect, it, vi } from "vitest";
import { readPageOcr } from "./readPageOcr";
import { ClientReadCache } from "./clientReadCache";
import { createMemoryCacheStorage } from "./memoryStorage";
import { CLIENT_CACHE_LIMITS } from "./policies";

afterEach(() => vi.useRealTimers());

const identity = {
  sourceId: "comic:book:0",
  pageIndex: 0,
  documentRevision: `sha256:${"a".repeat(64)}`,
};
const target = { kind: "page", id: "0", index: 0 };
const completed = {
  source_id: identity.sourceId,
  target,
  status: "no_text",
  result: {
    source_type: "comic",
    source_id: identity.sourceId,
    target,
    status: "no_text",
    document_revision: identity.documentRevision,
    schema_version: "content-ocr-v1",
    engine_signature: "fake-content-ocr:v1",
    normalization_signature: "content-ocr-normalizer:v1",
    generated_at: "2026-09-08T00:00:00Z",
    image_width: 100,
    image_height: 100,
    coordinate_space: "original_image_pixels",
    coordinate_unit: "pixel",
    coordinate_origin: "top_left",
    geometry_backprojected: true,
    regions: [],
  },
};
it("can display an old completion during an outage without declaring the live job finished", async () => {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("alice");
  const onLive = vi.fn();
  await readPageOcr(cache, async () => Response.json(completed), identity, {
    onLive,
  });
  expect(onLive).toHaveBeenCalledOnce();
  onLive.mockClear();
  const onCached = vi.fn();
  const response = await readPageOcr(
    cache,
    async () => new Response(null, { status: 503 }),
    identity,
    { onLive, onCached },
  );
  expect(response.status).toBe("no_text");
  expect(onCached).toHaveBeenCalledOnce();
  expect(onLive).not.toHaveBeenCalled();
  cache.dispose();
});
it.each([401, 403, 404, 409, 502])(
  "retains the reader's safe %i error boundary",
  async (status) => {
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope("alice");
    await expect(
      readPageOcr(
        cache,
        async () => new Response("private provider error", { status }),
        identity,
      ),
    ).rejects.toMatchObject({ status, message: "OCR result unavailable" });
    cache.dispose();
  },
);
it("maps account retirement to cancellation, without attempting HTTP", async () => {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  const request = vi.fn();
  await expect(readPageOcr(cache, request, identity)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(request).not.toHaveBeenCalled();
  cache.dispose();
});

it("withdraws a displayed result at its original age despite a failed refresh", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-08T00:00:00Z"));
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("alice");
  await readPageOcr(cache, async () => Response.json(completed), identity);
  const displayMs = CLIENT_CACHE_LIMITS.domains["ocr-result"].displayMs;
  await vi.advanceTimersByTimeAsync(displayMs - 1000);
  const controller = new AbortController();
  const onExpired = vi.fn();
  await readPageOcr(
    cache,
    async () => new Response(null, { status: 503 }),
    identity,
    { signal: controller.signal, onExpired },
  );
  await vi.advanceTimersByTimeAsync(999);
  expect(onExpired).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(onExpired).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  controller.abort();
  cache.dispose();
});

it("retires the display-age timer when the owning reader leaves", async () => {
  vi.useFakeTimers();
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("alice");
  const controller = new AbortController();
  const onExpired = vi.fn();
  await readPageOcr(cache, async () => Response.json(completed), identity, {
    signal: controller.signal,
    onExpired,
  });
  expect(vi.getTimerCount()).toBe(1);
  controller.abort();
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(
    CLIENT_CACHE_LIMITS.domains["ocr-result"].displayMs,
  );
  expect(onExpired).not.toHaveBeenCalled();
  cache.dispose();
});
