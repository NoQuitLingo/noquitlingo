import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ReadingProgressResolution,
  ContentProgressResponse,
} from "@noquitlingo/api";
import { createCacheScope } from "../clientCache/identity";
import { createReadingProgressBinding } from "./readingProgressBinding";
import {
  readReadingProgressOutbox,
  writeReadingProgressOutbox,
} from "./readingProgressOutbox";
import {
  acknowledgeReadingBookmark,
  acceptRemoteReadingBookmark,
  observeReadingBookmark,
  readReadingBookmark,
  recoverReadingBookmarkConfirmation,
  restoreReadingBookmarkIfAbsent,
  saveReadingBookmark,
  stageReadingBookmark,
  type ReadingBookmarkOwner,
} from "./readingBookmarkStore";

const rows = new Map<string, string>();
let current = true;
const storage = {
  getItem: vi.fn(async (key: string) => rows.get(key) ?? null),
  setItem: vi.fn(async (key: string, raw: string) => {
    rows.set(key, raw);
  }),
  removeItem: vi.fn(async (key: string) => {
    rows.delete(key);
  }),
};
const binding = createReadingProgressBinding(
  createCacheScope("https://reading.test", "reader"),
  () => current,
);
const owner = (
  sourceType: "epub" | "plain_text" = "epub",
): ReadingBookmarkOwner => ({
  storage,
  binding,
  signal: new AbortController().signal,
  identity: {
    sourceType,
    sourceId: `${sourceType}:book:0`,
    coreRevision: "a".repeat(64),
    documentRevision: "b".repeat(64),
    kind: "sentence",
    total: 100,
  },
});
function resolution(
  o: ReadingBookmarkOwner,
  index: number,
  remote: number | null = null,
  version = "c",
): ReadingProgressResolution {
  return {
    source_type: o.identity.sourceType,
    source_id: o.identity.sourceId,
    requested_source_id: o.identity.sourceId,
    anchor: { kind: o.identity.kind, index },
    total: 100,
    document_revision: o.identity.documentRevision,
    content_version: "d".repeat(64),
    progress_version: version.repeat(64),
    progress: {
      source_type: o.identity.sourceType,
      source_id: o.identity.sourceId,
      anchor: remote === null ? null : { kind: o.identity.kind, index: remote },
      updated_at: null,
      is_completed: false,
    },
  };
}
function ack(o: ReadingBookmarkOwner, index: number): ContentProgressResponse {
  return {
    source_type: o.identity.sourceType,
    source_id: o.identity.sourceId,
    anchor: { kind: o.identity.kind, index },
    progress_version: "e".repeat(64),
    updated_at: null,
  };
}
const pending = (o: ReadingBookmarkOwner) =>
  readReadingProgressOutbox(
    storage,
    binding,
    o.identity.sourceType,
    o.identity.sourceId,
  );
async function prepared(o: ReadingBookmarkOwner, index: number) {
  const saved = await saveReadingBookmark(o, { kind: o.identity.kind, index });
  const remote = resolution(o, index);
  const observed = await observeReadingBookmark(o, saved, remote);
  return (await stageReadingBookmark(o, observed.bookmark!, remote))!;
}
beforeEach(() => {
  rows.clear();
  current = true;
  vi.clearAllMocks();
});

describe.each(["epub", "plain_text"] as const)(
  "%s durable Reading bookmarks",
  (sourceType) => {
    it("restores only an absent canonical row while leaving the original legacy receipt byte-identical", async () => {
      const o = owner(sourceType);
      const legacy = await writeReadingProgressOutbox(storage, binding, {
        source_type: sourceType,
        source_id: o.identity.sourceId,
        anchor: { kind: "sentence", index: 1 },
      });
      const restored = await restoreReadingBookmarkIfAbsent(o, {
        kind: "sentence",
        index: 1,
      });
      expect(restored.value).toMatchObject({
        identity: o.identity,
        anchor: { index: 1 },
        pending: true,
        basis: null,
      });
      expect((await pending(o))?.raw).toBe(legacy.raw);
      const once = await restoreReadingBookmarkIfAbsent(o, {
        kind: "sentence",
        index: 50,
      });
      expect(once.raw).toBe(restored.raw);
      expect(once.value.alternatives).toBeUndefined();
    });
    it("returns a concurrently saved intentional zero rather than stale restoration progress", async () => {
      const o = owner(sourceType);
      const [intentional, restored] = await Promise.all([
        saveReadingBookmark(o, { kind: "sentence", index: 0 }),
        restoreReadingBookmarkIfAbsent(o, { kind: "sentence", index: 37 }),
      ]);
      expect(restored.raw).toBe(intentional.raw);
      expect((await readReadingBookmark(o))?.value.anchor.index).toBe(0);
      expect(storage.setItem).toHaveBeenCalledOnce();
    });
    it("does not turn restoration disk failure, retirement or an exact-document mismatch into success", async () => {
      const o = owner(sourceType);
      storage.setItem.mockRejectedValueOnce(new Error("disk unavailable"));
      await expect(
        restoreReadingBookmarkIfAbsent(o, { kind: "sentence", index: 1 }),
      ).rejects.toThrow("disk unavailable");
      expect(await readReadingBookmark(o)).toBeNull();
      const existing = await saveReadingBookmark(o, {
        kind: "sentence",
        index: 0,
      });
      await expect(
        restoreReadingBookmarkIfAbsent(
          {
            ...o,
            identity: { ...o.identity, documentRevision: "f".repeat(64) },
          },
          { kind: "sentence", index: 1 },
        ),
      ).rejects.toThrow("Invalid Reading bookmark");
      current = false;
      await expect(
        restoreReadingBookmarkIfAbsent(o, { kind: "sentence", index: 1 }),
      ).rejects.toThrow("retired");
      current = true;
      expect((await readReadingBookmark(o))!.raw).toBe(existing.raw);
    });
    it("preserves independent local readers without clock or highest-index ordering", async () => {
      const o = owner(sourceType);
      await prepared(o, 37);
      const shared = (await readReadingBookmark(o))!;
      const first = await saveReadingBookmark(
        o,
        { kind: "sentence", index: 50 },
        shared,
      );
      const second = await saveReadingBookmark(
        o,
        { kind: "sentence", index: 70 },
        shared,
      );
      expect(
        second.value.alternatives?.map((value) => value.anchor.index),
      ).toEqual([50]);
      const continued = await saveReadingBookmark(
        o,
        { kind: "sentence", index: 60 },
        first,
      );
      expect(
        continued.value.alternatives?.map((value) => value.anchor.index),
      ).toEqual([70]);
      const remote = resolution(o, 60);
      const observed = await observeReadingBookmark(o, continued, remote);
      expect(observed.conflict).toBe(true);
      expect(
        await stageReadingBookmark(o, observed.bookmark!, remote),
      ).toBeNull();
      const chosen = await acceptRemoteReadingBookmark(
        o,
        observed.bookmark!,
        await pending(o),
        remote,
      );
      expect(chosen.value.anchor.index).toBe(0);
      expect(chosen.value.alternatives).toBeUndefined();
    });
    it("resumes offline after ACK, independently of the pending outbox and cache", async () => {
      const o = owner(sourceType);
      const intent = await prepared(o, 37);
      expect(await acknowledgeReadingBookmark(o, intent, ack(o, 37))).toBe(
        true,
      );
      expect(await pending(o)).toBeNull();
      const reopened = await readReadingBookmark(owner(sourceType));
      expect(reopened?.value.anchor.index).toBe(37);
      expect(reopened?.value.pending).toBe(false);
      expect([...rows.keys()]).toEqual([reopened!.key]);
    });
    it("preserves a newer A-B-A navigation while acknowledging its frozen ancestor", async () => {
      const o = owner(sourceType);
      const intent = await prepared(o, 37);
      await saveReadingBookmark(o, { kind: "sentence", index: 42 });
      const newest = await saveReadingBookmark(o, {
        kind: "sentence",
        index: 37,
      });
      expect((await pending(o))?.raw).toBe(intent.raw);
      await acknowledgeReadingBookmark(o, intent, ack(o, 37));
      const saved = (await readReadingBookmark(o))!.value;
      expect(saved.writeId).toBe(newest.value.writeId);
      expect(saved.pending).toBe(true);
      expect(saved.basis?.progress_version).toBe("e".repeat(64));
    });
    it("does not overwrite a competing remote position without a known basis", async () => {
      const o = owner(sourceType);
      const saved = await saveReadingBookmark(o, {
        kind: "sentence",
        index: 37,
      });
      const remote = resolution(o, 37, 80);
      const observed = await observeReadingBookmark(o, saved, remote);
      expect(observed.conflict).toBe(true);
      expect(observed.bookmark?.value.conflict?.progress.anchor?.index).toBe(
        80,
      );
      expect(
        await stageReadingBookmark(o, observed.bookmark!, remote),
      ).toBeNull();
      expect(await pending(o)).toBeNull();
    });
    it("records server reconciliation before retiring intent, even across failure/restart", async () => {
      const o = owner(sourceType);
      const intent = await prepared(o, 37);
      const captured = (await readReadingBookmark(o))!;
      storage.removeItem.mockRejectedValueOnce(new Error("disk fault"));
      await expect(
        acceptRemoteReadingBookmark(
          o,
          captured,
          intent,
          resolution(o, 37, 80, "f"),
        ),
      ).rejects.toThrow("disk fault");
      expect((await pending(o))?.raw).toBe(intent.raw);
      await recoverReadingBookmarkConfirmation(owner(sourceType));
      expect(await pending(o)).toBeNull();
      const reopened = (await readReadingBookmark(o))!.value;
      expect(reopened.anchor.index).toBe(80);
      expect(reopened.pending).toBe(false);
    });
    it("retains the ACK confirmation through a failure to remove the outbox", async () => {
      const o = owner(sourceType);
      const intent = await prepared(o, 37);
      storage.removeItem.mockRejectedValueOnce(new Error("disk fault"));
      await expect(
        acknowledgeReadingBookmark(o, intent, ack(o, 37)),
      ).rejects.toThrow("disk fault");
      await saveReadingBookmark(o, { kind: "sentence", index: 50 });
      await recoverReadingBookmarkConfirmation(owner(sourceType));
      expect(await pending(o)).toBeNull();
      expect((await readReadingBookmark(o))?.value).toMatchObject({
        anchor: { index: 50 },
        pending: true,
        basis: { progress_version: "e".repeat(64) },
      });
    });
    it("does not let a late resolution overwrite newer navigation or a completed ACK", async () => {
      const o = owner(sourceType);
      const first = await readReadingBookmark(o);
      const intent = await prepared(o, 37);
      await acknowledgeReadingBookmark(o, intent, ack(o, 37));
      expect(
        (await observeReadingBookmark(o, first, resolution(o, 0, 4))).obsolete,
      ).toBe(true);
      expect((await readReadingBookmark(o))?.value.anchor.index).toBe(37);
    });
    it("keeps completion when moving backwards and retains legacy in-flight receipts", async () => {
      const o = owner(sourceType);
      await saveReadingBookmark(o, { kind: "sentence", index: 99 });
      const latest = await saveReadingBookmark(o, {
        kind: "sentence",
        index: 7,
      });
      expect(latest.value.completed).toBe(true);
      const legacy = await writeReadingProgressOutbox(storage, binding, {
        source_type: sourceType,
        source_id: o.identity.sourceId,
        anchor: { kind: "sentence", index: 20 },
      });
      const remote = resolution(o, 7);
      const observed = await observeReadingBookmark(o, latest, remote);
      expect(
        (await stageReadingBookmark(o, observed.bookmark!, remote))?.raw,
      ).toBe(legacy.raw);
      expect((await readReadingBookmark(o))?.value.anchor.index).toBe(7);
    });
    it("fails closed on a changed document, changed choice slots and retired account", async () => {
      const o = owner(sourceType);
      const intent = await prepared(o, 37);
      const captured = (await readReadingBookmark(o))!;
      expect(() =>
        observeReadingBookmark(o, captured, {
          ...resolution(o, 37),
          document_revision: "f".repeat(64),
        }),
      ).toThrow("document changed");
      await saveReadingBookmark(o, { kind: "sentence", index: 50 });
      await expect(
        acceptRemoteReadingBookmark(o, captured, intent, resolution(o, 37, 80)),
      ).rejects.toMatchObject({ code: "obsolete" });
      current = false;
      await expect(
        saveReadingBookmark(o, { kind: "sentence", index: 60 }),
      ).rejects.toThrow("retired");
      expect(rows.get(captured.key)).toContain('"index":50');
    });
  },
);
