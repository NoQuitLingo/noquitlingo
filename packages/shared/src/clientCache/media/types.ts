import type { CacheValidators, CacheUsage, CacheDenialReason } from "../types";

/** A null aggregate limit disables eviction for that dimension. */
export interface MediaCacheLimits {
  readonly maxEntries: number | null;
  readonly maxBytes: number | null;
  readonly maxEntryBytes: number;
  readonly maxRequests: number;
  readonly freshMs: number;
  readonly displayMs: number;
  readonly retainMs: number;
}

/** Rebuildable raster caches only. Audio downloads and documents are not members. */
export const MEDIA_CACHE_LIMITS = Object.freeze({
  maxEntries: null,
  maxBytes: null,
  maxEntryBytes: 8 * 1024 * 1024,
  maxRequests: 4,
  freshMs: 24 * 60 * 60 * 1000,
  displayMs: 7 * 24 * 60 * 60 * 1000,
  retainMs: 30 * 24 * 60 * 60 * 1000,
});

/** Separate native page-image store with its own entry and byte quotas. */
export const PAGE_IMAGE_CACHE_LIMITS = Object.freeze({
  ...MEDIA_CACHE_LIMITS,
  maxEntries: 128,
  maxBytes: 256 * 1024 * 1024,
  maxEntryBytes: 16 * 1024 * 1024,
  maxRequests: 2,
});

export type CachedImageMime =
  "image/jpeg" | "image/png" | "image/webp" | "image/gif" | "image/avif";
export interface MediaEntry extends CacheValidators {
  scope: string;
  /** SHA-256 of a credential-free stable descriptor, never a URL or path. */
  key: string;
  /** Opaque platform-owned filename. No caller-supplied filesystem paths. */
  fileId: string;
  mime: CachedImageMime;
  bytes: number;
  validatedAt: number;
  accessedAt: number;
  retainUntil: number;
}

/** A generation is the later of the durable account and resource fences.
 * Key invalidation leaves unrelated generations valid; account invalidation
 * supersedes all resource fences. Never obtain a new token for old bytes. */
export interface MediaIndex {
  read(
    scope: string,
    key: string,
    now: number,
  ): Promise<{ generation: number; entry: MediaEntry | null }>;
  commit(
    entry: MediaEntry,
    generation: number,
    now: number,
  ): Promise<"stored" | "obsolete" | "rejected">;
  invalidate(scope: string, key?: string): Promise<void>;
  references(now: number): Promise<readonly string[]>;
  usage(scope?: string): Promise<CacheUsage>;
}

export interface MediaFile {
  uri: string;
  bytes: number;
  /** Release the display resource or its byte budget after the last consumer. */
  release(): void;
}

/** All operations are constrained to one exclusive application-owned cache root. */
export interface MediaFiles {
  publish(bytes: Uint8Array, mime: CachedImageMime): Promise<string>;
  open(fileId: string): Promise<MediaFile | null>;
  /** Bounded byte comparison; missing/unreadable files cannot match. */
  matches(fileId: string, bytes: Uint8Array): Promise<boolean>;
  remove(fileId: string): Promise<void>;
  list(): Promise<readonly string[]>;
}

export interface MediaInvalidation {
  scope: string;
  key?: string;
  reason?: CacheDenialReason;
}

export type MediaWriteStatus = "stored" | "obsolete" | "rejected";

export interface MediaStorage {
  read(
    scope: string,
    key: string,
    now: number,
    /** Stop queued/next-stage work; already running native I/O still owns completion. */
    signal?: AbortSignal,
  ): Promise<{
    generation: number;
    entry: MediaEntry | null;
    file: MediaFile | null;
  }>;
  commit(
    entry: Omit<MediaEntry, "fileId">,
    bytes: Uint8Array,
    generation: number,
    now: number,
  ): Promise<MediaWriteStatus>;
  /** On a successful durable write, open the published file before releasing
   * the storage queue. A status alone keeps the ordinary fenced reread. */
  commitAndOpen?(
    ...args: Parameters<MediaStorage["commit"]>
  ): Promise<MediaWriteStatus | MediaFile>;
  revalidate(
    entry: MediaEntry,
    generation: number,
    now: number,
  ): Promise<"stored" | "obsolete" | "rejected">;
  invalidate(
    scope: string,
    key?: string,
    reason?: CacheDenialReason,
  ): Promise<void>;
  /** Peer events follow durable invalidation; subscribers must not echo them. */
  subscribe?(listener: (change: MediaInvalidation) => void): () => void;
  usage(scope?: string): Promise<CacheUsage>;
  repair(now: number): Promise<void>;
}
