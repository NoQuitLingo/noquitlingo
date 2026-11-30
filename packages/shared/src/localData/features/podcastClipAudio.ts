import {
  ApiError,
  runWithRequestDeadline,
  type PodcastClipAudio,
  type PodcastClipAudioLease,
} from "@lumoralingo/api";
import {
  readContentRetention,
  validContentRetention,
  type LocalContentRetention,
} from "../../clientCache/localRetention";
import type { NavigationRequest } from "../../clientCache/resources/navigation";
import { LocalDataError, type LocalReadContext } from "../contracts";
import { projectedRecord, readLocalWindow, readRecord } from "../records";

// Match the managed upload owner's canonical per-asset bound.
export const PODCAST_CLIP_MAX_BYTES = 16 * 1024 * 1024;
const maxBytes = 128 * 1024 * 1024,
  maxFiles = 256;
export interface PodcastClipAudioFiles {
  read(key: string): Promise<Uint8Array | null>;
  write(key: string, bytes: Uint8Array): Promise<void>;
  open(key: string): Promise<PodcastClipAudioLease | null>;
  remove(key: string): Promise<void>;
  /** Complete scoped inventory or rejection. A truncated/failed scan must never
   * authorize orphan cleanup or publication of more unaccounted files. */
  list(prefix: string): Promise<string[]>;
}
export interface PodcastClipAudioStorage {
  files: PodcastClipAudioFiles;
  sha256(bytes: Uint8Array): Promise<string>;
}
interface AudioRecord {
  key: string;
  bytes: number;
  mime: "audio/mp4";
  retention: LocalContentRetention;
}
export const clipAudioIdentity = (clip: PodcastClipAudio) => {
  if (
    typeof clip.asset_id !== "number" ||
    !Number.isSafeInteger(clip.asset_id) ||
    clip.asset_id < 1 ||
    typeof clip.asset_sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(clip.asset_sha256)
  )
    throw new LocalDataError("invalid-data");
  return `clip:audio:${clip.asset_id}:${clip.asset_sha256}`;
};

/** Dedicated short-audio owner; image quotas and temporary upload files stay separate. */
export function createPodcastClipAudioOwner(
  storage: PodcastClipAudioStorage,
  request: NavigationRequest,
) {
  let transferTail: Promise<unknown> = Promise.resolve(),
    fileTail: Promise<unknown> = Promise.resolve();
  const leases = new Map<string, number>();
  const files = <T>(work: () => Promise<T>): Promise<T> => {
    const next = fileTail.catch(() => undefined).then(work);
    fileTail = next;
    return next;
  };
  const prefix = async (context: LocalReadContext) =>
    `${await storage.sha256(new TextEncoder().encode(context.scope))}-`;
  // Include the asset owner as well as its hash: evicting one asset must never
  // unlink another record's identical bytes or its active playback path.
  const fileKey = async (context: LocalReadContext, clip: PodcastClipAudio) => {
    clipAudioIdentity(clip);
    return `${await prefix(context)}${clip.asset_id}-${clip.asset_sha256}.m4a`;
  };
  const assertCurrent = (context: LocalReadContext) => {
    if (context.signal.aborted) throw new LocalDataError("retired");
  };
  async function saved(context: LocalReadContext, clip: PodcastClipAudio) {
    const row = await readRecord(
      context,
      "resource-snapshots",
      clipAudioIdentity(clip),
    );
    if (!row || !row.value || typeof row.value !== "object") return null;
    const value = row.value as unknown as AudioRecord;
    if (
      value.key !== (await fileKey(context, clip)) ||
      value.mime !== "audio/mp4" ||
      !validContentRetention(value.retention) ||
      value.retention.key !== `podcast-review-audio/${clip.asset_id}/v1` ||
      value.retention.revision !== clip.asset_sha256 ||
      !Number.isSafeInteger(value.bytes) ||
      value.bytes < 12 ||
      value.bytes > PODCAST_CLIP_MAX_BYTES
    )
      return null;
    const bytes = await storage.files.read(value.key);
    assertCurrent(context);
    if (
      !bytes ||
      bytes.length !== value.bytes ||
      (await storage.sha256(bytes)) !== clip.asset_sha256
    )
      return null;
    assertCurrent(context);
    return value;
  }
  async function acquire(context: LocalReadContext, clip: PodcastClipAudio) {
    return runWithRequestDeadline(
      async (signal) => {
        const response = await request(
          `/api/podcast-review/assets/${clip.asset_id}`,
          {
            signal,
            headers: { Accept: "audio/mp4" },
          },
        );
        try {
          if (response.status !== 200)
            throw new ApiError(
              response.status,
              "podcast_clip_audio_unavailable",
            );
          const retention = readContentRetention(response.headers, {
            key: `podcast-review-audio/${clip.asset_id}/v1`,
            revision: clip.asset_sha256!,
          });
          const length = Number(response.headers.get("Content-Length"));
          if (
            !retention ||
            !Number.isSafeInteger(length) ||
            length < 12 ||
            length > PODCAST_CLIP_MAX_BYTES ||
            response.headers
              .get("Content-Type")
              ?.split(";")[0]
              .trim()
              .toLowerCase() !== "audio/mp4"
          )
            throw new LocalDataError("invalid-data");
          let bytes: Uint8Array;
          if (response.body?.getReader) {
            const reader = response.body.getReader(),
              chunks: Uint8Array[] = [];
            let size = 0;
            const abort = () => {
              void reader.cancel().catch(() => undefined);
            };
            signal.addEventListener("abort", abort, { once: true });
            try {
              while (true) {
                const part = await reader.read();
                if (signal.aborted) throw new LocalDataError("retired");
                if (part.done) break;
                size += part.value.length;
                if (size > length) throw new LocalDataError("invalid-data");
                chunks.push(part.value);
              }
              bytes = new Uint8Array(size);
              let offset = 0;
              for (const chunk of chunks) {
                bytes.set(chunk, offset);
                offset += chunk.length;
              }
            } finally {
              await reader.cancel().catch(() => undefined);
              reader.releaseLock();
              signal.removeEventListener("abort", abort);
            }
          } else bytes = new Uint8Array(await response.arrayBuffer());
          if (signal.aborted) throw new LocalDataError("retired");
          if (
            bytes.length !== length ||
            (await storage.sha256(bytes)) !== clip.asset_sha256
          )
            throw new LocalDataError("invalid-data");
          return { bytes, retention };
        } finally {
          await response.body?.cancel().catch(() => undefined);
        }
      },
      15_000,
      context.signal,
    );
  }
  async function protectedIds(context: LocalReadContext) {
    const ids = new Set<string>();
    const protect = (data: unknown) => {
      const value = data as {
        session?: {
          status?: string;
          items?: Array<{ clip: PodcastClipAudio }>;
        };
        head?: string | null;
      } | null;
      if (value?.session?.status === "active" || value?.head) {
        for (const item of value.session?.items ?? [])
          ids.add(clipAudioIdentity(item.clip));
      }
    };
    // Older stores can have an active pointer without the session parent index.
    for (const queue of ["new", "due"]) {
      const pointer = await readRecord(
        context,
        "resource-snapshots",
        `clip:active:${queue}`,
      );
      const id = (pointer?.value as { id?: string } | undefined)?.id;
      if (id)
        protect((await readRecord(context, "review-sessions", id))?.value);
    }
    let after;
    do {
      const page = await context.query({
        collection: "review-sessions",
        parent: "clip:sessions",
        limit: 100,
        after,
      });
      for (const row of page.records) protect(row.value);
      after = page.next ?? undefined;
    } while (after);
    return ids;
  }
  async function prepare(
    context: LocalReadContext,
    clip: PodcastClipAudio,
    options: { evict?: boolean } = {},
  ) {
    const id = clipAudioIdentity(clip);
    if (await files(() => saved(context, clip))) return;
    const acquired = await acquire(context, clip);
    // Download waits never hold the file queue; existing local playback can open
    // immediately. Publication, eviction and lease acquisition share this queue.
    await files(async () => {
      assertCurrent(context);
      if (await saved(context, clip)) return;
      const scopePrefix = await prefix(context),
        key = await fileKey(context, clip);
      if (leases.has(key)) throw new LocalDataError("missing");
      const window = await readLocalWindow(
        context,
        { collection: "resource-snapshots", parent: "clip:audio" },
        maxFiles,
      );
      if (window.hasMore) throw new LocalDataError("invalid-data");
      const rows = window.records;
      const referenced = new Set(
        rows.map((row) => (row.value as unknown as AudioRecord).key),
      );
      for (const file of await storage.files.list(scopePrefix)) {
        assertCurrent(context);
        if (!referenced.has(file) && !leases.has(file))
          await storage.files.remove(file);
      }
      const protectedAssets = await protectedIds(context);
      let used = rows
        .filter((row) => row.id !== id)
        .reduce(
          (sum, row) =>
            sum + Number((row.value as unknown as AudioRecord).bytes),
          0,
        );
      let count = rows.filter((row) => row.id !== id).length;
      if (!Number.isSafeInteger(used) || used < 0)
        throw new LocalDataError("invalid-data");
      for (const row of rows) {
        if (
          (used + acquired.bytes.length <= maxBytes && count < maxFiles) ||
          options.evict === false
        )
          break;
        const value = row.value as unknown as AudioRecord;
        if (
          row.id === id ||
          protectedAssets.has(row.id) ||
          leases.has(value.key)
        )
          continue;
        await storage.files.remove(value.key);
        await context.commit({
          origin: "remote",
          removals: [{ collection: "resource-snapshots", id: row.id }],
        });
        used -= value.bytes;
        count--;
      }
      if (used + acquired.bytes.length > maxBytes || count >= maxFiles)
        throw new LocalDataError("missing");
      assertCurrent(context);
      await storage.files.write(key, acquired.bytes);
      const reopened = await storage.files.read(key);
      if (
        !reopened ||
        reopened.length !== acquired.bytes.length ||
        (await storage.sha256(reopened)) !== clip.asset_sha256
      )
        throw new LocalDataError("missing");
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord(
            "resource-snapshots",
            id,
            {
              key,
              bytes: acquired.bytes.length,
              mime: "audio/mp4",
              retention: acquired.retention,
            },
            {
              parent: "clip:audio",
              order: String(Date.now()).padStart(16, "0"),
              revision: clip.asset_sha256,
            },
          ),
        ],
      });
    });
  }
  const prepareSerial = (
    context: LocalReadContext,
    clip: PodcastClipAudio,
    options: { evict?: boolean } = {},
  ) => {
    const next = transferTail
      .catch(() => undefined)
      .then(() => prepare(context, clip, options));
    transferTail = next;
    return next;
  };
  const openSaved = (context: LocalReadContext, clip: PodcastClipAudio) =>
    files(async () => {
      const value = await saved(context, clip);
      if (!value) return null;
      const file = await storage.files.open(value.key);
      if (!file) return null;
      if (context.signal.aborted) {
        file.release();
        throw new LocalDataError("retired");
      }
      leases.set(value.key, (leases.get(value.key) ?? 0) + 1);
      let released = false;
      let reading: Promise<Uint8Array | null> | undefined;
      const retire = () => {
        try {
          file.release();
        } finally {
          const count = (leases.get(value.key) ?? 1) - 1;
          if (count) leases.set(value.key, count);
          else leases.delete(value.key);
        }
      };
      return {
        uri: file.uri,
        waveform:
          file.waveform &&
          (() => {
            if (released || context.signal.aborted)
              return Promise.resolve(null);
            return (reading ??= file.waveform!()
              .then((peaks) =>
                released || context.signal.aborted ? null : peaks,
              )
              .finally(() => {
                reading = undefined;
                if (released) retire();
              }));
          }),
        release() {
          if (released) return;
          released = true;
          // A decoder already using this file finishes without publishing to the
          // retired screen; eviction can unlink it once both readers are done.
          if (!reading) retire();
        },
      };
    });
  return {
    prepare: prepareSerial,
    ready: (context: LocalReadContext, clip: PodcastClipAudio) =>
      files(async () => !!(await saved(context, clip))),
    async open(
      context: LocalReadContext,
      clip: PodcastClipAudio,
      options: { localOnly?: boolean } = {},
    ): Promise<PodcastClipAudioLease> {
      const local = await openSaved(context, clip);
      if (local) return local;
      if (options.localOnly) throw new LocalDataError("missing");
      await prepareSerial(context, clip);
      const acquired = await openSaved(context, clip);
      if (!acquired) throw new LocalDataError("missing");
      return acquired;
    },
  };
}
