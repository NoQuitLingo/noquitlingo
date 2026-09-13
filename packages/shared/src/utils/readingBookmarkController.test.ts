import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReadingProgressResolution } from "@lumoralingo/api";
import { createCacheScope } from "../clientCache/identity";
import { createReadingProgressBinding } from "./readingProgressBinding";
import { createReadingBookmarkController } from "./readingBookmarkController";
import {
  observeReadingBookmark,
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
  it("defers a late conflict until the next entry instead of interrupting the reader", async () => {
    const f = fixture();
    await saveReadingBookmark(f.owner, { kind: "sentence", index: 37 });
    const active = f.controller();
    await active.open();
    await active.sync();
    expect(
      (await readReadingBookmark(f.owner))?.value.conflict?.progress.anchor
        ?.index,
    ).toBe(80);
    expect(active.getSnapshot().entryConflict).toBeNull();
    expect(active.getSnapshot().initialAnchor?.index).toBe(37);
    active.dispose();
    const reopened = f.controller();
    await reopened.open();
    expect(reopened.getSnapshot().entryConflict?.remoteIndex).toBe(80);
    reopened.dispose();
  });
  it("requires a fresh conditional entry choice and does not jump the old viewport", async () => {
    const f = fixture();
    const saved = await saveReadingBookmark(f.owner, {
      kind: "sentence",
      index: 37,
    });
    await observeReadingBookmark(f.owner, saved, f.resolution());
    const controller = f.controller();
    await controller.open();
    await controller
      .getSnapshot()
      .entryConflict!.choose("remote", new AbortController().signal);
    expect((await readReadingBookmark(f.owner))?.value).toMatchObject({
      anchor: { index: 80 },
      pending: false,
    });
    expect(controller.getSnapshot().initialAnchor?.index).toBe(37);
    controller.dispose();
    const reopened = f.controller();
    await reopened.open();
    expect(reopened.getSnapshot().initialAnchor?.index).toBe(80);
    reopened.dispose();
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
  it("bounds first-device offline entry without saving a fabricated zero cursor", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.transport.resolve = () => new Promise(() => {});
    const controller = f.controller();
    const opening = controller.open();
    await vi.advanceTimersByTimeAsync(1_001);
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
