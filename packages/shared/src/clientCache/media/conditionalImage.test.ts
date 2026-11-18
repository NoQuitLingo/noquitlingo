import { afterEach, expect, it, vi } from "vitest";
import { fetchConditionalImage } from "./conditionalImage";
import { MEDIA_CACHE_LIMITS, PAGE_IMAGE_CACHE_LIMITS } from "./types";
import {
  createMediaDescriptor,
  isMediaFileId,
  isOwnedMediaFileId,
  sniffCachedImage,
} from "./validation";

afterEach(() => vi.useRealTimers());
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
it("accepts a bounded full page without enlarging the cover limit, and cancels oversized page streams", async () => {
  const page = new Uint8Array(MEDIA_CACHE_LIMITS.maxEntryBytes + 1);
  page.set(png);
  expect(sniffCachedImage(page)).toBeNull();
  const received = await fetchConditionalImage({
    request: async () => new Response(page),
    signal: new AbortController().signal,
    validators: {},
    limits: PAGE_IMAGE_CACHE_LIMITS,
  });
  expect(received.status).toBe("modified");
  if (received.status === "modified")
    expect(received.bytes.byteLength).toBe(page.byteLength);
  const cancel = vi.fn();
  await expect(
    fetchConditionalImage({
      request: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                new Uint8Array(PAGE_IMAGE_CACHE_LIMITS.maxEntryBytes + 1),
              );
            },
            cancel,
          }),
        ),
      signal: new AbortController().signal,
      validators: {},
      limits: PAGE_IMAGE_CACHE_LIMITS,
    }),
  ).rejects.toMatchObject({ code: "invalid-response" });
  expect(cancel).toHaveBeenCalledOnce();
});
const read = (response: Response) =>
  fetchConditionalImage({
    request: async () => response,
    signal: new AbortController().signal,
    validators: {},
  });

it("normalizes only backend credential fallbacks and preserves variants, version and CDN identity", () => {
  const a = createMediaDescriptor(
    "http://127.0.0.1:1234/api/content/asset/epub/id/cover.jpg?access_token=secret&local_profile=alice&size=thumb",
    "http://127.0.0.1:1234",
    1,
  );
  const b = createMediaDescriptor(
    "http://127.0.0.1:4567/api/content/asset/epub/id/cover.jpg?size=thumb&access_token=rotated&local_profile=alice",
    "http://127.0.0.1:4567",
    1,
  );
  expect(a).toBe(b);
  expect(a).not.toMatch(/secret|rotated|alice|127\.0\.0\.1/);
  expect(a).not.toBe(
    createMediaDescriptor(
      "/api/content/asset/epub/id/cover.jpg?size=thumb",
      "https://backend.test",
      2,
    ),
  );
  expect(
    createMediaDescriptor(
      "https://cdn.test/x?token=secret",
      "https://backend.test",
    ),
  ).toBeNull();
  expect(
    createMediaDescriptor(
      "/api/podcast/discovery-artwork?token=secret",
      "https://backend.test",
    ),
  ).toBeNull();
  expect(
    createMediaDescriptor(
      "https://cdn.test/x?X-Amz-Signature=secret",
      "https://backend.test",
    ),
  ).toBeNull();
  expect(
    createMediaDescriptor(
      "https://cdn.test/x?size=thumb",
      "https://backend.test",
    ),
  ).toContain("cdn.test");
  expect(
    createMediaDescriptor(
      "https://backend.test/prefix/api/podcast/feed/1/artwork?token=secret",
      "https://backend.test/prefix",
    ),
  ).not.toContain("secret");
  const audiobookCover = createMediaDescriptor(
    "https://backend.test/prefix/api/content/audiobook/books/rss-book/cover?token=secret",
    "https://backend.test/prefix",
  );
  expect(audiobookCover).not.toBeNull();
  expect(audiobookCover).not.toContain("secret");
  for (const uri of [
    "file:///secret",
    "data:image/png;base64,aaa",
    "https://alice:secret@test/x",
  ])
    expect(createMediaDescriptor(uri, "https://backend.test")).toBeNull();
});

it("accepts small raster signatures, never JSON/HTML/SVG or unsafe filenames", () => {
  expect(sniffCachedImage(png)).toBe("image/png");
  for (const value of [
    '{"detail":"Not authenticated"}',
    "<svg><script>bad</script></svg>",
    "<html>Gateway failure</html>",
  ])
    expect(sniffCachedImage(new TextEncoder().encode(value))).toBeNull();
  expect(isMediaFileId(`${"a".repeat(32)}.image`)).toBe(true);
  expect(isMediaFileId(`${"a".repeat(32)}.image.tmp`)).toBe(false);
  expect(isOwnedMediaFileId(`${"a".repeat(32)}.image.tmp`)).toBe(true);
  for (const path of [
    "../secret",
    "C:\\secret",
    "a.image",
    `${"a".repeat(32)}.image/../secret`,
  ])
    expect(isOwnedMediaFileId(path)).toBe(false);
});

it("recognizes the actual query-form content asset URL without persisting auth or sidecar identity", () => {
  const descriptor = createMediaDescriptor(
    "/api/content/asset?source_id=epub%3Abook&path=cover.png&document_revision=rev1&access_token=secret&local_profile_id=alice&_auth=1",
    "http://127.0.0.1:1234",
  );
  expect(descriptor).not.toBeNull();
  expect(descriptor).not.toMatch(/secret|alice|_auth|1234/);
  expect(descriptor).toContain("document_revision=rev1");
  expect(descriptor).toBe(
    createMediaDescriptor(
      "/api/content/asset?path=cover.png&source_id=epub%3Abook&document_revision=rev1&token=new&local_profile_id=alice",
      "http://127.0.0.1:4567",
    ),
  );
  expect(
    createMediaDescriptor(
      "/api/content/asset-signed?token=secret",
      "https://backend.test",
    ),
  ).toBeNull();
  expect(
    createMediaDescriptor(
      "https://cdn.test/api/content/asset?token=secret",
      "https://backend.test",
    ),
  ).toBeNull();
});

it("revalidates the HTTP cache explicitly and handles 304 without reading bytes", async () => {
  const request = vi.fn(
    async () =>
      new Response(null, { status: 304, headers: { ETag: '"next"' } }),
  );
  const result = await fetchConditionalImage({
    request,
    signal: new AbortController().signal,
    validators: { etag: '"old"', lastModified: "yesterday" },
  });
  expect(result).toMatchObject({ status: "not-modified", etag: '"next"' });
  expect(request.mock.calls[0]).toEqual([
    {
      signal: expect.any(AbortSignal),
      cache: "no-store",
      headers: { Accept: expect.any(String), "If-None-Match": '"old"' },
    },
  ]);
});

it("keeps validated image bytes and no-store policy separate", async () => {
  await expect(
    read(
      new Response(png, {
        headers: {
          "Content-Type": "image/png",
          "Cache-Control": "private, no-store",
        },
      }),
    ),
  ).resolves.toMatchObject({
    status: "modified",
    mime: "image/png",
    bytes: png,
    cacheable: false,
  });
  await expect(
    read(new Response(png, { headers: { "Content-Type": "text/html" } })),
  ).rejects.toMatchObject({ code: "invalid-response" });
});

it.each([
  [401, "unauthorized"],
  [403, "forbidden"],
  [404, "not-found"],
  [410, "not-found"],
  [503, "unavailable"],
  [206, "invalid-response"],
])("does not cache HTTP %s bodies", async (status, code) => {
  await expect(
    read(new Response("not an image", { status: Number(status) })),
  ).rejects.toMatchObject({ code });
});

it("cancels oversized streams even with missing Content-Length", async () => {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(MEDIA_CACHE_LIMITS.maxEntryBytes + 1));
    },
    cancel,
  });
  await expect(read(new Response(body))).rejects.toMatchObject({
    code: "invalid-response",
  });
  expect(cancel).toHaveBeenCalledOnce();
});

it("bounds a stalled image body and cancels its reader", async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  const response = new Response(new ReadableStream({ cancel }));
  const assertion = expect(read(response)).rejects.toMatchObject({
    code: "unavailable",
  });
  await vi.advanceTimersByTimeAsync(15_000);
  await assertion;
  expect(cancel).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
