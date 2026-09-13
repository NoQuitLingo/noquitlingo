import { describe, expect, it, vi } from "vitest";
import type {
  ReadingProgressResolution,
  ReadingProgressReplayRequest,
} from "@lumoralingo/api";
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
        is_completed: request.is_completed,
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
    it("records an entry conflict without writing over independent progress", async () => {
      const f = fixture(sourceType);
      await saveReadingBookmark(f.owner, { kind: "sentence", index: 37 });
      f.setRemote(80);
      const result = await syncReadingBookmark(f.owner, f.transport);
      expect(result?.value.conflict?.progress.anchor?.index).toBe(80);
      expect(result?.value.anchor.index).toBe(37);
      expect(f.transport.send).not.toHaveBeenCalled();
    });
    it("retains a rejected intent instead of rebasing it on a fresh resolution", async () => {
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
      expect(
        (await readReadingBookmark(f.owner))?.value.conflict?.progress.anchor
          ?.index,
      ).toBe(80);
      expect(
        [...f.rows.values()].some((raw) =>
          raw.includes('"replay_rejected":true'),
        ),
      ).toBe(true);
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
