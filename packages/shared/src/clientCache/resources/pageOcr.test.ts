import { describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientReadCache";
import { createMemoryCacheStorage } from "../memoryStorage";
import { createCacheKey, utf8ByteLength } from "../identity";
import { CLIENT_CACHE_LIMITS } from "../policies";
import {
  pageOcrResource,
  projectPageOcrResponse,
  PAGE_OCR_LIMITS,
} from "./pageOcr";

const identity = {
  sourceId: "comic:book:0",
  pageIndex: 2,
  documentRevision: `sha256:${"a".repeat(64)}`,
};
const target = { kind: "page", id: "2", index: 2 };
function ready() {
  return {
    source_id: identity.sourceId,
    status: "ready",
    target,
    job_id: "retired-job",
    error_code: null,
    retry_eligible: false,
    result: {
      source_type: "comic",
      source_id: identity.sourceId,
      status: "ready",
      target,
      document_revision: identity.documentRevision,
      schema_version: "content-ocr-v1",
      engine_signature: "fake-content-ocr:v1",
      normalization_signature: "content-ocr-normalizer:v1",
      generated_at: "2026-09-08T00:00:00+00:00",
      image_width: 1200,
      image_height: 1800,
      coordinate_space: "original_image_pixels",
      coordinate_unit: "pixel",
      coordinate_origin: "top_left",
      geometry_backprojected: true,
      diagnostics: { latency_ms: 42, secret: "private-provider-data" },
      source_context: { path: "private-source-path", token: "private-token" },
      trigger_policy: { default: "manual_current_target" },
      regions: [
        {
          id: "r1",
          text: "Hello 世界",
          reading_order: 0,
          bbox: { x: 10, y: 20, width: 200, height: 80 },
          confidence: 0.9,
          recognition_confidence: 0.85,
          geometry_quality: "provider",
          geometry_source: "line_detector",
          words: [{ text: "duplicate" }],
        },
      ],
    },
  };
}

describe("completed page OCR resource", () => {
  it("projects only renderer data and keeps all result-version dimensions", async () => {
    const request = vi.fn(async (_path: string, _init: RequestInit) =>
      Response.json(ready()),
    );
    const resource = pageOcrResource(request, identity);
    const result = await resource.fetch({
      signal: new AbortController().signal,
      validators: {},
    });
    expect(result.status).toBe("modified");
    if (result.status !== "modified") throw new Error("Expected body");
    expect(resource.validate(result.data)).toBe(true);
    expect(resource.validateStored?.(result.data)).toBe(true);
    expect(result.data.result).toMatchObject({
      document_revision: identity.documentRevision,
      engine_signature: "fake-content-ocr:v1",
      schema_version: "content-ocr-v1",
      normalization_signature: "content-ocr-normalizer:v1",
    });
    expect(JSON.stringify(result.data)).not.toMatch(
      /private-|diagnostics|job_id|words|trigger_policy/,
    );
    expect(result.data.result?.regions?.[0]).toMatchObject({
      text: "Hello 世界",
      confidence: 0.9,
      recognition_confidence: 0.85,
    });
    expect(request.mock.calls[0]?.[0]).toContain("document_revision=sha256%3A");
    expect(createCacheKey(resource)).not.toMatch(/engine|token|locale/);
  });

  it.each([
    "source",
    "target",
    "version",
    "schema",
    "normalizer",
    "engine-path",
    "duplicate-region",
    "text",
    "regions",
    "invalid-box",
    "geometry",
    "timestamp",
  ])("rejects unsafe or incompatible %s", (kind) => {
    const input = ready();
    if (kind === "source") input.result.source_id = "comic:other:0";
    if (kind === "target") input.result.target = { ...target, id: "3" };
    if (kind === "version")
      input.result.document_revision = `sha256:${"b".repeat(64)}`;
    if (kind === "schema") input.result.schema_version = "content-ocr-v2";
    if (kind === "normalizer")
      input.result.normalization_signature = "content-ocr-normalizer:v2";
    if (kind === "engine-path")
      input.result.engine_signature = "C:/private/model";
    if (kind === "duplicate-region")
      input.result.regions.push(input.result.regions[0]!);
    if (kind === "text") input.result.regions[0]!.text = "x".repeat(65 * 1024);
    if (kind === "regions")
      input.result.regions = Array(PAGE_OCR_LIMITS.maxRegions + 1).fill(
        input.result.regions[0],
      );
    if (kind === "invalid-box") input.result.regions[0]!.bbox.width = 0;
    if (kind === "geometry")
      input.result.regions[0]!.geometry_quality = "trusted-new-kind";
    if (kind === "timestamp") input.result.generated_at = "2026-09-08T00:00:00";
    expect(() => projectPageOcrResponse(input, identity)).toThrow();
  });

  it("retains only the exact language-qualified v1 normalizer for the manifest", () => {
    const tagged = { ...identity, languageHint: "en" };
    const input = ready();
    input.result.normalization_signature = "content-ocr-normalizer:v1:lang=en";
    const projected = projectPageOcrResponse(input, tagged);
    expect(projected.result?.normalization_signature).toBe(
      input.result.normalization_signature,
    );
    expect(pageOcrResource(vi.fn(), tagged).validate(projected)).toBe(true);
    expect(() => projectPageOcrResponse(input, identity)).toThrow();
    expect(() =>
      projectPageOcrResponse(input, { ...identity, languageHint: "ja" }),
    ).toThrow();
    input.result.normalization_signature = "content-ocr-normalizer:v2:lang=en";
    expect(() => projectPageOcrResponse(input, tagged)).toThrow();
  });

  it("validates no_text and PDF with the same exact page contract", () => {
    const input = ready();
    input.status = input.result.status = "no_text";
    input.result.regions = [];
    input.source_id = input.result.source_id = "pdf:book:0";
    input.result.source_type = "pdf";
    const pdfIdentity = { ...identity, sourceId: input.source_id };
    const resource = pageOcrResource(vi.fn(), pdfIdentity);
    const data = projectPageOcrResponse(input, pdfIdentity);
    expect(resource.validate(data)).toBe(true);
    expect(resource.validateStored?.(data)).toBe(true);
    expect(() =>
      pageOcrResource(vi.fn(), {
        ...identity,
        documentRevision: "unversioned",
      }),
    ).toThrow();
  });

  it("enforces the projected UTF-8 budget independently of text and region counts", () => {
    const input = ready();
    const region = input.result.regions[0]!;
    input.result.regions = Array.from(
      { length: PAGE_OCR_LIMITS.maxRegions },
      (_, i) => ({
        ...region,
        id: `r${i}`,
        text: "語".repeat(64),
      }),
    );
    expect(() => projectPageOcrResponse(input, identity)).toThrow();
  });

  it("retains completed data for an outage, but honors a later no-store result", async () => {
    const storage = createMemoryCacheStorage();
    const cache = new ClientReadCache(storage);
    cache.setScope("alice");
    await cache.read(
      pageOcrResource(async () => Response.json(ready()), identity),
    );
    const outage = await cache.read(
      pageOcrResource(
        async () => new Response(null, { status: 503 }),
        identity,
      ),
      { force: true },
    );
    expect(outage).toMatchObject({
      source: "disk",
      refreshFailed: true,
      data: { status: "ready" },
    });
    expect((await storage.usage()).entries).toBe(1);
    await cache.read(
      pageOcrResource(
        async () =>
          Response.json(ready(), {
            headers: { "Cache-Control": "private, no-store" },
          }),
        identity,
      ),
      { force: true },
    );
    expect((await storage.usage()).entries).toBe(0);
    cache.dispose();
  });

  it("an A→B→A account transition cannot publish or persist the old OCR response", async () => {
    const storage = createMemoryCacheStorage();
    const cache = new ClientReadCache(storage);
    cache.setScope("alice");
    let finish!: (response: Response) => void;
    const request = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const pending = cache.read(pageOcrResource(request, identity));
    const rejected = expect(pending).rejects.toMatchObject({
      code: "obsolete",
    });
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    cache.setScope("bob");
    cache.setScope("alice");
    finish(Response.json(ready()));
    await rejected;
    expect((await storage.usage()).entries).toBe(0);
    cache.dispose();
  });

  it("restores a restart cache before a held refresh, then replaces the latest engine result", async () => {
    const storage = createMemoryCacheStorage();
    let now = 1000;
    let cache = new ClientReadCache(storage, { now: () => now });
    cache.setScope("alice");
    await cache.read(
      pageOcrResource(async () => Response.json(ready()), identity),
    );
    cache.dispose();
    now += CLIENT_CACHE_LIMITS.domains["ocr-result"].freshMs;
    cache = new ClientReadCache(storage, { now: () => now });
    cache.setScope("alice");
    let finish!: (response: Response) => void;
    const request = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const onCached = vi.fn();
    const pending = cache.read(pageOcrResource(request, identity), {
      onCached,
    });
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    expect(onCached).toHaveBeenCalledWith(
      expect.objectContaining({ source: "disk", stale: true }),
    );
    const next = ready();
    next.result.engine_signature = "paddleocr-vl-1.6:official-api";
    finish(Response.json(next));
    expect((await pending).data.result?.engine_signature).toBe(
      next.result.engine_signature,
    );
    expect((await storage.usage()).entries).toBe(1);
    cache.dispose();
  });

  it.each(["missing", "queued", "scanning", "failed", "unavailable"])(
    "returns live %s but removes any older persisted completion",
    async (status) => {
      const storage = createMemoryCacheStorage();
      const cache = new ClientReadCache(storage);
      cache.setScope("alice");
      await cache.read(
        pageOcrResource(async () => Response.json(ready()), identity),
      );
      const resource = pageOcrResource(
        async () =>
          Response.json({
            source_id: identity.sourceId,
            target,
            status,
            job_id: "live-job",
          }),
        identity,
      );
      const result = await cache.read(resource, { force: true });
      expect(result.data).toMatchObject({ status, job_id: "live-job" });
      expect(resource.validateStored?.(result.data)).toBe(false);
      expect((await storage.usage()).entries).toBe(0);
      cache.dispose();
    },
  );

  it("does not restore an injected transient row or its validators", async () => {
    const storage = createMemoryCacheStorage();
    const payload = JSON.stringify({
      source_id: identity.sourceId,
      target,
      status: "queued",
      job_id: "old-job",
    });
    const request = vi.fn(async () => Response.json(ready()));
    const resource = pageOcrResource(request, identity);
    const now = 1000;
    await storage.commit(
      {
        schema: 1,
        scope: "alice",
        key: createCacheKey(resource),
        domain: resource.domain,
        representation: resource.representation,
        payload,
        bytes: utf8ByteLength(payload),
        validatedAt: now,
        accessedAt: now,
        retainUntil: now + 1000,
        etag: '"transient"',
      },
      0,
      CLIENT_CACHE_LIMITS,
      now,
    );
    const cache = new ClientReadCache(storage, { now: () => now });
    cache.setScope("alice");
    const onCached = vi.fn();
    expect((await cache.read(resource, { onCached })).data.status).toBe(
      "ready",
    );
    expect(onCached).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ headers: {} }),
    );
    cache.dispose();
  });

  it.each([403, 409])(
    "withdraws cached data on %i, never reports an outage fallback",
    async (status) => {
      const storage = createMemoryCacheStorage();
      const cache = new ClientReadCache(storage);
      cache.setScope("alice");
      await cache.read(
        pageOcrResource(async () => Response.json(ready()), identity),
      );
      const invalidate = vi.spyOn(storage, "invalidate");
      await expect(
        cache.read(
          pageOcrResource(async () => new Response(null, { status }), identity),
          { force: true },
        ),
      ).rejects.toMatchObject({
        code: status === 403 ? "forbidden" : "revision-changed",
      });
      expect(invalidate).toHaveBeenCalledWith(
        "alice",
        ["ocr-result", "visual-content"],
        status === 403 ? "forbidden" : "revision-changed",
      );
      expect((await storage.usage()).entries).toBe(0);
      cache.dispose();
    },
  );
});
