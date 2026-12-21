import { CacheReadError } from "../errors";
import type {
  MediaFiles,
  MediaEntry,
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
    openOnCommit?: boolean;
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
  // Must run under serial(), including the generation check and both repairs.
  const publish = async (
    entry: Omit<MediaEntry, "fileId">,
    bytes: Uint8Array,
    generation: number,
    now: number,
  ): Promise<"rejected" | "obsolete" | { fileId: string }> => {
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
      const result = await index.commit({ ...entry, fileId }, generation, now);
      return result === "stored" ? { fileId } : result;
    } finally {
      await repair(now);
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
    commit: (...args) =>
      serial(async () => {
        const result = await publish(...args);
        return typeof result === "string" ? result : "stored";
      }),
    ...(options.openOnCommit
      ? {
          commitAndOpen: (...args: Parameters<MediaStorage["commit"]>) =>
            serial(async () => {
              const result = await publish(...args);
              if (typeof result === "string") return result;
              // The same exclusive turn still owns this verified, indexed entity.
              const file = await files.open(result.fileId).catch(() => null);
              if (file && file.bytes === args[0].bytes) return file;
              file?.release();
              return "stored" as const; // Lost file: keep normal read/repair behavior.
            }),
        }
      : {}),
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
