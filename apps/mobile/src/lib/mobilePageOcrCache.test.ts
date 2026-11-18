import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";

const fixture = vi.hoisted(() => ({
  transport: vi.fn(),
  cache: undefined as unknown,
}));
vi.mock("expo/fetch", () => ({ fetch: fixture.transport }));
vi.mock("./mobileClientCache", () => ({
  getMobileClientCache: () => fixture.cache,
}));
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<object>()),
  authService: {
    authFetch: async (
      path: string,
      init: RequestInit,
      transport: typeof fetch,
    ) => {
      const headers = new Headers(init.headers);
      headers.set("Authorization", "Bearer test-only");
      return transport(path, { ...init, headers });
    },
  },
}));
import { readMobilePageOcr } from "./mobilePageOcrCache";

const source = "comic:mobile-stream:0";
const revision = `sha256:${"a".repeat(64)}`;
const target = { kind: "page", id: "0", index: 0 };
const completed = {
  source_id: source,
  target,
  status: "no_text",
  result: {
    source_type: "comic",
    source_id: source,
    target,
    status: "no_text",
    document_revision: revision,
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
let cache: ClientReadCache;
beforeEach(() => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("alice");
  fixture.cache = cache;
  fixture.transport.mockReset();
});
afterEach(() => cache.dispose());

it("uses authenticated Expo streaming and restores completion before a held native refresh", async () => {
  fixture.transport.mockResolvedValueOnce(Response.json(completed));
  await readMobilePageOcr(source, 0, revision);
  const [path, init] = fixture.transport.mock.calls[0];
  expect(path).toContain("document_revision=");
  expect(init.headers.get("Authorization")).toBe("Bearer test-only");
  let release!: (value: Response) => void;
  fixture.transport.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const onCached = vi.fn();
  const onLive = vi.fn();
  const refresh = readMobilePageOcr(source, 0, revision, { onCached, onLive });
  await vi.waitFor(() => expect(onCached).toHaveBeenCalledOnce());
  expect(onCached.mock.calls[0][0].status).toBe("no_text");
  expect(fixture.transport.mock.calls[1][1]).not.toHaveProperty("onCached");
  expect(fixture.transport.mock.calls[1][1]).not.toHaveProperty("onLive");
  release(new Response(null, { status: 503 }));
  await expect(refresh).resolves.toMatchObject({ status: "no_text" });
  expect(onLive).not.toHaveBeenCalled();
});

it("cancels an oversized native stream even if Content-Length lies", async () => {
  const cancel = vi.fn();
  fixture.transport.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        pull(controller) {
          controller.enqueue(new Uint8Array(3 * 1024 * 1024));
        },
        cancel,
      }),
      { headers: { "Content-Length": "1" } },
    ),
  );
  await expect(readMobilePageOcr(source, 0, revision)).rejects.toMatchObject({
    status: 502,
  });
  expect(cancel).toHaveBeenCalledOnce();
  expect(await cache.usage("alice")).toMatchObject({ entries: 0 });
});
