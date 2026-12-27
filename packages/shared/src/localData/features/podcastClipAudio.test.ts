import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import type { PodcastClipAudio } from "@noquitlingo/api";
import { createCacheScope } from "../../clientCache/identity";
import type { NavigationRequest } from "../../clientCache/resources/navigation";
import type { LocalReadContext } from "../contracts";
import { createIndexedDbLocalDataStorage } from "../indexedDbStorage";
import { projectedRecord } from "../records";
import { LocalDataRuntime } from "../runtime";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import {
  clipAudioIdentity,
  createPodcastClipAudioOwner,
  PODCAST_CLIP_MAX_BYTES,
  type PodcastClipAudioStorage,
} from "./podcastClipAudio";

const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const sha256 = async (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const bytes = new Uint8Array(32).fill(7);
const hash = createHash("sha256").update(bytes).digest("hex");
const scope = createCacheScope("https://clip-audio.test", "a");
const audio = (assetId = 2, assetHash = hash) => ({
  asset_id: assetId,
  asset_sha256: assetHash,
});
const clip = audio();
const retention = (value: PodcastClipAudio) => ({
  kind: "revision" as const,
  key: `podcast-review-audio/${value.asset_id}/v1`,
  revision: value.asset_sha256,
  etag: `"${value.asset_sha256}"`,
});
const headersFor = (value: PodcastClipAudio) => ({
  "Content-Type": "audio/mp4",
  "Content-Length": String(bytes.length),
  "Cache-Control": "private, max-age=0",
  "X-NoQuitLingo-Local-Retention": "v1",
  "X-NoQuitLingo-Content-Key": retention(value).key,
  "X-NoQuitLingo-Content-Revision": value.asset_sha256!,
  ETag: retention(value).etag,
});
const keyFor = async (value: PodcastClipAudio, ownerScope = scope) =>
  `${await sha256(new TextEncoder().encode(ownerScope))}-${value.asset_id}-${value.asset_sha256}.m4a`;
function audioRecord(
  value: PodcastClipAudio,
  key: string,
  length: number,
  order = "0000000000000000",
) {
  return projectedRecord(
    "resource-snapshots",
    clipAudioIdentity(value),
    {
      key,
      bytes: length,
      mime: "audio/mp4",
      retention: retention(value),
    },
    { parent: "clip:audio", order, revision: value.asset_sha256 },
  );
}
const audioRows = async (context: LocalReadContext) =>
  (
    await context.query({
      collection: "resource-snapshots",
      parent: "clip:audio",
      limit: 200,
    })
  ).records;

for (const adapter of ["sqlite", "indexeddb"] as const)
  describe(`Podcast Clip audio on ${adapter}`, () => {
    async function fixture() {
      vi.stubGlobal("BroadcastChannel", undefined);
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      const sql =
        adapter === "sqlite" ? await createLocalSqliteFixture() : undefined;
      if (sql) cleanup.push(sql.close);
      const storage =
        sql?.storage ??
        (await createIndexedDbLocalDataStorage(new IDBFactory()));
      const runtime = new LocalDataRuntime(async () => storage);
      runtime.setAvailable(false);
      runtime.setScope(scope);
      cleanup.push(() => runtime.dispose());
      const context = await runtime.context();
      // Null is a budget-only file placeholder, never evidence of verified bytes.
      // A read of a placeholder fails: ready/open must use real hash-matching data.
      const memory = new Map<string, Uint8Array | null>();
      const files = {
        read: vi.fn(async (key: string) => {
          const data = memory.get(key);
          if (data === null)
            throw new Error("budget-only file has no readable bytes");
          return data?.slice() ?? null;
        }),
        write: vi.fn(async (key: string, data: Uint8Array) => {
          memory.set(key, data.slice());
        }),
        remove: vi.fn(async (key: string) => {
          memory.delete(key);
        }),
        list: vi.fn(async (prefix: string) =>
          [...memory.keys()].filter((key) => key.startsWith(prefix)),
        ),
        open: vi.fn(async (key: string) =>
          memory.has(key) ? { uri: `memory:${key}`, release: vi.fn() } : null,
        ),
      };
      const audioStorage: PodcastClipAudioStorage = { sha256, files };
      const request = vi.fn<NavigationRequest>(
        async (path) =>
          new Response(bytes.slice(), {
            headers: headersFor(audio(Number(path.split("/").at(-1)))),
          }),
      );
      const owner = createPodcastClipAudioOwner(audioStorage, request);
      return { context, owner, memory, files, request };
    }

    it("repairs corrupt retained bytes only on explicit preparation and publishes one scoped identity", async () => {
      const { context, owner, memory, files, request } = await fixture();
      const key = await keyFor(clip);
      await owner.prepare(context, clip);
      memory.set(key, new Uint8Array(bytes.length));
      request.mockClear();
      expect(await owner.ready(context, clip)).toBe(false);
      await expect(
        owner.open(context, clip, { localOnly: true }),
      ).rejects.toThrow("missing");
      expect(request).not.toHaveBeenCalled();
      expect(files.open).not.toHaveBeenCalled();

      const commit = vi.spyOn(context, "commit");
      files.read.mockClear();
      await owner.prepare(context, clip);
      expect(request).toHaveBeenCalledExactlyOnceWith(
        `/api/podcast-review/assets/${clip.asset_id}`,
        {
          signal: expect.any(AbortSignal),
          headers: { Accept: "audio/mp4" },
        },
      );
      // The downloaded file must be reopened before its metadata is published.
      expect(files.read.mock.calls.at(-1)).toEqual([key]);
      expect(files.read.mock.invocationCallOrder.at(-1)!).toBeLessThan(
        commit.mock.invocationCallOrder[0],
      );
      expect(memory.get(key)).toEqual(bytes);
      expect(await owner.ready(context, clip)).toBe(true);
      const lease = await owner.open(context, clip, { localOnly: true });
      try {
        expect(lease.uri).toBe(`memory:${key}`);
      } finally {
        lease.release();
      }
      await owner.prepare(context, clip);
      expect(request).toHaveBeenCalledTimes(1);
      const rows = await audioRows(context);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: clipAudioIdentity(clip),
        revision: hash,
        value: {
          key,
          bytes: bytes.length,
          mime: "audio/mp4",
          retention: retention(clip),
        },
      });
    });

    it.each([
      [
        "oversized Content-Length",
        "Content-Length",
        String(PODCAST_CLIP_MAX_BYTES + 1),
        "invalid-data",
      ],
      ["missing MIME", "Content-Type", null, "invalid-data"],
      [
        "wrong MIME",
        "Content-Type",
        "application/octet-stream",
        "invalid-data",
      ],
      [
        "missing retention",
        "X-NoQuitLingo-Local-Retention",
        null,
        "invalid-data",
      ],
      [
        "wrong retention key",
        "X-NoQuitLingo-Content-Key",
        "podcast-review-audio/99/v1",
        "invalid-response",
      ],
      [
        "wrong retention revision",
        "X-NoQuitLingo-Content-Revision",
        "a".repeat(64),
        "invalid-response",
      ],
    ] as const)(
      "rejects %s before reading the body, writing files or publishing metadata",
      async (_name, header, value, error) => {
        const { context, owner, memory, files, request } = await fixture();
        const headers = new Headers(headersFor(clip));
        if (value === null) headers.delete(header);
        else headers.set(header, value);
        const response = new Response(null, { headers });
        // A controlled body avoids ReadableStream's eager pulling. Accessing a
        // reader or the arrayBuffer fallback would be an observable contract breach.
        const getReader = vi.fn(() => {
          throw new Error("body must not be read");
        });
        const cancel = vi.fn(async () => undefined);
        Object.defineProperty(response, "body", {
          value: { getReader, cancel },
        });
        const arrayBuffer = vi.spyOn(response, "arrayBuffer");
        request.mockResolvedValue(response);
        const commit = vi.spyOn(context, "commit");
        await expect(owner.prepare(context, clip)).rejects.toThrow(error);
        expect(getReader).not.toHaveBeenCalled();
        expect(arrayBuffer).not.toHaveBeenCalled();
        expect(files.write).not.toHaveBeenCalled();
        expect(commit).not.toHaveBeenCalled();
        expect(memory.size).toBe(0);
        expect(await audioRows(context)).toEqual([]);
        expect(await owner.ready(context, clip)).toBe(false);
      },
    );

    it("refuses background eviction at 128MiB and evicts the oldest unprotected asset in the foreground", async () => {
      const { context, owner, memory, files, request } = await fixture();
      // Eight individually valid 16MiB records fill the byte budget. Only asset 12
      // is opened; its real bytes are allocated and hashed. The other seven files
      // model existence and accounting only, and are never read or claimed ready.
      const leasedBytes = new Uint8Array(PODCAST_CLIP_MAX_BYTES).fill(9);
      const retainedHash = await sha256(leasedBytes);
      const assets = Array.from({ length: 8 }, (_, index) =>
        audio(index + 10, retainedHash),
      );
      const keys = await Promise.all(assets.map((value) => keyFor(value)));
      keys.forEach((key, index) =>
        memory.set(key, index === 2 ? leasedBytes : null),
      );
      await context.commit({
        origin: "remote",
        upserts: [
          ...assets.map((value, index) =>
            audioRecord(
              value,
              keys[index],
              PODCAST_CLIP_MAX_BYTES,
              String(index).padStart(16, "0"),
            ),
          ),
          projectedRecord("resource-snapshots", "clip:active:new", {
            id: "active",
          }),
          projectedRecord("review-sessions", "active", {
            session: { status: "active", items: [{ clip: assets[0] }] },
            head: null,
          }),
          projectedRecord("resource-snapshots", "clip:active:due", {
            id: "completed",
          }),
          projectedRecord("review-sessions", "completed", {
            session: { status: "completed", items: [{ clip: assets[1] }] },
            head: "pending-answer",
          }),
        ],
      });
      const before = await audioRows(context);
      expect(
        before.reduce(
          (sum, row) => sum + Number((row.value as { bytes: number }).bytes),
          0,
        ),
      ).toBe(128 * 1024 * 1024);
      const lease = await owner.open(context, assets[2], { localOnly: true });
      try {
        const commit = vi.spyOn(context, "commit");
        await expect(
          owner.prepare(context, clip, { evict: false }),
        ).rejects.toThrow("missing");
        expect(files.remove).not.toHaveBeenCalled();
        expect(files.write).not.toHaveBeenCalled();
        expect(commit).not.toHaveBeenCalled();
        expect([...memory.keys()]).toEqual(keys);
        expect(await audioRows(context)).toEqual(before);
        expect(await owner.ready(context, clip)).toBe(false);

        await owner.prepare(context, clip, { evict: true });
        expect(files.remove).toHaveBeenCalledExactlyOnceWith(keys[3]);
        expect(memory.has(keys[3])).toBe(false);
        for (const index of [0, 1, 2, 4, 5, 6, 7])
          expect(memory.has(keys[index])).toBe(true);
        const rows = await audioRows(context);
        expect(rows).toHaveLength(8);
        expect(rows.map((row) => row.id)).toContain(clipAudioIdentity(clip));
        expect(rows.map((row) => row.id)).not.toContain(
          clipAudioIdentity(assets[3]),
        );
        expect(await owner.ready(context, clip)).toBe(true);
        expect(await owner.ready(context, assets[2])).toBe(true);
        expect(request).toHaveBeenCalledTimes(2);
      } finally {
        lease.release();
      }
    });

    it("cleans only unreferenced same-scope files and keeps orphaned playback files until lease release", async () => {
      const { context, owner, memory, files } = await fixture();
      const playing = audio(10),
        playingKey = await keyFor(playing);
      await owner.prepare(context, playing);
      const lease = await owner.open(context, playing, { localOnly: true });
      try {
        await context.commit({
          origin: "remote",
          removals: [
            {
              collection: "resource-snapshots",
              id: clipAudioIdentity(playing),
            },
          ],
        });
        const orphan = await keyFor(audio(11));
        const foreign = await keyFor(
          audio(12),
          createCacheScope("https://clip-audio.test", "b"),
        );
        memory.set(orphan, bytes.slice());
        memory.set(foreign, bytes.slice());
        await owner.prepare(context, clip);
        expect(files.remove).toHaveBeenCalledExactlyOnceWith(orphan);
        expect(memory.has(orphan)).toBe(false);
        expect(memory.get(playingKey)).toEqual(bytes);
        expect(memory.get(foreign)).toEqual(bytes);
        expect(lease.uri).toBe(`memory:${playingKey}`);
        lease.release();
        lease.release();
        await owner.prepare(context, audio(3));
        expect(files.remove.mock.calls).toEqual([[orphan], [playingKey]]);
        expect(memory.has(playingKey)).toBe(false);
        expect(memory.get(foreign)).toEqual(bytes);
      } finally {
        lease.release();
      }
    });

    it("does not report readiness after publication failure and replaces the orphan on retry", async () => {
      const { context, owner, memory, files, request } = await fixture();
      const key = await keyFor(clip),
        failure = new Error("metadata commit unavailable");
      vi.spyOn(context, "commit").mockRejectedValueOnce(failure);
      await expect(owner.prepare(context, clip)).rejects.toBe(failure);
      expect(memory.get(key)).toEqual(bytes);
      expect(await audioRows(context)).toEqual([]);
      expect(await owner.ready(context, clip)).toBe(false);
      await expect(
        owner.open(context, clip, { localOnly: true }),
      ).rejects.toThrow("missing");
      expect(request).toHaveBeenCalledTimes(1);

      await owner.prepare(context, clip);
      expect(files.remove).toHaveBeenCalledExactlyOnceWith(key);
      expect(files.write).toHaveBeenCalledTimes(2);
      expect(memory.get(key)).toEqual(bytes);
      expect(await audioRows(context)).toHaveLength(1);
      expect(await owner.ready(context, clip)).toBe(true);
      const lease = await owner.open(context, clip, { localOnly: true });
      try {
        expect(lease.uri).toBe(`memory:${key}`);
      } finally {
        lease.release();
      }
      expect(request).toHaveBeenCalledTimes(2);
    });

    it("preserves a file read rejection through ready and local-only open", async () => {
      const { context, owner, memory, files, request } = await fixture();
      await owner.prepare(context, clip);
      request.mockClear();
      const before = await audioRows(context),
        failure = new Error("file read unavailable");
      files.read.mockRejectedValue(failure);
      await expect(owner.ready(context, clip)).rejects.toBe(failure);
      await expect(owner.open(context, clip, { localOnly: true })).rejects.toBe(
        failure,
      );
      expect(request).not.toHaveBeenCalled();
      expect(files.open).not.toHaveBeenCalled();
      expect(await audioRows(context)).toEqual(before);
      expect(memory.get(await keyFor(clip))).toEqual(bytes);
    });
  });
