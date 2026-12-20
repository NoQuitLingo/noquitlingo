import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  MediaReadCache,
  MediaCacheChange,
} from "../clientCache/media/mediaReadCache";
import type { PdfManifest } from "../clientCache/resources/pdfManifest";
import { createPdfResumePreview } from "./pdfResumePreview";
import { pageProgressKey } from "./pageProgress";
import type { PdfReaderSession } from "./pdfReaderSession";

const revision = `sha256:${"a".repeat(64)}`;
const otherRevision = `sha256:${"b".repeat(64)}`;
const key = "a".repeat(64);
const session = {
  version: 1 as const,
  id: "reader-session",
  scope: "alice",
  sourceId: "pdf:book:0",
  baseUrl: "https://test.invalid",
  displayUntil: 100_000,
};
const manifest: PdfManifest = {
  id: session.sourceId,
  source_type: "pdf",
  title: "Book",
  metadata: {
    document_revision: revision,
    page_count: 3,
    page_refs: [0, 1, 2].map((index) => ({
      index,
      asset_path: `pages/${index}`,
      width: 612,
      height: 792,
    })),
  },
};
const bookmark = {
  schema: 1,
  scope: session.scope,
  sourceType: "pdf" as const,
  sourceId: session.sourceId,
  revision,
  pageCount: 3,
  pageIndex: 1,
  completed: false,
  pending: false,
  writeId: "saved",
  baseVersion: "c".repeat(64),
};
const owners: ReturnType<typeof createPdfResumePreview>[] = [];
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
const retainedSession: PdfReaderSession = {
  ...session,
  version: 2,
  displayUntil: null,
  admission: "retained-local",
};
function harness(
  readerSession: PdfReaderSession = session,
  canAcquire?: () => boolean,
  wifiSignal?: () => AbortSignal,
) {
  const listeners = new Set<(change: MediaCacheChange) => void>();
  let admission = { scope: session.scope, epoch: 1 };
  const release = vi.fn();
  const file = { uri: "file:owned-raster", bytes: 1200, release };
  const read = vi.fn(async () => ({
    file,
    source: "disk" as const,
    updatedAt: 10_000,
    refreshFailed: false,
  }));
  const images = {
    getAdmission: () => admission,
    subscribe: (listener: (event: MediaCacheChange) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read,
    invalidateScope: vi.fn(async () => true),
  } as unknown as MediaReadCache;
  const progressStore = {
    read: vi.fn(async () => JSON.stringify(bookmark)),
    compareAndSet: vi.fn(),
    keys: vi.fn(),
  };
  const restoreManifest = vi.fn(async () => manifest as PdfManifest | null);
  const fetch = vi.fn();
  const resource = vi.fn(async () => ({ key, fetch }));
  const isCurrent = vi.fn(() => true);
  const owner = createPdfResumePreview({
    session: readerSession,
    isCurrent,
    canAcquire,
    wifiSignal,
    restoreManifest,
    progressStore,
    images,
    resource,
  });
  owners.push(owner);
  const ready = () => {
    owner.setDocument({ revision, pageCount: 3 });
    owner.setPage(1);
  };
  return {
    owner,
    ready,
    read,
    file,
    release,
    images,
    fetch,
    resource,
    restoreManifest,
    progressStore,
    isCurrent,
    change(event: MediaCacheChange) {
      if (event.kind === "scope")
        admission = { scope: event.scope!, epoch: admission.epoch + 1 };
      listeners.forEach((fn) => fn(event));
    },
  };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(20_000);
});
afterEach(() => {
  owners.splice(0).forEach((owner) => owner.dispose());
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

describe("PDF loading preview", () => {
  it("restores retained local bytes after days without an expiry timer or speculative acquisition", async () => {
    const canAcquire = vi.fn(() => false);
    const h = harness(retainedSession, canAcquire);
    await vi.advanceTimersByTimeAsync(7 * 86_400_000);
    expect(vi.getTimerCount()).toBe(0);
    await h.owner.start();
    expect(h.owner.getSnapshot()).toMatchObject({
      revision,
      pageIndex: 1,
      file: h.file,
    });
    expect(h.read).toHaveBeenCalledWith(
      { key, fetch: h.fetch },
      { cacheOnly: true, signal: expect.any(AbortSignal) },
    );
    h.ready();
    h.resource.mockClear();
    h.read.mockClear();
    h.owner.rendered({ revision, pageIndex: 1 });
    await vi.advanceTimersByTimeAsync(500);
    expect(canAcquire).toHaveBeenCalled();
    expect(h.resource).not.toHaveBeenCalled();
    expect(h.read).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });
  it("rechecks acquisition permission after delayed resource resolution", async () => {
    const canAcquire = vi.fn(() => true);
    const h = harness(retainedSession, canAcquire);
    const gate = deferred<Awaited<ReturnType<typeof h.resource>>>();
    h.resource.mockReturnValueOnce(gate.promise);
    h.ready();
    h.owner.rendered({ revision, pageIndex: 1 });
    await vi.advanceTimersByTimeAsync(500);
    expect(h.resource).toHaveBeenCalledTimes(1);
    canAcquire.mockReturnValue(false);
    gate.resolve({ key, fetch: h.fetch });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.read).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });
  it("refuses retained restoration and queued acquisition after real runtime retirement", async () => {
    const h = harness(retainedSession);
    await vi.advanceTimersByTimeAsync(7 * 86_400_000);
    h.ready();
    h.owner.rendered({ revision, pageIndex: 1 });
    h.isCurrent.mockReturnValue(false);
    await h.owner.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(h.restoreManifest).not.toHaveBeenCalled();
    expect(h.resource).not.toHaveBeenCalled();
    expect(h.read).not.toHaveBeenCalled();
  });
  it.each([
    "manifest-source",
    "bookmark-source",
    "bookmark-scope",
    "bookmark-revision",
  ])("refuses retained preview with foreign %s identity", async (kind) => {
    const h = harness(retainedSession);
    await vi.advanceTimersByTimeAsync(7 * 86_400_000);
    if (kind === "manifest-source")
      h.restoreManifest.mockResolvedValue({ ...manifest, id: "pdf:other:0" });
    else
      h.progressStore.read.mockResolvedValue(
        JSON.stringify({
          ...bookmark,
          ...(kind === "bookmark-source"
            ? { sourceId: "pdf:other:0" }
            : kind === "bookmark-scope"
              ? { scope: "bob" }
              : { revision: otherRevision }),
        }),
      );
    await h.owner.start();
    expect(h.owner.getSnapshot()).toBeNull();
    expect(h.read).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
  });
  it("restores only the durable same-revision page through the existing cache-only image owner", async () => {
    const h = harness();
    await h.owner.start();
    expect(h.progressStore.read).toHaveBeenCalledWith(
      pageProgressKey(bookmark),
    );
    expect(h.resource).toHaveBeenCalledWith({
      revision,
      pageCount: 3,
      pageIndex: 1,
    });
    expect(h.read).toHaveBeenCalledWith(
      { key, fetch: h.fetch },
      { cacheOnly: true, signal: expect.any(AbortSignal) },
    );
    expect(h.owner.getSnapshot()).toMatchObject({
      revision,
      pageIndex: 1,
      width: 612,
      height: 792,
      file: h.file,
    });
    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.progressStore.compareAndSet).not.toHaveBeenCalled();
    await h.owner.start();
    expect(h.read).toHaveBeenCalledTimes(1);
  });
  it.each(["manifest", "bookmark", "corrupt-bookmark", "page-count", "image"])(
    "keeps the ordinary reader independent of a %s cache miss",
    async (kind) => {
      const h = harness();
      if (kind === "manifest") h.restoreManifest.mockResolvedValue(null);
      if (kind === "bookmark")
        h.progressStore.read.mockResolvedValue(null as never);
      if (kind === "corrupt-bookmark")
        h.progressStore.read.mockResolvedValue("broken");
      if (kind === "page-count")
        h.progressStore.read.mockResolvedValue(
          JSON.stringify({ ...bookmark, pageCount: 4 }),
        );
      if (kind === "image")
        h.read.mockResolvedValue({
          file: null as never,
          source: "disk",
          updatedAt: 0,
          refreshFailed: false,
        });
      await h.owner.start();
      expect(h.owner.getSnapshot()).toBeNull();
      expect(h.fetch).not.toHaveBeenCalled();
      expect(h.progressStore.compareAndSet).not.toHaveBeenCalled();
    },
  );
  it("hides only for the current exact-revision canvas, then prefetches after its quiet delay", async () => {
    const h = harness();
    await h.owner.start();
    h.ready();
    h.read.mockClear();
    h.owner.rendered({ revision: otherRevision, pageIndex: 1 });
    h.owner.rendered({ revision, pageIndex: 2 });
    expect(h.owner.getSnapshot()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(600);
    expect(h.read).not.toHaveBeenCalled();
    h.owner.rendered({ revision, pageIndex: 1 });
    expect(h.owner.getSnapshot()).toBeNull();
    expect(h.release).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(499);
    expect(h.read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.read).toHaveBeenCalledWith(
      { key, fetch: h.fetch },
      { signal: expect.any(AbortSignal) },
    );
    expect(h.release).toHaveBeenCalledTimes(2);
    h.owner.rendered({ revision, pageIndex: 1 });
    await vi.advanceTimersByTimeAsync(500);
    expect(h.read).toHaveBeenCalledTimes(1);
  });
  it("warms only a settled page and the next two over confirmed Wi-Fi, releasing each lease", async () => {
    const wifi = new AbortController();
    const h = harness(session, undefined, () => wifi.signal);
    h.owner.setDocument({ revision, pageCount: 30 });
    h.owner.setPage(4);
    h.owner.rendered({ revision, pageIndex: 4 });
    await vi.advanceTimersByTimeAsync(500);
    expect(h.resource.mock.calls).toEqual(
      [4, 5, 6].map((pageIndex) => [{ pageIndex, revision, pageCount: 30 }]),
    );
    expect(h.release).toHaveBeenCalledTimes(3);
  });
  it("cancels look-ahead on cellular handover and never speculates from a cached fallback", async () => {
    const wifi = new AbortController();
    const h = harness(session, undefined, () => wifi.signal);
    h.owner.setDocument({ revision, pageCount: 30 });
    h.owner.setPage(0);
    h.read
      .mockImplementationOnce(async () => ({
        file: h.file,
        source: "disk",
        updatedAt: 1,
        refreshFailed: false,
      }))
      .mockImplementationOnce(async () => {
        wifi.abort();
        return {
          file: h.file,
          source: "disk",
          updatedAt: 1,
          refreshFailed: false,
        };
      });
    h.owner.rendered({ revision, pageIndex: 0 });
    await vi.advanceTimersByTimeAsync(500);
    expect(h.read).toHaveBeenCalledTimes(2);
    expect(h.read).toHaveBeenLastCalledWith(expect.anything(), {
      signal: expect.objectContaining({ aborted: true }),
    });
    h.owner.setPage(1);
    h.owner.rendered({ revision, pageIndex: 1 });
    h.owner.showOfflinePage();
    await vi.advanceTimersByTimeAsync(500);
    expect(h.read).toHaveBeenCalledTimes(2);
  });
  it("cancels obsolete prefetch when navigation changes and never prefetches adjacent canvas callbacks", async () => {
    const h = harness();
    h.ready();
    h.owner.rendered({ revision, pageIndex: 1 });
    h.owner.setPage(2);
    await vi.advanceTimersByTimeAsync(500);
    expect(h.read).not.toHaveBeenCalled();
    h.owner.rendered({ revision, pageIndex: 1 });
    await vi.advanceTimersByTimeAsync(500);
    expect(h.read).not.toHaveBeenCalled();
    h.owner.rendered({ revision, pageIndex: 2 });
    await vi.advanceTimersByTimeAsync(500);
    expect(h.resource).toHaveBeenLastCalledWith({
      revision,
      pageCount: 3,
      pageIndex: 2,
    });
  });
  it("withdraws a preview immediately on a changed document", async () => {
    const h = harness();
    await h.owner.start();
    h.ready();
    h.owner.setDocument({ revision: otherRevision, pageCount: 3 });
    expect(h.owner.getSnapshot()).toBeNull();
    expect(h.release).toHaveBeenCalledTimes(1);
  });
  it.each(["denied", "invalidate", "scope"] as const)(
    "withdraws on image-cache %s and does not schedule more work",
    async (kind) => {
      const h = harness();
      await h.owner.start();
      h.ready();
      h.change({ kind, scope: kind === "scope" ? "bob" : session.scope });
      h.change({ kind: "scope", scope: session.scope });
      expect(h.owner.getSnapshot()).toBeNull();
      h.owner.rendered({ revision, pageIndex: 1 });
      await vi.advanceTimersByTimeAsync(500);
      expect(h.read).toHaveBeenCalledTimes(1);
      expect(h.release).toHaveBeenCalledTimes(1);
    },
  );
  it("releases a late image rather than publishing over an already painted canvas", async () => {
    const h = harness();
    const gate = deferred<Awaited<ReturnType<typeof h.read>>>();
    h.read.mockReturnValue(gate.promise);
    const started = h.owner.start();
    await vi.advanceTimersByTimeAsync(0);
    h.ready();
    h.owner.rendered({ revision, pageIndex: 1 });
    gate.resolve({
      file: h.file,
      source: "disk",
      updatedAt: 10_000,
      refreshFailed: false,
    });
    await started;
    expect(h.owner.getSnapshot()).toBeNull();
    expect(h.release).toHaveBeenCalledTimes(1);
  });
  it("does not resurrect the initial bookmark after navigation away and back during restoration", async () => {
    const h = harness();
    const gate = deferred<PdfManifest | null>();
    h.restoreManifest.mockReturnValue(gate.promise);
    const started = h.owner.start();
    h.ready();
    h.owner.setPage(2);
    h.owner.setPage(1);
    gate.resolve(manifest);
    await started;
    expect(h.owner.getSnapshot()).toBeNull();
    expect(h.read).not.toHaveBeenCalled();
  });
  it("withdraws on admission expiry without renewing it", async () => {
    const h = harness();
    await h.owner.start();
    await vi.advanceTimersByTimeAsync(session.displayUntil - Date.now());
    expect(h.owner.getSnapshot()).toBeNull();
    expect(h.release).toHaveBeenCalledTimes(1);
    h.ready();
    h.owner.rendered({ revision, pageIndex: 1 });
    await vi.advanceTimersByTimeAsync(500);
    expect(h.read).toHaveBeenCalledTimes(1);
  });
  it("retires a decode failure and invalidates only the failed raster", async () => {
    const h = harness();
    await h.owner.start();
    h.owner.failed();
    expect(h.owner.getSnapshot()).toBeNull();
    expect(h.images.invalidateScope).toHaveBeenCalledWith(
      session.scope,
      undefined,
      key,
    );
    expect(h.release).toHaveBeenCalledTimes(1);
  });
  it("does not admit restore work after runtime retirement", async () => {
    const h = harness();
    h.isCurrent.mockReturnValue(false);
    await h.owner.start();
    expect(h.restoreManifest).not.toHaveBeenCalled();
    expect(h.read).not.toHaveBeenCalled();
  });
});
