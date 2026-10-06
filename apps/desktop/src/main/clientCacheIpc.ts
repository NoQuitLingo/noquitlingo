import type { IpcMainInvokeEvent } from "electron";
import {
  CLIENT_CACHE_LIMITS,
  CLIENT_CACHE_SCHEMA,
  createCacheScope,
  utf8ByteLength,
  type CacheDomain,
  type CacheEntry,
  type CacheDenialReason,
  type CacheInvalidation,
  isCachePageMetadataValid,
  hasRevisionRetention,
} from "@lumoralingo/shared/client-cache";
import { MAIN_IPC_CHANNELS } from "../shared/mainIpcChannels";
import type { DesktopClientCacheStore } from "./clientCacheStore";

function boundedString(value: unknown, max: number): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > max ||
    value.includes("\0")
  )
    throw new Error("Invalid client cache request");
  return value;
}
export function validateClientCacheScope(value: unknown): string {
  const key = boundedString(value, 4096);
  const identity: unknown = JSON.parse(key);
  if (
    !Array.isArray(identity) ||
    identity.length !== 2 ||
    typeof identity[0] !== "string" ||
    typeof identity[1] !== "string" ||
    createCacheScope(identity[0], identity[1]) !== key
  )
    throw new Error("Invalid client cache scope");
  return key;
}
export function validateClientCacheGeneration(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error("Invalid client cache generation");
  return value;
}
const scope = validateClientCacheScope;
const generation = validateClientCacheGeneration;
function domains(value: unknown): CacheDomain[] | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    value.length > Object.keys(CLIENT_CACHE_LIMITS.domains).length ||
    [...value].some(
      (item) =>
        typeof item !== "string" ||
        !Object.hasOwn(CLIENT_CACHE_LIMITS.domains, item),
    )
  )
    throw new Error("Invalid client cache domains");
  return value as CacheDomain[];
}
function cacheEntry(value: unknown, now: number): CacheEntry {
  if (!value || typeof value !== "object")
    throw new Error("Invalid client cache entry");
  const row = value as CacheEntry;
  const domain = domains([row.domain])![0];
  const policy = CLIENT_CACHE_LIMITS.domains[domain];
  const payload = boundedString(row.payload, policy.maxEntryBytes);
  const bytes = utf8ByteLength(payload);
  if (
    row.schema !== CLIENT_CACHE_SCHEMA ||
    !isCachePageMetadataValid(row) ||
    (row.retention !== undefined && !hasRevisionRetention(row)) ||
    (row.needsRevalidation !== undefined &&
      typeof row.needsRevalidation !== "boolean") ||
    bytes > policy.maxEntryBytes ||
    row.bytes !== bytes ||
    !Number.isSafeInteger(row.validatedAt) ||
    row.validatedAt < 0 ||
    row.validatedAt > now + 5_000 ||
    !Number.isSafeInteger(row.retainUntil) ||
    row.retainUntil < row.validatedAt ||
    row.retainUntil > row.validatedAt + policy.retainMs
  )
    throw new Error("Invalid client cache entry");
  return {
    scope: scope(row.scope),
    key: boundedString(row.key, 4096),
    domain,
    representation: boundedString(row.representation, 128),
    schema: CLIENT_CACHE_SCHEMA,
    payload,
    bytes,
    validatedAt: Math.min(row.validatedAt, now),
    ...(row.needsRevalidation === true ? { needsRevalidation: true } : {}),
    accessedAt: now,
    retainUntil: row.retainUntil - Math.max(0, row.validatedAt - now),
    ...(row.retention ? { retention: row.retention } : {}),
    ...(row.pageFamily
      ? {
          pageFamily: boundedString(row.pageFamily, 4096),
          pageIndex: row.pageIndex,
          pageRevision: row.pageRevision,
        }
      : {}),
    ...(row.etag ? { etag: boundedString(row.etag, 2048) } : {}),
    ...(row.lastModified
      ? { lastModified: boundedString(row.lastModified, 128) }
      : {}),
  };
}

export function registerClientCacheIpcHandlers(options: {
  handle: (
    channel: string,
    listener: (
      event: IpcMainInvokeEvent,
      ...args: unknown[]
    ) => Promise<unknown>,
  ) => void;
  assertTrusted: (event: IpcMainInvokeEvent, channel: string) => void;
  getStore: () => Promise<DesktopClientCacheStore>;
  notifyPeers: (event: IpcMainInvokeEvent, change: CacheInvalidation) => void;
}): void {
  const register = (
    channel: string,
    work: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>,
  ) => {
    options.handle(channel, async (event, ...args) => {
      options.assertTrusted(event, channel);
      try {
        return await work(event, ...args);
      } catch {
        throw new Error("Client cache unavailable");
      }
    });
  };
  register(
    MAIN_IPC_CHANNELS.clientCacheRead,
    async (_event, scopeInput, keyInput, readOptions) => {
      const cacheScope = scope(scopeInput);
      const key = boundedString(keyInput, 4096);
      if (
        readOptions !== undefined &&
        (!readOptions ||
          typeof readOptions !== "object" ||
          Array.isArray(readOptions) ||
          Object.keys(readOptions).some(
            (key) => key !== "reservePageRevision",
          ) ||
          ("reservePageRevision" in readOptions &&
            typeof readOptions.reservePageRevision !== "boolean"))
      )
        throw new Error("Invalid client cache read options");
      const reservePageRevision = Boolean(
        readOptions &&
        "reservePageRevision" in readOptions &&
        readOptions.reservePageRevision,
      );
      return (await options.getStore()).read(
        cacheScope,
        key,
        Date.now(),
        reservePageRevision ? { reservePageRevision } : undefined,
      );
    },
  );
  register(
    MAIN_IPC_CHANNELS.clientCacheCommit,
    async (_event, input, version) => {
      const now = Date.now();
      const entry = cacheEntry(input, now);
      const expected = generation(version);
      return (await options.getStore()).commit(
        entry,
        expected,
        CLIENT_CACHE_LIMITS,
        now,
      );
    },
  );
  register(
    MAIN_IPC_CHANNELS.clientCacheInvalidate,
    async (event, scopeInput, domainInput, reasonInput, modeInput) => {
      const cacheScope = scope(scopeInput);
      const selected = domains(domainInput);
      if (
        reasonInput !== undefined &&
        (typeof reasonInput !== "string" ||
          ![
            "unauthorized",
            "forbidden",
            "not-found",
            "revision-changed",
          ].includes(reasonInput))
      )
        throw new Error("Invalid client cache reason");
      if (
        modeInput !== undefined &&
        modeInput !== "refresh" &&
        modeInput !== "repair"
      )
        throw new Error("Invalid client cache mode");
      const reason = reasonInput as CacheDenialReason | undefined;
      const mode =
        !reason &&
        (modeInput === "repair" || (selected && modeInput === "refresh"))
          ? modeInput
          : undefined;
      await (
        await options.getStore()
      ).invalidate(cacheScope, selected, reason, mode);
      options.notifyPeers(event, {
        scope: cacheScope,
        domains: selected,
        reason,
        ...(mode ? { mode } : {}),
      });
    },
  );
  register(
    MAIN_IPC_CHANNELS.clientCacheUsage,
    async (_event, scopeInput, domainInput) => {
      const cacheScope =
        scopeInput === undefined ? undefined : scope(scopeInput);
      const selected = domains(domainInput);
      return (await options.getStore()).usage(cacheScope, selected);
    },
  );
}
