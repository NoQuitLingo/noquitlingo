import type { IpcMainInvokeEvent } from "electron";
import {
  isMediaEntry,
  isMediaKey,
  MEDIA_CACHE_LIMITS,
  type MediaEntry,
  type MediaInvalidation,
  isMediaInvalidation,
} from "@lumoralingo/shared/client-cache";
import {
  validateClientCacheGeneration,
  validateClientCacheScope,
} from "./clientCacheIpc";
import { MAIN_IPC_CHANNELS } from "../shared/mainIpcChannels";
import type { createDesktopMediaCacheStore } from "./mediaCacheStore";

type Store = Awaited<ReturnType<typeof createDesktopMediaCacheStore>>;
function metadata(value: unknown, now: number, withFileId = false): MediaEntry {
  if (!value || typeof value !== "object")
    throw new Error("Media cache unavailable");
  const row = value as MediaEntry;
  const entry: MediaEntry = {
    scope: validateClientCacheScope(row.scope),
    key: row.key,
    fileId: withFileId ? row.fileId : `${"0".repeat(32)}.image`,
    mime: row.mime,
    bytes: row.bytes,
    validatedAt: row.validatedAt,
    accessedAt: now,
    retainUntil: row.retainUntil,
    ...(row.retention ? { retention: row.retention } : {}),
    ...(row.etag ? { etag: row.etag } : {}),
    ...(row.lastModified ? { lastModified: row.lastModified } : {}),
  };
  if (
    !isMediaEntry(entry) ||
    entry.validatedAt > now + 5_000 ||
    entry.retainUntil > entry.validatedAt + MEDIA_CACHE_LIMITS.retainMs
  )
    throw new Error("Media cache unavailable");
  // Validate the renderer's lifetime first, then use the main-process clock
  // without extending that lifetime or making an older response fresh again.
  const positiveSkew = Math.max(0, entry.validatedAt - now);
  return {
    ...entry,
    validatedAt: entry.validatedAt - positiveSkew,
    retainUntil: entry.retainUntil - positiveSkew,
  };
}

export function registerMediaCacheIpcHandlers(options: {
  handle(
    channel: string,
    listener: (
      event: IpcMainInvokeEvent,
      ...args: unknown[]
    ) => Promise<unknown>,
  ): void;
  assertTrusted(event: IpcMainInvokeEvent, channel: string): void;
  getStore(): Promise<Store>;
  notifyPeers(event: IpcMainInvokeEvent, change: MediaInvalidation): void;
}) {
  const register = (
    channel: string,
    work: (...args: unknown[]) => Promise<unknown>,
  ) =>
    options.handle(channel, async (event, ...args) => {
      options.assertTrusted(event, channel);
      try {
        return await work(...args);
      } catch {
        throw new Error("Media cache unavailable");
      }
    });
  register(MAIN_IPC_CHANNELS.mediaCacheRead, async (scopeInput, key) => {
    const scope = validateClientCacheScope(scopeInput);
    if (!isMediaKey(key)) throw new Error("Media cache unavailable");
    const result = await (
      await options.getStore()
    ).read(scope, key, Date.now());
    return {
      ...result,
      file: result.file
        ? { uri: result.file.uri, bytes: result.file.bytes }
        : null,
    };
  });
  register(
    MAIN_IPC_CHANNELS.mediaCacheCommit,
    async (input, bytes, expected) => {
      const now = Date.now();
      const entry = metadata(input, now);
      const generation = validateClientCacheGeneration(expected);
      if (
        !(bytes instanceof Uint8Array) ||
        bytes.byteLength !== entry.bytes ||
        bytes.byteLength > MEDIA_CACHE_LIMITS.maxEntryBytes
      )
        throw new Error("Media cache unavailable");
      return (await options.getStore()).commit(entry, bytes, generation, now);
    },
  );
  register(MAIN_IPC_CHANNELS.mediaCacheRevalidate, async (input, expected) => {
    const now = Date.now();
    const entry = metadata(input, now, true);
    const generation = validateClientCacheGeneration(expected);
    return (await options.getStore()).revalidate(entry, generation, now);
  });
  options.handle(
    MAIN_IPC_CHANNELS.mediaCacheInvalidate,
    async (event, scope, key, reason) => {
      options.assertTrusted(event, MAIN_IPC_CHANNELS.mediaCacheInvalidate);
      try {
        const value = validateClientCacheScope(scope);
        const change = { scope: value, key, reason };
        if (!isMediaInvalidation(change))
          throw new Error("Media cache unavailable");
        await (await options.getStore()).invalidate(value, change.key);
        options.notifyPeers(event, change);
      } catch {
        throw new Error("Media cache unavailable");
      }
    },
  );
  register(MAIN_IPC_CHANNELS.mediaCacheUsage, async (scope) => {
    const value =
      scope === undefined ? undefined : validateClientCacheScope(scope);
    return (await options.getStore()).usage(value);
  });
  register(MAIN_IPC_CHANNELS.mediaCacheRepair, async () => {
    await (await options.getStore()).repair(Date.now());
  });
}
