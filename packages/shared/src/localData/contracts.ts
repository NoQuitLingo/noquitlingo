import type { CacheParameters } from "../clientCache/types";

export type LocalValue = CacheParameters;
export const LOCAL_COLLECTIONS = [
  "library-sources",
  "library-items",
  "library-units",
  "library-memberships",
  "open-targets",
  "podcast-feeds",
  "podcast-episodes",
  "podcast-memberships",
  "statistics-days",
  "statistics-feeds",
  "statistics-inclusions",
  "activity-events",
  "activity-sessions",
  "notes",
  "pdf-annotations",
  "vocabulary",
  "wordbooks",
  "preferences",
  "review-items",
  "review-sessions",
  "study-results",
  "voice-history",
  "video-items",
  "generated-results",
  "visual-manifests",
  "resource-snapshots",
] as const;
export type LocalCollection = (typeof LOCAL_COLLECTIONS)[number];
export type LocalPolicy =
  "versioned-content" | "synced-records" | "temporary" | "online-only";
export type LocalPlatform = "mobile" | "desktop" | "browser";

/** One projected entity. Credentials, arbitrary responses and file paths are not
 * valid projections. Domain repositories own revision comparison and merging. */
export interface LocalRecord {
  collection: LocalCollection;
  id: string;
  parent: string;
  order: string;
  search: string;
  revision: string | null;
  value: LocalValue;
  pendingOperation?: string | null;
}
export interface LocalCursor {
  order: string;
  id: string;
}
export interface LocalQuery {
  collection: LocalCollection;
  parent?: string;
  ids?: readonly string[];
  search?: string;
  after?: LocalCursor;
  limit: number;
}
export interface LocalPage {
  records: LocalRecord[];
  next: LocalCursor | null;
}
export interface LocalCheckpoint {
  id: string;
  recipe: number;
  cursor: LocalValue;
  coverage: "partial" | "complete";
  snapshot: string | null;
  synchronizedAt: number;
}
export interface LocalCheckpointIdPageQuery {
  checkpointId: string;
  collection: LocalCollection;
  limit: number;
}
export interface LocalCheckpointIdPage {
  checkpoint: LocalCheckpoint | null;
  records: LocalRecord[];
}
export interface LocalLibraryPageQuery {
  sourceId: string;
  collectionId: string;
  limit: number;
  search?: string;
}
export interface LocalLibraryPageSnapshot {
  source: LocalRecord | null;
  checkpoint: LocalCheckpoint | null;
  members: LocalPage;
  itemIds: string[];
  items: LocalRecord[];
}
export interface LocalOperation {
  id: string;
  command: string;
  collection: LocalCollection;
  entityId: string;
  payload: LocalValue;
  basis: string | null;
  sequence: number;
  state: "pending" | "conflict" | "restricted";
}
export type NewLocalOperation = Omit<LocalOperation, "sequence" | "state">;
export interface LocalBatch {
  origin: "remote" | "local";
  upserts?: readonly LocalRecord[];
  /** Only explicit tombstones or membership verified by a fenced snapshot. */
  removals?: readonly { collection: LocalCollection; id: string }[];
  checkpoint?: LocalCheckpoint;
  /** Atomic acquisition fence. Reject a stale snapshot if a local edit changed
   * this checkpoint while the remote read was in flight. */
  ifCheckpoint?:
    | { id: string; snapshot: string | null }
    | { id: string; snapshot: string | null }[];
  /** Compare a saved projection atomically with its edit; absent rows conflict. */
  ifRecord?: {
    collection: LocalCollection;
    id: string;
    revision: string | null;
  };
  operation?: NewLocalOperation;
  /** Acknowledges this exact operation; never a whole entity's pending queue. */
  receipt?: { id: string; sequence: number };
}
export type LocalCommit =
  | { status: "committed"; sequence: number; collections: LocalCollection[] }
  | { status: "obsolete" };
export interface LocalChange {
  scope: string;
  generation: number;
  collections: readonly LocalCollection[];
  /** Complete candidate record identities; omitted for unknown/journal effects.
   * Protected remote rows may be included even when their writes were skipped. */
  records?: readonly { collection: LocalCollection; id: string }[];
  /** Committed checkpoint identities distinguish preparation from publication. */
  checkpoints?: readonly string[];
  kind: "commit" | "admission" | "restriction";
}

/** Small storage seam. SQL and network access are never exposed to consumers or
 * renderer IPC. apply commits records, journal and checkpoint in one transaction. */
export interface LocalDataStorage {
  admit(scope: string): Promise<number>;
  generation(scope: string): Promise<number>;
  query(scope: string, query: LocalQuery): Promise<LocalPage>;
  checkpoint(scope: string, id: string): Promise<LocalCheckpoint | null>;
  /** One storage snapshot of a checkpoint and its first limit cursor.ids
   * positions (not first limit existing rows). Optional bounded read fast path. */
  checkpointIdPage?(
    scope: string,
    query: LocalCheckpointIdPageQuery,
    signal?: AbortSignal,
  ): Promise<LocalCheckpointIdPage>;
  /** One bounded Library window. Limit membership positions before removing
   * tombstones/missing items; never fill holes from later positions. */
  libraryPageSnapshot?(
    scope: string,
    query: LocalLibraryPageQuery,
    signal?: AbortSignal,
  ): Promise<LocalLibraryPageSnapshot>;
  apply(
    scope: string,
    generation: number,
    batch: LocalBatch,
  ): Promise<LocalCommit>;
  operations(scope: string, limit: number): Promise<LocalOperation[]>;
  quarantine(
    scope: string,
    operationId: string,
    state: "conflict" | "restricted",
  ): Promise<void>;
  /** Revokes work and quarantines pending changes; never deletes user content. */
  restrict(scope: string): Promise<void>;
  /** Permanent account erasure; retains only a non-identifying retired epoch. */
  purge?(scope: string): Promise<void>;
  /** apply publishes its own durable receipts before resolving. IPC subscriptions
   * may deliver only peer changes, so subscription presence alone is insufficient. */
  readonly publishesOwnCommits?: true;
  subscribe?(listener: (change: LocalChange) => void): () => void;
}
export interface LocalReadState<T> {
  data: T | undefined;
  availability: "ready" | "partial" | "missing" | "restricted";
  refresh: "idle" | "running" | "deferred" | "failed";
  persistence: "committed" | "pending" | "failed" | "not-applicable";
  coverage?: "partial" | "complete";
}
export interface LocalReadContext {
  scope: string;
  signal: AbortSignal;
  /** Explicit acquisition retry; never grants account or network authority. */
  refreshRequested?: boolean;
  query(query: LocalQuery): Promise<LocalPage>;
  checkpoint(id: string): Promise<LocalCheckpoint | null>;
  checkpointIdPage?(
    query: LocalCheckpointIdPageQuery,
  ): Promise<LocalCheckpointIdPage>;
  libraryPageSnapshot?(
    query: LocalLibraryPageQuery,
  ): Promise<LocalLibraryPageSnapshot>;
  commit(batch: LocalBatch): Promise<LocalCommit>;
}
export interface LocalResource<T> {
  feature: string;
  /** Synchronization identity; local query windows must not multiply refreshes. */
  id: string;
  queryKey?: string;
  collections: readonly LocalCollection[];
  /** Checkpoints used by read(), not synchronization. Omit for unknown dependencies. */
  checkpoints?: readonly string[];
  /** Exact record dependencies for selected collections; omitted collections stay
   * collection-wide. Composite readers must extend these when overriding read(). */
  recordIds?: Partial<Record<LocalCollection, readonly string[]>>;
  /** A domain may exclude durable staging that cannot change its visible value. */
  shouldReread?(change: LocalChange): boolean;
  refreshMs?: number;
  read(context: LocalReadContext): Promise<{ data?: T; complete: boolean }>;
  synchronize(context: LocalReadContext): Promise<void>;
  /** Coordinated foreground owners can require committed publication after
   * sharing a bounded background step. Omit on one-step preparation resources. */
  isSynchronizationComplete?(context: LocalReadContext): Promise<boolean>;
}
export interface PreparationRecipe {
  id: string;
  feature: string;
  kind: "metadata" | "asset";
  /** Local maintenance may run foreground-offline; it must not make requests. */
  localOnly?: true;
  /** Cooldown after a completed sweep; continuations and mutation wakeups remain prompt. */
  refreshMs?: number;
  /** One bounded batch; true continues promptly. A durable owner may instead
   * give its next due time so an idle hint cannot postpone the refresh deadline. */
  run(context: LocalReadContext): Promise<boolean | { nextRunAt: number }>;
}
export interface LocalCommand {
  id: string;
  execute(
    operation: LocalOperation,
    context: LocalReadContext,
  ): Promise<
    | {
        status: "acknowledged";
        records?: readonly LocalRecord[];
        checkpoint?: LocalCheckpoint;
        ifCheckpoint?: LocalBatch["ifCheckpoint"];
      }
    | { status: "conflict" | "restricted" }
  >;
}
export interface FeatureDeclaration {
  id: string;
  /** Preparation is either coordinated here or explicitly left with its owner.
   * A declaration describes source integration, never runtime qualification. */
  preparation: {
    mode: "coordinated" | "delegated" | "on-demand";
    owner: string;
    detail: string;
  };
  resources: readonly {
    id: string;
    policy: LocalPolicy;
    owner: string;
    representation: number;
    platforms: readonly LocalPlatform[];
    reason?: string;
  }[];
  commands: readonly {
    id: string;
    owner: string;
    mode: "local" | "delegated" | "online";
    reason?: string;
  }[];
}

export const LOCAL_DATA_LIMITS = Object.freeze({
  page: 200,
  operationId: 200,
  batchRecords: 200,
  recordBytes: 1024 * 1024,
  batchBytes: 8 * 1024 * 1024,
  commandExecutionMs: 15_000,
  metadataRefreshMs: 5 * 60 * 1000,
});
export function normalizeLocalSearch(value: string): string {
  return value.normalize("NFKC").toLowerCase().trim();
}
export class LocalDataError extends Error {
  constructor(
    readonly code:
      | "missing"
      | "storage-unavailable"
      | "invalid-data"
      | "retired"
      | "conflict"
      | "restricted",
  ) {
    super(code);
    this.name = "LocalDataError";
  }
}
