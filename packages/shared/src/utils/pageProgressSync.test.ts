import { afterEach, describe, expect, it, vi } from "vitest";
import { onlineManager } from "@tanstack/react-query";
import { ClientReadCache, createMemoryCacheStorage } from "../clientCache";
import { bindPageProgressSync, wakePageProgressSync } from "./pageProgressSync";
import { createPageProgressStore } from "./pageProgressStore";
import * as progress from "./pageProgress";
import {
  pageProgressKey,
  parsePageBookmark,
  type PageBookmark,
  type PageProgressTransport,
} from "./pageProgress";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
function events<T>() {
  const values: T[] = [];
  const waiting: ((value: T) => void)[] = [];
  return {
    push(value: T) {
      const next = waiting.shift();
      if (next) next(value);
      else values.push(value);
    },
    next(): Promise<T> {
      if (values.length) return Promise.resolve(values.shift()!);
      return new Promise((resolve) => waiting.push(resolve));
    },
  };
}
const row: PageBookmark = {
  schema: 1,
  scope: "alice",
  sourceType: "comic",
  sourceId: "comic:book:0",
  revision: `sha256:${"a".repeat(64)}`,
  pageCount: 10,
  pageIndex: 5,
  completed: false,
  pending: true,
  baseVersion: "1".padStart(64, "0"),
  writeId: "offline-write",
};
const createController = progress.createPageProgressController;
const stops: (() => void)[] = [];
afterEach(() => {
  stops
    .splice(0)
    .reverse()
    .forEach((stop) => stop());
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
});
function fixture(bookmark: PageBookmark = row) {
  const disk = new Map([[pageProgressKey(bookmark), JSON.stringify(bookmark)]]);
  const store = createPageProgressStore({
    getItem: (key) => disk.get(key) ?? null,
    setItem: (key, value) => {
      disk.set(key, value);
    },
    keys: () => [...disk.keys()],
  });
  const keys = vi.spyOn(store, "keys");
  const reads = vi.spyOn(store, "read");
  const retired = events<ReturnType<typeof createController>>();
  // Observe real controllers' completion, rather than timing a background scan.
  vi.spyOn(progress, "createPageProgressController").mockImplementation(
    (options) => {
      const controller = createController(options);
      const dispose = controller.dispose;
      let observed = false;
      vi.spyOn(controller, "dispose").mockImplementation(() => {
        const drain = dispose();
        if (!observed) {
          observed = true;
          void drain.then(() => retired.push(controller));
        }
        return drain;
      });
      return controller;
    },
  );
  const cache = new ClientReadCache(createMemoryCacheStorage());
  stops.push(() => cache.dispose());
  const server = { page: 0, version: 1 };
  const token = () => String(server.version).padStart(64, "0");
  const payload = () => ({
    source_id: row.sourceId,
    source_type: row.sourceType,
    document_revision: row.revision,
    anchor: { kind: "page", index: server.page },
    progress_version: token(),
    is_completed: false,
  });
  const request = vi.fn<PageProgressTransport>(async (_path, init) => {
    if (!onlineManager.isOnline()) throw new TypeError("offline");
    if (init.method === "POST") {
      const data = JSON.parse(init.body as string);
      expect(data.document_revision).toBe(row.revision);
      if (data.progress_version !== token())
        return new Response(null, { status: 409 });
      server.page = data.anchor.index;
      server.version++;
    }
    return Response.json(payload());
  });
  const start = () => {
    const stop = bindPageProgressSync(cache, store, request);
    stops.push(stop);
    return stop;
  };
  const saved = () =>
    parsePageBookmark(
      pageProgressKey(row),
      disk.get(pageProgressKey(row)) ?? null,
    )!;
  // For scans which deliberately admit no controller, join their actual reads.
  const idleScan = async () => {
    await keys.mock.results.at(-1)!.value;
    if (reads.mock.results.length) await reads.mock.results.at(-1)!.value;
  };
  return {
    disk,
    store,
    keys,
    cache,
    request,
    retired,
    server,
    payload,
    start,
    saved,
    idleScan,
  };
}

describe("background bookmark sync", () => {
  it("drains only the admitted account and retains business records across cache clearing", async () => {
    const { cache, request, start, idleScan, retired, saved } = fixture();
    cache.setScope("bob");
    start();
    await idleScan();
    expect(request).not.toHaveBeenCalled();
    cache.setScope("alice");
    await retired.next();
    expect(saved()).toMatchObject({ pending: false, pageIndex: 5 });
    await cache.invalidate(["visual-content"]);
    expect(saved().pageIndex).toBe(5);
  });

  it("retries on reconnect without polling or removing pending records", async () => {
    const { cache, request, start, retired, saved, keys } = fixture();
    onlineManager.setOnline(false);
    cache.setScope("alice");
    start();
    await retired.next();
    expect(request).toHaveBeenCalledOnce();
    expect(saved().pending).toBe(true);
    onlineManager.setOnline(true);
    await retired.next();
    expect(saved().pending).toBe(false);
    expect(
      request.mock.calls.filter(([, init]) => init.method === "POST"),
    ).toHaveLength(1);
    expect(keys).toHaveBeenCalledTimes(2);
  });

  it("keeps wakes store-local, coalesces an active scan, and never wakes from runtime disposal", async () => {
    const { cache, store, keys, request, start, retired, saved, idleScan } =
      fixture();
    cache.setScope("alice");
    start();
    await retired.next();
    expect(saved().pending).toBe(false);
    expect(keys).toHaveBeenCalledTimes(1);
    wakePageProgressSync({ ...store });
    expect(keys).toHaveBeenCalledTimes(1);
    const release = deferred<string[]>();
    keys.mockReturnValueOnce(release.promise);
    wakePageProgressSync(store);
    wakePageProgressSync(store);
    wakePageProgressSync(store);
    expect(keys).toHaveBeenCalledTimes(2);
    // An empty first scan lets the already-requested rerun re-read durable keys.
    release.resolve([]);
    await release.promise;
    await idleScan();
    expect(keys).toHaveBeenCalledTimes(3);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403, 404, 410, 409])(
    "keeps the runtime's %s fence across explicit wakes until admission changes",
    async (status) => {
      const { cache, store, keys, request, start, retired, saved, idleScan } =
        fixture();
      request.mockResolvedValueOnce(new Response(null, { status }));
      cache.setScope("alice");
      start();
      const controller = await retired.next();
      if (status === 409)
        expect(controller.getSnapshot().revisionChanged).toBe(true);
      else expect(controller.getSnapshot().denied).not.toBeNull();
      wakePageProgressSync(store);
      await idleScan();
      expect(keys).toHaveBeenCalledTimes(2);
      expect(request).toHaveBeenCalledTimes(1);
      expect(saved()).toEqual(row);
      cache.setScope("bob");
      cache.setScope("alice");
      await retired.next();
      expect(saved().pending).toBe(false);
    },
  );

  it("aborts stale runtime work across A to B to A and ignores its late response", async () => {
    const { cache, request, start, retired, saved, payload } = fixture();
    const entered = deferred<AbortSignal>();
    const release = deferred();
    request.mockImplementationOnce(async (_path, init) => {
      const stale = payload();
      entered.resolve(init.signal);
      await release.promise;
      return Response.json(stale);
    });
    cache.setScope("alice");
    start();
    const signal = await entered.promise;
    cache.setScope("bob");
    expect(signal.aborted).toBe(true);
    cache.setScope("alice");
    await retired.next();
    await retired.next();
    expect(saved()).toMatchObject({
      pending: false,
      pageIndex: 5,
      baseVersion: "2".padStart(64, "0"),
    });
    release.resolve();
    await request.mock.results[0].value;
    expect(saved().pending).toBe(false);
    expect(
      request.mock.calls.filter(([, init]) => init.method === "POST"),
    ).toHaveLength(1);
  });

  it("unsubscribes a disposed binder, aborts its flight, and cannot unregister a later binding", async () => {
    const {
      cache,
      store,
      keys,
      request,
      start,
      retired,
      saved,
      disk,
      payload,
    } = fixture();
    const entered = deferred<AbortSignal>();
    const release = deferred();
    request.mockImplementationOnce(async (_path, init) => {
      entered.resolve(init.signal);
      await release.promise;
      return Response.json(payload());
    });
    cache.setScope("alice");
    const stop = start();
    const signal = await entered.promise;
    stop();
    expect(signal.aborted).toBe(true);
    await retired.next();
    wakePageProgressSync(store);
    expect(keys).toHaveBeenCalledTimes(1);
    expect(saved().pending).toBe(true);
    release.resolve();
    await request.mock.results[0].value;
    start();
    await retired.next();
    stop();
    disk.set(
      pageProgressKey(row),
      JSON.stringify({
        ...saved(),
        pageIndex: 6,
        pending: true,
        writeId: "later-write",
      }),
    );
    wakePageProgressSync(store);
    await retired.next();
    expect(saved()).toMatchObject({ pageIndex: 6, pending: false });
    expect(keys).toHaveBeenCalledTimes(3);
  });

  it("never rebases an independent remote position on an explicit wake", async () => {
    const { cache, store, request, start, retired, saved, server } = fixture();
    server.page = 7;
    server.version = 2;
    cache.setScope("alice");
    start();
    expect((await retired.next()).getSnapshot().conflict).toEqual({
      localPage: 5,
      remotePage: 7,
    });
    wakePageProgressSync(store);
    await retired.next();
    expect(saved()).toEqual(row);
    expect(server.page).toBe(7);
    expect(request.mock.calls.every(([, init]) => init.method === "GET")).toBe(
      true,
    );
  });

  it.each([false, true])(
    "preserves a newer page behind a sent ancestor (ACK lost: %s)",
    async (ackLost) => {
      const { cache, request, start, retired, saved, server, keys } = fixture({
        ...row,
        sent: {
          writeId: "sent-ancestor",
          pageIndex: 3,
          completed: false,
          baseVersion: row.baseVersion!,
        },
      });
      if (ackLost) {
        server.page = 3;
        server.version = 2;
      }
      cache.setScope("alice");
      start();
      await retired.next();
      expect(saved()).toMatchObject({
        writeId: row.writeId,
        pageIndex: 5,
        pending: false,
      });
      expect(saved().sent).toBeUndefined();
      expect(
        request.mock.calls
          .filter(([, init]) => init.method === "POST")
          .map(([, init]) => JSON.parse(init.body as string).anchor.index),
      ).toEqual(ackLost ? [5] : [3, 5]);
      expect(keys).toHaveBeenCalledTimes(1);
    },
  );
});
