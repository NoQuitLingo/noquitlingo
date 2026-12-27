import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReadingProgressResolution } from "@noquitlingo/api";
import { createCacheScope } from "../clientCache/identity";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createReadingProgressBinding } from "./readingProgressBinding";
import { createReadingBookmarkController } from "./readingBookmarkController";
import { bindReadingBookmarkSync } from "./readingBookmarkLifecycle";
import {
  readReadingBookmark,
  saveReadingBookmark,
  type ReadingBookmarkOwner,
} from "./readingBookmarkStore";
import type { ReadingBookmarkTransport } from "./readingBookmarkSync";

function fixture() {
  const rows = new Map<string, string>();
  let epoch = 1;
  const owner: ReadingBookmarkOwner = {
    storage: {
      getItem: vi.fn(async (key) => rows.get(key) ?? null),
      setItem: vi.fn(async (key, raw) => {
        rows.set(key, raw);
      }),
      removeItem: async (key) => {
        rows.delete(key);
      },
      readReadingProgressKeys: () => [...rows.keys()],
    },
    binding: createReadingProgressBinding(
      createCacheScope("https://reading.test", "a"),
      () => epoch === 1,
    ),
    identity: {
      sourceType: "epub",
      sourceId: "epub:book:0",
      coreRevision: "a".repeat(64),
      documentRevision: "b".repeat(64),
      kind: "sentence",
      total: 100,
    },
    signal: new AbortController().signal,
  };
  const resolution = (index = 37): ReadingProgressResolution => ({
    source_type: "epub",
    source_id: owner.identity.sourceId,
    requested_source_id: owner.identity.sourceId,
    document_revision: owner.identity.documentRevision,
    anchor: { kind: "sentence", index },
    total: 100,
    content_version: "c".repeat(64),
    progress_version: "d".repeat(64),
    progress: {
      source_type: "epub",
      source_id: owner.identity.sourceId,
      anchor: { kind: "sentence", index: 80 },
      updated_at: null,
      is_completed: false,
    },
  });
  const transport: ReadingBookmarkTransport = {
    resolve: vi.fn(async (request) => resolution(request.anchor.index)),
    send: vi.fn(async () => {
      throw new Error("unexpected send");
    }),
  };
  return {
    owner,
    rows,
    transport,
    resolution,
    retire: () => {
      epoch = 2;
    },
    controller: () => createReadingBookmarkController({ ...owner, transport }),
    request: (index: number) => ({
      source_type: "epub",
      source_id: owner.identity.sourceId,
      anchor: { kind: "sentence" as const, index },
    }),
  };
}
afterEach(() => {
  vi.useRealTimers();
});
describe("Reading bookmark view lifecycle", () => {
  it("coordinates page and lifecycle uploads while retaining newer local navigation after the page leaves", async () => {
    vi.useFakeTimers();
    const f = fixture();
    let remote = 80;
    let version = "d".repeat(64);
    let release!: () => void;
    const firstSend = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.transport.resolve = async (request) => ({
      ...f.resolution(request.anchor.index),
      progress_version: version,
      progress: {
        source_type: "epub",
        source_id: f.owner.identity.sourceId,
        anchor: { kind: "sentence", index: remote },
        updated_at: null,
        is_completed: false,
      },
    });
    const send = vi.fn<ReadingBookmarkTransport["send"]>(async (request) => {
      if (send.mock.calls.length === 1) await firstSend;
      remote = request.anchor.index;
      version = "e".repeat(64);
      return {
        source_type: "epub",
        source_id: request.source_id,
        anchor: request.anchor,
        updated_at: null,
        is_completed: false,
        progress_version: version,
      };
    });
    f.transport.send = send;
    const controller = f.controller();
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope(f.owner.binding.scope);
    await controller.open();
    const unbind = bindReadingBookmarkSync(cache, f.owner.storage, f.transport);
    try {
      await vi.advanceTimersByTimeAsync(0);
      await controller.save(f.request(42));
      await vi.advanceTimersByTimeAsync(750);
      expect(send).toHaveBeenCalledTimes(1);
      // Network coordination must not hold the local storage transaction.
      await controller.save(f.request(43));
      expect((await readReadingBookmark(f.owner))?.value).toMatchObject({
        anchor: { index: 43 },
        pending: true,
      });
      await vi.advanceTimersByTimeAsync(750);
      controller.dispose();
      release();
      await vi.advanceTimersByTimeAsync(1);
      expect(send.mock.calls.map(([request]) => request.anchor.index)).toEqual([
        42, 43,
      ]);
      expect((await readReadingBookmark(f.owner))?.value).toMatchObject({
        anchor: { index: 43 },
        pending: false,
      });
    } finally {
      release();
      controller.dispose();
      unbind();
      cache.dispose();
    }
  });
  it("finishes an already accepted local navigation under its old account after retirement", async () => {
    const f = fixture();
    await saveReadingBookmark(f.owner, { kind: "sentence", index: 37 });
    f.transport.resolve = () => new Promise(() => {});
    const controller = f.controller();
    await controller.open();
    const saving = controller.save(f.request(42));
    f.retire();
    controller.dispose();
    await saving;
    expect([...f.rows.values()].some((raw) => raw.includes('"index":42'))).toBe(
      true,
    );
    expect(f.transport.send).not.toHaveBeenCalled();
  });
  it("serializes rapid navigation without mistaking its own queued writes for peer branches", async () => {
    const f = fixture();
    await saveReadingBookmark(f.owner, { kind: "sentence", index: 37 });
    f.transport.resolve = () => new Promise(() => {});
    const controller = f.controller();
    await controller.open();
    await Promise.all([
      controller.save(f.request(40)),
      controller.save(f.request(50)),
      controller.save(f.request(60)),
    ]);
    const result = (await readReadingBookmark(f.owner))!;
    expect(result.value.anchor.index).toBe(60);
    expect(result.value.alternatives).toBeUndefined();
    controller.dispose();
  });
  it("opens a durable position immediately without waiting for remote resume", async () => {
    const f = fixture();
    await saveReadingBookmark(f.owner, { kind: "sentence", index: 37 });
    f.transport.resolve = () => new Promise(() => {});
    const controller = f.controller();
    await controller.open();
    expect(controller.getSnapshot()).toMatchObject({
      ready: true,
      initialAnchor: { index: 37 },
      localFailure: false,
    });
    await controller.save(f.request(42));
    expect((await readReadingBookmark(f.owner))?.value.anchor.index).toBe(42);
    expect(controller.getSnapshot().initialAnchor?.index).toBe(37);
    controller.dispose();
  });
  it("reconciles on reconnect without jumping the active reader", async () => {
    const f = fixture();
    await saveReadingBookmark(f.owner, { kind: "sentence", index: 37 });
    const resolve = f.transport.resolve;
    f.transport.resolve = async () => {
      throw new Error("offline");
    };
    const active = f.controller();
    await active.open();
    f.transport.resolve = resolve;
    await active.sync();
    expect((await readReadingBookmark(f.owner))?.value).toMatchObject({
      anchor: { index: 80 },
      pending: false,
    });
    expect(active.getSnapshot().initialAnchor?.index).toBe(37);
    active.dispose();
    const reopened = f.controller();
    await reopened.open();
    expect(reopened.getSnapshot().initialAnchor?.index).toBe(80);
    reopened.dispose();
  });
  it("opens retained conflicting device positions at the server position without a chooser", async () => {
    const f = fixture();
    const saved = await saveReadingBookmark(f.owner, {
      kind: "sentence",
      index: 10,
    });
    await saveReadingBookmark(f.owner, { kind: "sentence", index: 2 }, null);
    const controller = f.controller();
    await controller.open();
    expect(controller.getSnapshot()).toMatchObject({
      ready: true,
      initialAnchor: { index: 80 },
      localFailure: false,
    });
    expect((await readReadingBookmark(f.owner))?.value).toMatchObject({
      anchor: { index: 80 },
      pending: false,
    });
    expect(
      (await readReadingBookmark(f.owner))?.value.alternatives,
    ).toBeUndefined();
    expect(f.transport.send).not.toHaveBeenCalled();
    expect(saved.value.anchor.index).toBe(10);
    controller.dispose();
  });
  it("keeps intentional navigation after slow reconciliation of an existing bookmark", async () => {
    vi.useFakeTimers();
    const f = fixture();
    await saveReadingBookmark(f.owner, { kind: "sentence", index: 10 });
    let finish!: (value: ReadingProgressResolution) => void;
    f.transport.resolve = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const controller = f.controller();
    const opening = controller.open();
    await vi.advanceTimersByTimeAsync(2_001);
    await opening;
    expect(controller.getSnapshot().initialAnchor?.index).toBe(10);
    f.transport.resolve = async (request) => f.resolution(request.anchor.index);
    finish(f.resolution(10));
    // Let the original background work complete without requesting a second
    // sync that would hide a stale controller head.
    await vi.advanceTimersByTimeAsync(1);
    await controller.save(f.request(3));
    expect(
      (await readReadingBookmark(f.owner))?.value.alternatives,
    ).toBeUndefined();
    expect(controller.getSnapshot().initialAnchor?.index).toBe(10);
    controller.dispose();
  });
  it("does not mistake a late server seed for a second device writer", async () => {
    vi.useFakeTimers();
    const f = fixture();
    let finish!: (value: ReadingProgressResolution) => void;
    f.transport.resolve = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const controller = f.controller();
    const opening = controller.open();
    await vi.advanceTimersByTimeAsync(2_001);
    await opening;
    expect(controller.getSnapshot().initialAnchor).toBeNull();
    f.transport.resolve = async (request) => f.resolution(request.anchor.index);
    finish(f.resolution(0));
    await controller.sync();
    await controller.save(f.request(3));
    expect(
      (await readReadingBookmark(f.owner))?.value.alternatives,
    ).toBeUndefined();
    expect(controller.getSnapshot().initialAnchor).toBeNull();
    controller.dispose();
  });
  it("keeps the unsaved position for direct local retry and stays quiet after recovery", async () => {
    const f = fixture();
    await saveReadingBookmark(f.owner, { kind: "sentence", index: 37 });
    f.transport.resolve = () => new Promise(() => {});
    const controller = f.controller();
    await controller.open();
    const set = f.owner.storage.setItem;
    f.owner.storage.setItem = async () => {
      throw new Error("quota path secret");
    };
    await controller.save(f.request(42));
    expect(controller.getSnapshot().localFailure).toBe(true);
    expect((await readReadingBookmark(f.owner))?.value.anchor.index).toBe(37);
    f.owner.storage.setItem = set;
    await controller.retryLocal();
    expect(controller.getSnapshot().localFailure).toBe(false);
    expect((await readReadingBookmark(f.owner))?.value.anchor.index).toBe(42);
    controller.dispose();
  });
  it("opens the primary device bookmark offline even when alternatives were retained", async () => {
    const f = fixture();
    await saveReadingBookmark(f.owner, { kind: "sentence", index: 10 });
    await saveReadingBookmark(f.owner, { kind: "sentence", index: 2 }, null);
    f.transport.resolve = async () => {
      throw new Error("offline");
    };
    const controller = f.controller();
    await controller.open();
    expect(controller.getSnapshot()).toMatchObject({
      ready: true,
      initialAnchor: { index: 2 },
      localFailure: false,
    });
    expect(
      (await readReadingBookmark(f.owner))?.value.alternatives,
    ).toHaveLength(1);
    expect(f.transport.send).not.toHaveBeenCalled();
    controller.dispose();
  });
  it("bounds first-device offline entry without saving a fabricated zero cursor", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.transport.resolve = () => new Promise(() => {});
    const controller = f.controller();
    const opening = controller.open();
    await vi.advanceTimersByTimeAsync(2_001);
    await opening;
    expect(controller.getSnapshot()).toMatchObject({
      ready: true,
      initialAnchor: null,
      localFailure: false,
    });
    expect(f.rows.size).toBe(0);
    expect(f.transport.send).not.toHaveBeenCalled();
    controller.dispose();
  });
  it("fences old account callbacks and saves without erasing their retained bookmark", async () => {
    const f = fixture();
    await saveReadingBookmark(f.owner, { kind: "sentence", index: 37 });
    const controller = f.controller();
    await controller.open();
    f.retire();
    await controller.save(f.request(42));
    await controller.sync();
    expect([...f.rows.values()].some((raw) => raw.includes('"index":42'))).toBe(
      false,
    );
    expect(f.transport.send).not.toHaveBeenCalled();
    controller.dispose();
  });
});
