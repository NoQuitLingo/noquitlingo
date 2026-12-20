// @vitest-environment jsdom
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createCacheScope } from "../clientCache/identity";
const alice = createCacheScope("https://backend.test", "alice");
import {
  pdfManifestResource,
  projectPdfManifest,
} from "../clientCache/resources/pdfManifest";
import { createClientReadQueryClient } from "./clientReadQueryLifecycle";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { usePdfReadModel } from "./usePdfReadModel";
import { createPageProgressStore } from "../utils/pageProgressStore";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
import { retainedManifestHeaders } from "./testing/retainedManifest";
let local: Awaited<ReturnType<typeof createHookLocalDataFixture>>;
let bookmarks = new Map<string, string>();
const progressStore = createPageProgressStore({
  getItem: (key) => bookmarks.get(key) ?? null,
  setItem: (key, raw) => {
    bookmarks.set(key, raw);
  },
  keys: () => [...bookmarks.keys()],
});

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const sourceId = "pdf:book:0";
const revisionA = `sha256:${"a".repeat(64)}`;
const revisionB = `sha256:${"b".repeat(64)}`;
let revision: string;
const bundle = () => ({
  id: sourceId,
  source_type: "pdf",
  title: "Saved PDF",
  metadata: {
    document_revision: revision,
    document_asset_path: "document",
    page_count: 2,
    page_refs: [0, 1].map((index) => ({
      index,
      asset_path: `pages/${index}`,
      thumbnail_asset_path: `page-thumbnails/v1/${index}`,
      width: 600,
      height: 800,
      locator: "private/path",
    })),
    pdf_load_policy: {
      version: 1,
      mode: "verified_flat_direct",
      page_count: 2,
    },
    filename: "private/path.pdf",
    capabilities: { ocr: { provider: "private", available: true } },
    progress: { anchor: { index: 1 } },
  },
  annotations: ["private"],
  blocks: [{ type: "image" }],
});
let storage: ReturnType<typeof createMemoryCacheStorage>;
let cache: ClientReadCache;
let queries: ReturnType<typeof createClientReadQueryClient>;
let view: ReactTestRenderer | undefined;
let request: ReturnType<typeof vi.fn<NavigationRequest>>;
let model: ReturnType<typeof usePdfReadModel>;
function Harness() {
  model = usePdfReadModel({
    cache,
    request,
    progressStore,
    sourceId,
    locale: "en-US",
    queryClient: queries.client,
  });
  return null;
}
async function flush() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
async function mount() {
  await act(async () => {
    view = create(<Harness />);
  });
  await flush();
}
async function unmount() {
  await act(async () => view?.unmount());
  view = undefined;
}
const response = (path: string) =>
  Response.json(
    path.startsWith("/api/content/local-manifest")
      ? bundle()
      : {
          source_id: sourceId,
          source_type: "pdf",
          document_revision: revision,
          progress_version: "1".repeat(64),
          anchor: { kind: "page", index: 1 },
        },
    path.startsWith("/api/content/local-manifest")
      ? { headers: retainedManifestHeaders(sourceId, revision) }
      : undefined,
  );
beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-08T12:00:00Z"));
  revision = revisionA;
  bookmarks = new Map();
  storage = createMemoryCacheStorage();
  cache = new ClientReadCache(storage);
  cache.setScope(alice);
  local = await createHookLocalDataFixture(cache);
  queries = createClientReadQueryClient(cache);
  request = vi.fn(async (path) => response(path));
});
afterEach(async () => {
  await unmount();
  queries.dispose();
  local.dispose();
  cache.dispose();
  vi.useRealTimers();
});
describe("PDF directory and live resume", () => {
  it("withdraws manifest and resume on asset denial until explicit retry", async () => {
    await mount();
    expect(model.data.manifest?.title).toBe("Saved PDF");
    await act(async () => {
      await model.actions.denyAccess("forbidden");
    });
    await flush();
    expect(model.data.manifest).toBeUndefined();
    expect(model.data.resume).toBeUndefined();
    expect((await storage.usage(alice)).entries).toBe(0);
    const reads = request.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(request).toHaveBeenCalledTimes(reads);
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.data.manifest?.title).toBe("Saved PDF");
    expect(model.data.resume).toEqual({ pageIndex: 1 });
  });
  it("stores a canonical manifest but never progress, annotations or OCR jobs", async () => {
    await mount();
    expect((await storage.usage(alice)).entries).toBe(1);
    expect(model.data.resume).toEqual({ pageIndex: 1 });
    expect(JSON.stringify(model.data.manifest)).not.toMatch(
      /private|progress|annotation|capabilit|text_layer|blocks/,
    );
    const resource = pdfManifestResource(request, sourceId, "en-US");
    expect(resource.validate(model.data.manifest)).toBe(true);
    expect(resource.validate({ ...model.data.manifest, annotations: [] })).toBe(
      false,
    );
  });
  it("restores the directory before held validation and resume after a cache/query restart", async () => {
    await mount();
    await unmount();
    queries.dispose();
    cache.dispose();
    cache = new ClientReadCache(storage);
    cache.setScope(alice);
    await local.rebind(cache);
    queries = createClientReadQueryClient(cache);
    vi.advanceTimersByTime(3_600_001);
    const release: Array<() => void> = [];
    request.mockImplementation(
      (path) =>
        new Promise((resolve) => release.push(() => resolve(response(path)))),
    );
    await mount();
    expect(model.data.manifest?.title).toBe("Saved PDF");
    expect(model.data.savedPreview).toBe(true);
    expect(model.data.resume).toEqual({ pageIndex: 1 });
    expect(model.data.loading).toBe(false);
    expect(release).toHaveLength(2);
    await act(async () => release.forEach((done) => done()));
    await flush();
    expect(model.data.resume?.pageIndex).toBe(1);
  });
  it("retains a usable manifest when progress fails without inventing a zero cursor, then retries", async () => {
    request.mockImplementation(async (path) =>
      path.includes("/progress?")
        ? new Response(null, { status: 503 })
        : response(path),
    );
    await mount();
    expect(model.data.manifest?.title).toBe("Saved PDF");
    expect(model.data.resume).toBeUndefined();
    expect(model.data.resumeUnavailable).toBe(true);
    expect(model.data.localSaveFailed).toBe(false);
    expect(model.actions.canWrite()).toBe(true);
    request.mockImplementation(async (path) => response(path));
    await act(async () => {
      await model.actions.retry();
    });
    await flush();
    expect(model.data.resume?.pageIndex).toBe(1);
    expect(model.data.resumeUnavailable).toBe(false);
  });
  it.each([403, 409])(
    "withdraws the directory on a terminal %i from the revision-bound progress read",
    async (status) => {
      request.mockImplementation(async (path) =>
        path.includes("/progress?")
          ? new Response(null, { status })
          : response(path),
      );
      await mount();
      expect(model.data.manifest).toBeUndefined();
      expect(model.data.resume).toBeUndefined();
      expect((await storage.usage(alice)).entries).toBe(0);
      const count = request.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(request).toHaveBeenCalledTimes(count);
    },
  );
  it("rejects a resume for different indexed bytes even when the source ID is unchanged", async () => {
    request.mockImplementation(async (path) =>
      path.includes("/progress?")
        ? Response.json({
            source_id: sourceId,
            source_type: "pdf",
            document_revision: revisionB,
            anchor: { kind: "page", index: 1 },
          })
        : response(path),
    );
    await mount();
    expect(model.data.manifest?.metadata.document_revision).toBe(revisionA);
    expect(model.data.resume).toBeUndefined();
    expect(bookmarks.size).toBe(0);
  });
  it("replaces the manifest revision without reusing the old resume response", async () => {
    await mount();
    revision = revisionB;
    request.mockImplementation(async (path) =>
      path.includes("/progress?") ? new Promise(() => {}) : response(path),
    );
    await act(async () => {
      void model.actions.retry();
    });
    await flush();
    expect(model.data.manifest?.metadata.document_revision).toBe(revisionB);
    expect(model.data.resume).toBeUndefined();
    expect(
      request.mock.calls.some(([path]) =>
        path.includes(encodeURIComponent(revisionB)),
      ),
    ).toBe(true);
  });
  it.each([
    { document_revision: "mtime:123" },
    { page_count: 3 },
    { document_asset_path: "https://private/document?token=secret" },
    {
      page_refs: [
        { index: 0, asset_path: "../../outside" },
        { index: 1, asset_path: "pages/1" },
      ],
    },
  ])("rejects malformed or unversioned manifest metadata %j", (metadata) => {
    const value = bundle();
    expect(() =>
      projectPdfManifest(
        { ...value, metadata: { ...value.metadata, ...metadata } },
        sourceId,
      ),
    ).toThrow();
  });
  it("omits a mismatched fast-path attestation rather than enabling it", () => {
    const value = bundle();
    value.metadata.pdf_load_policy.page_count = 9;
    expect(
      projectPdfManifest(value, sourceId).metadata.pdf_load_policy,
    ).toBeUndefined();
  });
  it("retains only fixed-shape native text when supplied with the exact manifest", () => {
    const value = bundle();
    const manifest = projectPdfManifest(
      {
        ...value,
        metadata: {
          ...value.metadata,
          text_layer: {
            pages: [
              {
                page_index: 0,
                coordinate_space: { width: 600, height: 800 },
                private_path: "private",
                spans: [
                  {
                    id: "s0",
                    text: "A readable line",
                    bbox: { x: 0, y: 0, width: 100, height: 20 },
                    tokens: [
                      {
                        id: "t0",
                        text: "readable",
                        normalized: "readable",
                        private_provider: "private",
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
      sourceId,
    );
    expect(
      manifest.metadata.text_layer?.pages[0]?.spans[0]?.tokens[0]?.text,
    ).toBe("readable");
    expect(JSON.stringify(manifest)).not.toContain("private");
    expect(
      pdfManifestResource(request, sourceId, "en-US").validate(manifest),
    ).toBe(true);
  });
});
