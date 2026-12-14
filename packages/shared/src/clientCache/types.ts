export type CacheDomain =
  | "navigation"
  | "podcast-catalog"
  | "player-core"
  | "reading-core"
  | "dictionary"
  | "statistics"
  | "visual-content"
  | "ocr-result"
  | "review-preview"
  | "user-state-preview";

export interface CachePolicy {
  freshMs: number;
  displayMs: number;
  retainMs: number;
  maxEntries: number;
  maxBytes: number;
  maxEntryBytes: number;
}

export interface CacheLimits {
  maxEntries: number;
  maxBytes: number;
  domains: Record<CacheDomain, CachePolicy>;
}

export type CacheParameters =
  | null
  | boolean
  | number
  | string
  | readonly CacheParameters[]
  | { readonly [key: string]: CacheParameters };

export interface CacheValidators {
  retention?: import("./localRetention").LocalContentRetention;
  etag?: string;
  lastModified?: string;
}

export interface CacheEntry extends CacheValidators {
  schema: 1;
  scope: string;
  key: string;
  domain: CacheDomain;
  representation: string;
  /** UTF-8 bytes of payload, not JavaScript string length. */
  bytes: number;
  payload: string;
  validatedAt: number;
  /** A durable refresh request; never changes the original validation time. */
  needsRevalidation?: boolean;
  accessedAt: number;
  retainUntil: number;
  /** Optional finite-pagination fence. The first page owns the revision. */
  pageFamily?: string | null;
  pageIndex?: number | null;
  pageRevision?: number | null;
}

export interface CacheMetadata {
  scope: string;
  key: string;
  domain: CacheDomain;
  bytes: number;
  accessedAt: number;
  retainUntil: number;
  retention?: import("./localRetention").LocalContentRetention;
  pageFamily?: string | null;
  pageIndex?: number | null;
  pageRevision?: number | null;
}

export interface CacheUsage {
  entries: number;
  bytes: number;
}

export interface CacheStorageSnapshot {
  generation: number;
  entry: CacheEntry | null;
  /** Reserved monotonic head revision; unused reservations are harmless. */
  pageRevision?: number;
}

export interface CacheStorageReadOptions {
  reservePageRevision?: boolean;
}

export interface CacheCommitResult {
  status: "stored" | "rejected" | "obsolete";
  evicted: number;
  pageRevision?: number;
}

/** Terminal withdrawal: never restart the same observer as a mutation refresh. */
export type CacheDenialReason =
  "unauthorized" | "forbidden" | "not-found" | "revision-changed";

export interface CacheInvalidation {
  scope: string;
  domains?: readonly CacheDomain[];
  reason?: CacheDenialReason;
  /** Refresh changes live data; repair fences only disposable persistence.
   * Neither is an authoritative withdrawal. Missing intent remains a hard clear. */
  mode?: "refresh" | "repair";
}

/**
 * Implement each operation atomically. Generations survive clearing an empty
 * scope. The adapter owns quotas across ALL scopes, never just the active one.
 * No network work may run within these storage transactions.
 */
export interface ClientCacheStorage {
  read(
    scope: string,
    key: string,
    now: number,
    options?: CacheStorageReadOptions,
    signal?: AbortSignal,
  ): Promise<CacheStorageSnapshot>;
  commit(
    entry: CacheEntry,
    expectedGeneration: number,
    limits: CacheLimits,
    now: number,
    signal?: AbortSignal,
  ): Promise<CacheCommitResult>;
  invalidate(
    scope: string,
    domains?: readonly CacheDomain[],
    reason?: CacheDenialReason,
    mode?: CacheInvalidation["mode"],
  ): Promise<void>;
  usage(scope?: string, domains?: readonly CacheDomain[]): Promise<CacheUsage>;
  /** Notify other cache owners, not the initiating instance. */
  subscribe?(listener: (change: CacheInvalidation) => void): () => void;
}

export type CacheFetchResult<T> =
  | ({ status: "modified"; data: T; cacheable?: boolean } & CacheValidators)
  | ({ status: "not-modified"; cacheable?: boolean } & CacheValidators);

export type CacheDiagnosticFamily =
  | "continue"
  | "home-summary"
  | "library-directory"
  | "library-state"
  | "library-page"
  | "json-storage"
  | "other";

export type CacheStoragePhase =
  | "queued"
  | "started"
  | "not-started"
  | "deadline"
  | "completed"
  | "failed"
  | "late-completed"
  | "late-failed";

export type CachePersistencePhase =
  | `native-${CacheStoragePhase}`
  | `restore-${CacheStoragePhase}`
  | `commit-${CacheStoragePhase}`
  | "candidate"
  | "generation-unavailable"
  | "capacity"
  | "cancelled"
  | "stored"
  | "rejected"
  | "obsolete"
  | "repair-start"
  | "repair-complete"
  | "repair-failed"
  | "clear-start"
  | "clear-complete"
  | "clear-failed";

export interface CachePersistenceObservation {
  /** Runtime-local operation sequence, never a key/account identifier. */
  operation: number;
  family: CacheDiagnosticFamily;
  phase: CachePersistencePhase;
  /** Observed elapsed JS time from operation creation, not native SQL time. */
  elapsedMs: number;
}

export interface CacheResource<T> {
  domain: CacheDomain;
  /** Fixed, non-identifying diagnostic dimension; never a source ID/key. */
  diagnosticFamily?: CacheDiagnosticFamily;
  /** Sibling projections sharing authorization. A denial of short-lived state
   * also retires a still-fresh core; normal mutations remain domain-specific. */
  denialDomains?: readonly CacheDomain[];
  /** Bump when the persisted representation or projection changes. */
  representation: string;
  id: string;
  parameters?: CacheParameters;
  /** Parameters identify the family (filters/size/locale), excluding page offset.
   * Later pages must carry the first read's revision to be persisted/restored.
   * Page 3+ is always online-only; index is zero-based.
   */
  page?: { index: number; revision?: number };
  /** A domain-owned shape check also runs on network data before publishing. */
  validate: (value: unknown) => value is T;
  /** Optional stricter persistence rule. Live transient states may be valid
   * network data without being safe to store or restore (for example OCR jobs). */
  validateStored?: (value: unknown) => boolean;
  /** Derive live fields from a validated retained value without rewriting its
   * original payload, validators or retention identity. */
  restore?(value: T): T;
  fetch: (context: {
    signal: AbortSignal;
    validators: CacheValidators;
  }) => Promise<CacheFetchResult<T>>;
}

export interface CacheReadResult<T> {
  data: T;
  updatedAt: number;
  /** Usability is revision-bound; this does not change freshness timestamps. */
  retained?: boolean;
  source: "disk" | "network" | "validated";
  stale: boolean;
  refreshFailed: boolean;
  pageRevision?: number;
}

export interface CacheReadOptions<T> {
  force?: boolean;
  /** Restore eligible disk data only; never fetch. A miss/expiry is unavailable. */
  cacheOnly?: boolean;
  signal?: AbortSignal;
  /** Publishes usable disk data BEFORE waiting for a background refresh. */
  onCached?: (result: CacheReadResult<T>) => void;
}

export type CacheEvent =
  | "hit"
  | "stale-hit"
  | "miss"
  | "revalidate"
  | "storage-failure"
  | "eviction"
  | "obsolete";

export interface CacheDiagnostics {
  record: (domain: CacheDomain, event: CacheEvent, count?: number) => void;
  readDuration?: (domain: CacheDomain, milliseconds: number) => void;
  persistence?: (observation: CachePersistenceObservation) => void;
}
