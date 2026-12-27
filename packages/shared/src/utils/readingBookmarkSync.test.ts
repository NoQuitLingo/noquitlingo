import { describe, expect, it, vi } from "vitest";
import type {
  ReadingProgressResolution,
  ReadingProgressReplayRequest,
} from "@noquitlingo/api";
import { createCacheScope } from "../clientCache/identity";
import { createReadingProgressBinding } from "./readingProgressBinding";
import {
  readReadingBookmark,
  saveReadingBookmark,
  type ReadingBookmarkOwner,
} from "./readingBookmarkStore";
import {
  syncReadingBookmark,
  type ReadingBookmarkTransport,
} from "./readingBookmarkSync";

function fixture(sourceType: "epub" | "plain_text" = "epub") {
  const rows = new Map<string, string>();
  const owner: ReadingBookmarkOwner = {
    storage: {
      getItem: async (key) => rows.get(key) ?? null,
      setItem: async (key, raw) => {
        rows.set(key, raw);
      },
      removeItem: async (key) => {
        rows.delete(key);
      },
      readReadingProgressKeys: () => [...rows.keys()],
    },
    binding: createReadingProgressBinding(
      createCacheScope("https://reading.test", "a"),
      () => true,
    ),
    identity: {
      sourceType,
      sourceId: `${sourceType}:book:0`,
      coreRevision: "a".repeat(64),
      documentRevision: "b".repeat(64),
      kind: "sentence",
      total: 100,
    },
    signal: new AbortController().signal,
  };
  let remote: number | null = null,
    version = "c".repeat(64),
    lostAck = false;
  const resolve = vi.fn<ReadingBookmarkTransport["resolve"]>(
    async (request) =>
      ({
        ...request,
        source_type: sourceType,
        requested_source_id: request.source_id,
        total: 100,
        document_revision: owner.identity.documentRevision,
        // The real backend binds this token to the requested/mapped anchor.
        content_version: request.anchor.index.toString(16).padStart(64, "0"),
        progress_version: version,
        progress: {
          source_type: sourceType,
          source_id: request.source_id,
          anchor: remote === null ? null : { kind: "sentence", index: remote },
          updated_at: null,
          is_completed: false,
        },
      }) satisfies ReadingProgressResolution,
  );
  const send = vi.fn<ReadingBookmarkTransport["send"]>(
    async (request: ReadingProgressReplayRequest) => {
      if (
        request.content_version !==
        request.anchor.index.toString(16).padStart(64, "0")
      )
        throw { status: 409 };
      if (
        request.progress_version !== version &&
        request.anchor.index !== remote
      )
        throw { status: 409 };
      remote = request.anchor.index;
      version = "e".repeat(64);
      if (lostAck) {
        lostAck = false;
        throw new Error("offline");
      }
      return {
        source_type: sourceType,
        source_id: request.source_id,
        anchor: request.anchor,
        updated_at: null,
        progress_version: version,
        is_completed: request.is_completed ?? false,
      };
    },
  );
  return {
    owner,
    rows,
    transport: { resolve, send },
    setRemote: (index: number, next = "f") => {
      remote = index;
      version = next.repeat(64);
    },
    loseAck: () => {
      lostAck = true;
    },
  };
}
describe.each(["epub", "plain_text"] as const)(
  "%s Reading bookmark sync",
  (sourceType) => {
    it("accepts forward and backward navigation with anchor-bound content versions", async () => {
      const f = fixture(sourceType);
      await syncReadingBookmark(f.owner, f.transport);
      await saveReadingBookmark(f.owner, { kind: "sentence", index: 1 });
      await syncReadingBookmark(f.owner, f.transport);
      await saveReadingBookmark(f.owner, { kind: "sentence", index: 0 });
      await syncReadingBookmark(f.owner, f.transport);
      expect(
        f.transport.send.mock.calls.map(([request]) => request.anchor.index),
      ).toEqual([1, 0]);
      expect((await readReadingBookmark(f.owner))?.value).toMatchObject({
        anchor: { index: 0 },
        pending: false,
      });
    });
    it("replays an unknown ACK before staging newer navigation", async () => {
      const f = fixture(sourceType);
      await saveReadingBookmark(f.owner, { kind: "sentence", index: 37 });
      f.loseAck();
      await expect(syncReadingBookmark(f.owner, f.transport)).rejects.toThrow(
        "offline",
      );
      await saveReadingBookmark(f.owner, { kind: "sentence", index: 51 });
      await syncReadingBookmark(f.owner, f.transport);
      expect(f.transport.send.mock.calls.map(([r]) => r.anchor.index)).toEqual([
        37, 37, 51,
      ]);
      expect(f.transport.send.mock.calls[1][0]).toEqual(
        f.transport.send.mock.calls[0][0],
      );
      expect(f.transport.send.mock.calls[2][0].progress_version).toBe(
        "e".repeat(64),
      );
      expect((await readReadingBookmark(f.owner))?.value).toMatchObject({
        anchor: { index: 51 },
        pending: false,
      });
    });
    it("automatically resumes the server without writing over independent progress", async () => {
      const f = fixture(sourceType);
      await saveReadingBookmark(f.owner, { kind: "sentence", index: 37 });
      f.setRemote(80);
      const result = await syncReadingBookmark(f.owner, f.transport);
      expect(result?.value.conflict).toBeUndefined();
      expect(result?.value.anchor.index).toBe(80);
      expect(result?.value.pending).toBe(false);
      expect(f.transport.send).not.toHaveBeenCalled();
    });
    it("retires a rejected intent without rebasing and resending it", async () => {
      const f = fixture(sourceType);
      await saveReadingBookmark(f.owner, { kind: "sentence", index: 37 });
      f.loseAck();
      await expect(syncReadingBookmark(f.owner, f.transport)).rejects.toThrow(
        "offline",
      );
      f.setRemote(80);
      await syncReadingBookmark(f.owner, f.transport);
      await syncReadingBookmark(f.owner, f.transport);
      expect(f.transport.send).toHaveBeenCalledTimes(2);
      expect((await readReadingBookmark(f.owner))?.value).toMatchObject({
        anchor: { index: 80 },
        pending: false,
      });
      expect(
        [...f.rows.keys()].some((key) =>
          key.includes("content-progress-pending"),
        ),
      ).toBe(false);
    });
    it("handles a server race with one rejected POST and no forced overwrite", async () => {
      const f = fixture(sourceType);
      await syncReadingBookmark(f.owner, f.transport);
      await saveReadingBookmark(f.owner, { kind: "sentence", index: 10 });
      f.transport.send.mockImplementationOnce(async () => {
        f.setRemote(2);
        throw { status: 409 };
      });
      const result = await syncReadingBookmark(f.owner, f.transport);
      expect(result?.value).toMatchObject({
        anchor: { index: 2 },
        pending: false,
      });
      await syncReadingBookmark(f.owner, f.transport);
      expect(f.transport.send).toHaveBeenCalledTimes(1);
    });
    it("uses server progress for independent device alternatives without replaying either", async () => {
      const f = fixture(sourceType);
      f.setRemote(2);
      await saveReadingBookmark(f.owner, { kind: "sentence", index: 2 });
      await saveReadingBookmark(f.owner, { kind: "sentence", index: 10 }, null);
      const result = await syncReadingBookmark(f.owner, f.transport);
      expect(result?.value).toMatchObject({
        anchor: { index: 2 },
        pending: false,
      });
      expect(result?.value.alternatives).toBeUndefined();
      expect(f.transport.send).not.toHaveBeenCalled();
    });
    it.each([401, 403, 404])(
      "never treats access denial %s as reconciliation",
      async (status) => {
        const f = fixture(sourceType);
        const saved = await saveReadingBookmark(f.owner, {
          kind: "sentence",
          index: 10,
        });
        f.transport.resolve.mockRejectedValueOnce({ status });
        await expect(
          syncReadingBookmark(f.owner, f.transport),
        ).rejects.toMatchObject({ status });
        expect((await readReadingBookmark(f.owner))?.raw).toBe(saved.raw);
        expect(f.transport.send).not.toHaveBeenCalled();
      },
    );
    it("retires an old-document receipt only after saving the validated replacement's server position", async () => {
      const f = fixture(sourceType);
      await saveReadingBookmark(f.owner, { kind: "sentence", index: 37 });
      f.loseAck();
      await expect(syncReadingBookmark(f.owner, f.transport)).rejects.toThrow(
        "offline",
      );
      f.owner.identity = {
        ...f.owner.identity,
        coreRevision: "1".repeat(64),
        documentRevision: "2".repeat(64),
      };
      f.setRemote(2);
      f.transport.resolve.mockClear();
      const result = await syncReadingBookmark(f.owner, f.transport);
      expect(result?.value).toMatchObject({
        anchor: { index: 2 },
        pending: false,
      });
      expect(
        f.transport.resolve.mock.calls.map(([request]) => request.anchor.index),
      ).toEqual([0]);
      expect(f.transport.send).toHaveBeenCalledTimes(1);
      expect(
        [...f.rows.keys()].some((key) =>
          key.includes("content-progress-pending"),
        ),
      ).toBe(false);
    });
    it("does not reinterpret an ordinal against replacement content", async () => {
      const f = fixture(sourceType);
      const saved = await saveReadingBookmark(f.owner, {
        kind: "sentence",
        index: 10,
      });
      const resolution = await f.transport.resolve(
        {
          source_type: sourceType,
          source_id: f.owner.identity.sourceId,
          anchor: saved.value.anchor,
        },
        f.owner.signal,
      );
      f.transport.resolve.mockResolvedValueOnce({
        ...resolution,
        document_revision: "f".repeat(64),
      });
      await expect(
        syncReadingBookmark(f.owner, f.transport),
      ).rejects.toMatchObject({ code: "revision-changed" });
      expect((await readReadingBookmark(f.owner))?.raw).toBe(saved.raw);
      expect(f.transport.send).not.toHaveBeenCalled();
    });
    it("does no HTTP when local navigation failed to persist", async () => {
      const f = fixture(sourceType);
      f.owner.storage.setItem = async () => {
        throw new Error("quota");
      };
      await expect(
        saveReadingBookmark(f.owner, { kind: "sentence", index: 37 }),
      ).rejects.toThrow("quota");
      expect(f.transport.send).not.toHaveBeenCalled();
    });
  },
);
