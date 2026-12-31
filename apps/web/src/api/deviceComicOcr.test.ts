// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { authService } from "@noquitlingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  type ComicManifest,
} from "@noquitlingo/shared/client-cache";
import {
  deviceComicManifest,
  devicePage,
  openDeviceComicScan,
  readDeviceComicPage,
  restoreSavedDeviceComic,
  scanDeviceComicPage,
  OriginalPageUnavailable,
} from "./deviceComicOcr";
import {
  comicOcrProvider,
  rememberDeviceComicPage,
  setComicOcrProvider,
} from "../utils/deviceComicOcr";
import {
  cancelDeviceComicBatch,
  resetDeviceComicBatch,
  startDeviceComicBatch,
  subscribeDeviceComicPages,
} from "../views/comic/deviceComicBatch";

const mock = vi.hoisted(() => ({
  authFetch: vi.fn(),
  getCache: vi.fn(),
  readFile: vi.fn(),
  read: vi.fn(),
  scan: vi.fn(),
  cancel: vi.fn(),
  status: vi.fn(),
}));
vi.mock("./auth", () => ({ authFetch: mock.authFetch }));
vi.mock("../lib/webClientCache", () => ({
  getWebClientCache: mock.getCache,
  getWebMediaCache: () => ({ read: mock.readFile }),
}));
vi.mock("../lib/webImageResource", () => ({
  createWebImageResource: async () => ({ key: "original" }),
}));
vi.mock("@noquitlingo/shared/client-policy", () => ({
  getClientCapabilitiesSnapshot: () => ({
    features: { ocr: { state: "unavailable" } },
  }),
  watchClientOffer: () => () => {},
}));

const scope = JSON.stringify(["https://desktop.test", "user"]);
const sourceId = "comic:book:0";
const revision = `sha256:${"a".repeat(64)}`;
const manifest: ComicManifest = {
  id: sourceId,
  source_type: "comic",
  title: "Example",
  metadata: {
    document_revision: revision,
    language_revision: revision,
    content_language: "en",
    reading_direction: "ltr",
    page_count: 3,
    page_refs: [0, 1, 2].map((index) => ({
      index,
      asset_path: `pages/${index}`,
    })),
  },
};
const page = devicePage(scope, manifest, 0);
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const original = () =>
  new Response(png, {
    headers: {
      "Content-Type": "image/png",
      "X-Content-Original-Revision": revision,
    },
  });
function result(pageIndex: number) {
  const target = { kind: "page", id: String(pageIndex), index: pageIndex };
  const status = pageIndex === 1 ? "no_text" : "ready";
  return {
    source_id: sourceId,
    target,
    status,
    result: {
      source_id: sourceId,
      target,
      status,
      source_type: "comic",
      document_revision: revision,
      engine_signature: "paddleocr-vl-1.8:test",
      normalization_signature: "content-ocr-normalizer:v1:lang=en",
      schema_version: "content-ocr-v1",
      generated_at: "2026-09-08T00:00:00Z",
      coordinate_space: "original_image_pixels",
      coordinate_unit: "pixel",
      coordinate_origin: "top_left",
      image_width: 600,
      image_height: 800,
      geometry_backprojected: true,
      regions:
        status === "no_text"
          ? []
          : [
              {
                id: "r0",
                text: "Private",
                reading_order: 0,
                geometry_quality: "provider",
                geometry_source: "layout_block",
                bbox: { x: 1, y: 2, width: 20, height: 8 },
              },
            ],
    },
  };
}

let cache: ClientReadCache;
let controller: AbortController;
let owner: ReturnType<typeof openDeviceComicScan>;
const scan = (data = manifest) =>
  scanDeviceComicPage(page, data, controller.signal, owner.check);

beforeEach(() => {
  vi.clearAllMocks();
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(scope);
  mock.getCache.mockReturnValue(cache);
  vi.stubGlobal("noQuitLingoDesktop", { comicOcr: mock });
  authService.setSessionScope(scope);
  vi.spyOn(authService, "getVerifiedLocalSubject").mockResolvedValue("user");
  setComicOcrProvider(scope, "device");
  mock.authFetch.mockImplementation(async (path: string) =>
    path.startsWith("/api/content/local-manifest?")
      ? Response.json(manifest)
      : original(),
  );
  mock.read.mockResolvedValue(null);
  mock.status.mockResolvedValue({ installed: true });
  mock.scan
    .mockReset()
    .mockImplementation(async ({ pageIndex }) => result(pageIndex));
  mock.cancel.mockResolvedValue(undefined);
  controller = new AbortController();
  owner = openDeviceComicScan(scope, controller);
});

afterEach(() => {
  resetDeviceComicBatch();
  owner.close();
  cache.dispose();
  authService.setSessionScope(null);
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("reads only the owner's matching local page, including language, with no server request or inference", async () => {
  expect(page.languageHint).toBe("en");
  mock.read.mockResolvedValue(result(0));
  expect((await readDeviceComicPage(page, controller.signal))?.status).toBe(
    "ready",
  );
  await expect(
    readDeviceComicPage({ ...page, languageHint: "es" }, controller.signal),
  ).rejects.toMatchObject({ code: "invalid-response" });
  await expect(
    readDeviceComicPage({ ...page, pageIndex: 2 }, controller.signal),
  ).rejects.toMatchObject({ code: "invalid-response" });
  vi.mocked(authService.getVerifiedLocalSubject).mockResolvedValue(null);
  await expect(
    readDeviceComicPage(page, controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(mock.read).toHaveBeenCalledTimes(3);
  expect(mock.authFetch).not.toHaveBeenCalled();
  expect(mock.scan).not.toHaveBeenCalled();
});

it("a resume locator alone cannot open a comic or fetch a missing manifest", async () => {
  const restore = () =>
    restoreSavedDeviceComic(scope, undefined, controller.signal);
  rememberDeviceComicPage(scope, { sourceId, pageIndex: 2 });
  await expect(restore()).rejects.toMatchObject({ code: "unavailable" });
  expect(mock.authFetch).not.toHaveBeenCalled();

  await deviceComicManifest(sourceId, controller.signal);
  mock.authFetch.mockClear();
  expect(await restore()).toBeNull();
  const stale = result(2);
  stale.result.document_revision = `sha256:${"b".repeat(64)}`;
  mock.read.mockResolvedValueOnce(stale);
  await expect(restore()).rejects.toMatchObject({ code: "revision-changed" });
  mock.read.mockResolvedValue(result(2));
  expect(await restore()).toEqual({
    itemId: "book",
    title: "Example",
    revision,
  });
  vi.mocked(authService.getVerifiedLocalSubject).mockResolvedValue(null);
  await expect(restore()).rejects.toMatchObject({ name: "AbortError" });
  expect(mock.authFetch).not.toHaveBeenCalled();
  expect(mock.scan).not.toHaveBeenCalled();
});

it("discards a saved comic when its admission changes during the native read", async () => {
  await deviceComicManifest(sourceId, controller.signal);
  mock.read.mockImplementationOnce(async () => {
    cache.setScope(null);
    cache.setScope(scope);
    return result(0);
  });
  expect(
    await restoreSavedDeviceComic(
      scope,
      sourceId,
      new AbortController().signal,
    ),
  ).toBeNull();
  expect(mock.read).toHaveBeenCalledOnce();
});

it("prefers an approved original lease and releases it before invoking the worker", async () => {
  const release = vi.fn();
  const uri = "noquitlingo-cover://image/lease";
  mock.readFile.mockResolvedValueOnce({
    file: { uri, bytes: png.length, release },
  });
  const fetch = vi.fn(async () => original());
  vi.stubGlobal("fetch", fetch);
  const data = {
    ...manifest,
    metadata: {
      ...manifest.metadata,
      image_delivery_urls: {
        "pages/0": `/api/content/delivery/image/1/pages/0?revision=${encodeURIComponent(revision)}`,
      },
    },
  };
  await scan(data);
  expect(mock.readFile).toHaveBeenCalledWith(
    { key: "original" },
    expect.objectContaining({ cacheOnly: true }),
  );
  expect(fetch).toHaveBeenCalledWith(
    uri,
    expect.objectContaining({ credentials: "omit" }),
  );
  expect(release).toHaveBeenCalledBefore(mock.scan);
  expect(mock.authFetch).not.toHaveBeenCalled();
});

it("accepts only a bounded original with the exact revision and never posts an OCR job", async () => {
  for (const response of [
    new Response(png),
    new Response(png, { headers: { "X-Content-Original-Revision": "other" } }),
    new Response(png, {
      headers: {
        "X-Content-Original-Revision": revision,
        "Content-Length": String(51 * 1024 * 1024),
      },
    }),
    new Response("not an image", {
      headers: { "X-Content-Original-Revision": revision },
    }),
  ]) {
    mock.authFetch.mockResolvedValueOnce(response);
    await expect(scan()).rejects.toBeInstanceOf(OriginalPageUnavailable);
  }
  expect(mock.scan).not.toHaveBeenCalled();
  await scan();
  expect(mock.scan).toHaveBeenCalledExactlyOnceWith(
    page,
    expect.any(String),
    png,
  );
  for (const [path, init] of mock.authFetch.mock.calls) {
    const url = new URL(path, "https://desktop.test");
    expect(url.pathname).toBe("/api/content/asset");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      source_id: sourceId,
      path: "pages/0",
      document_revision: revision,
      original: "true",
    });
    expect(init.method ?? "GET").toBe("GET");
    expect(init.body).toBeUndefined();
  }
});

it("aborts a pending download on provider change and keeps device mode when the OCR bridge disappears", async () => {
  const pending = Promise.withResolvers<Response>();
  mock.authFetch.mockReturnValueOnce(pending.promise);
  const flight = scan();
  await vi.waitFor(() => expect(mock.authFetch).toHaveBeenCalled());
  setComicOcrProvider(scope, "server");
  await expect(flight).rejects.toMatchObject({ name: "AbortError" });
  expect(mock.authFetch.mock.calls[0][1].signal.aborted).toBe(true);
  pending.resolve(original());
  setComicOcrProvider(scope, "device");
  vi.stubGlobal("noQuitLingoDesktop", {});
  expect(comicOcrProvider(scope)).toBe("device");
  expect(comicOcrProvider("other")).toBe("server");
  expect(mock.scan).not.toHaveBeenCalled();
});

it("cancels native work once and rejects late output across A → B → A", async () => {
  const pending = Promise.withResolvers<unknown>();
  mock.scan.mockReturnValueOnce(pending.promise);
  const flight = scan();
  await vi.waitFor(() => expect(mock.scan).toHaveBeenCalled());
  cache.setScope("other");
  cache.setScope(scope);
  expect(mock.cancel).toHaveBeenCalledExactlyOnceWith(
    mock.scan.mock.calls[0][1],
  );
  pending.resolve(result(0));
  await expect(flight).rejects.toMatchObject({ name: "AbortError" });
});

it("resumes a batch by skipping ready and empty pages, preserves progress and serializes an interactive scan first", async () => {
  const completed = new Set<number>([0]);
  const first = Promise.withResolvers<void>();
  const published = vi.fn();
  const off = subscribeDeviceComicPages(published);
  try {
    mock.read.mockImplementation(async ({ pageIndex }) =>
      completed.has(pageIndex) ? result(pageIndex) : null,
    );
    mock.scan.mockImplementation(async ({ pageIndex }) => {
      if (pageIndex === 1) await first.promise;
      completed.add(pageIndex);
      return result(pageIndex);
    });
    const batch = startDeviceComicBatch(scope, sourceId);
    await vi.waitFor(() => expect(mock.scan).toHaveBeenCalledTimes(1));
    const foreground = scan();
    expect(mock.scan).toHaveBeenCalledTimes(1);
    first.resolve();
    await Promise.all([foreground, batch]);
    expect(mock.scan.mock.calls.map(([page]) => page.pageIndex)).toEqual([
      1, 0, 2,
    ]);
    expect(published.mock.calls.map(([page]) => page.pageIndex)).toEqual([
      1, 2,
    ]);
    await startDeviceComicBatch(scope, sourceId);
    expect(mock.scan).toHaveBeenCalledTimes(3);
    await startDeviceComicBatch(scope, sourceId, true);
    expect(
      mock.scan.mock.calls.slice(-3).map(([page]) => page.pageIndex),
    ).toEqual([0, 1, 2]);
    expect(
      mock.authFetch.mock.calls.every(([path]) =>
        /^\/api\/content\/(asset|local-manifest)\?/.test(path),
      ),
    ).toBe(true);
  } finally {
    off();
  }
});

it("retries only unfinished pages of a forced rescan, even when old results exist", async () => {
  mock.read.mockImplementation(async ({ pageIndex }) => result(pageIndex));
  const stop = subscribeDeviceComicPages(() =>
    cancelDeviceComicBatch(scope, sourceId),
  );
  try {
    await startDeviceComicBatch(scope, sourceId, true);
  } finally {
    stop();
  }
  // Page zero was refreshed, page one fails on retry, and page two succeeds.
  mock.scan.mockRejectedValueOnce(new Error("Page failed"));
  await startDeviceComicBatch(scope, sourceId);
  await startDeviceComicBatch(scope, sourceId);
  // The completed pass must not force a later ordinary scan.
  await startDeviceComicBatch(scope, sourceId);
  expect(mock.scan.mock.calls.map(([page]) => page.pageIndex)).toEqual([
    0, 1, 2, 1,
  ]);
});

it("preserves rescan intent if interrupted before the first page", async () => {
  mock.read.mockImplementation(async ({ pageIndex }) => result(pageIndex));
  mock.status.mockResolvedValueOnce({ installed: false });
  await startDeviceComicBatch(scope, sourceId, true);
  await startDeviceComicBatch(scope, sourceId);
  expect(mock.scan.mock.calls.map(([page]) => page.pageIndex)).toEqual([
    0, 1, 2,
  ]);
});

it("halts after cancellation and never publishes an uncommitted batch page", async () => {
  const pending = Promise.withResolvers<unknown>();
  const published = vi.fn();
  const off = subscribeDeviceComicPages(published);
  try {
    mock.scan.mockReturnValueOnce(pending.promise);
    const batch = startDeviceComicBatch(scope, sourceId);
    await vi.waitFor(() => expect(mock.scan).toHaveBeenCalledTimes(1));
    cancelDeviceComicBatch(scope, sourceId);
    pending.resolve(result(0));
    await batch;
    expect(mock.cancel).toHaveBeenCalledOnce();
    expect(mock.scan).toHaveBeenCalledOnce();
    expect(published).not.toHaveBeenCalled();
  } finally {
    off();
  }
});
