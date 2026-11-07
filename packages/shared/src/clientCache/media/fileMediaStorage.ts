import { CacheReadError } from "../errors";
import type {
  MediaFiles,
  MediaIndex,
  MediaStorage,
  MediaCacheLimits,
} from "./types";
import {
  isMediaFileId,
  isOwnedMediaFileId,
  sniffCachedImage,
} from "./validation";

/** Serializes file publication/repair, but never holds a DB transaction over I/O.
 * Files become visible before the index commit; crashes leave only disposable
 * orphans. The durable generation rejects a download completed after clear. */
export function createFileMediaStorage(
  index: MediaIndex,
  files: MediaFiles,
  options: {
    exclusive?: <T>(work: () => Promise<T>) => Promise<T>;
    limits?: MediaCacheLimits;
  } = {},
): MediaStorage {
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const operation = tail.then(() =>
      options.exclusive ? options.exclusive(work) : work(),
    );
    tail = operation.catch(() => undefined);
    return operation;
  };
  const repair = async (now: number) => {
    const retained = new Set(await index.references(now));
    for (const fileId of await files.list()) {
      if (isOwnedMediaFileId(fileId) && !retained.has(fileId))
        await files.remove(fileId);
    }
  };
  return {
    read: (scope, key, now, signal) =>
      serial(async () => {
        const check = () => {
          if (signal?.aborted) throw new CacheReadError("obsolete");
        };
        // The caller's admission queue is not this file/index queue. A retired
        // screen can already have several reads waiting here; skip their I/O.
        check();
        const snapshot = await index.read(scope, key, now);
        check();
        const file = snapshot.entry
          ? await files.open(snapshot.entry.fileId)
          : null;
        if (signal?.aborted) {
          file?.release();
          check();
        }
        if (file && file.bytes !== snapshot.entry!.bytes) {
          file.release();
          return { generation: snapshot.generation, entry: null, file: null };
        }
        return { ...snapshot, entry: file ? snapshot.entry : null, file };
      }),
    commit: (entry, bytes, generation, now) =>
      serial(async () => {
        if (
          bytes.byteLength !== entry.bytes ||
          sniffCachedImage(bytes, options.limits) !== entry.mime
        )
          return "rejected";
        // A failed orphan cleanup stops new writes rather than silently growing an
        // unaccounted cache. The caller still owns a successful online image.
        await repair(now);
        const current = await index.read(entry.scope, entry.key, now);
        if (current.generation !== generation) return "obsolete";
        const existing = current.entry;
        // A 200 may revalidate identical bytes without ETag support. Preserve
        // this entity's opaque URI instead of making a visible cover load twice.
        const unchanged =
          existing &&
          existing.mime === entry.mime &&
          existing.bytes === bytes.byteLength &&
          (await files.matches(existing.fileId, bytes));
        const fileId = unchanged
          ? existing.fileId
          : await files.publish(bytes, entry.mime);
        if (!isMediaFileId(fileId)) throw new Error("Invalid media cache file");
        try {
          return await index.commit({ ...entry, fileId }, generation, now);
        } finally {
          await repair(now);
        }
      }),
    revalidate: (entry, generation, now) =>
      serial(async () => {
        const current = await index.read(entry.scope, entry.key, now);
        if (current.generation !== generation) return "obsolete";
        if (current.entry?.fileId !== entry.fileId) return "rejected";
        const file = await files.open(entry.fileId);
        if (!file) return "rejected";
        file.release();
        if (file.bytes !== entry.bytes) return "rejected";
        return index.commit(entry, generation, now);
      }),
    invalidate: (scope, key) =>
      serial(async () => {
        await index.invalidate(scope, key);
        await repair(Date.now());
      }),
    usage: (scope) => serial(() => index.usage(scope)),
    repair: (now) => serial(() => repair(now)),
  };
}
