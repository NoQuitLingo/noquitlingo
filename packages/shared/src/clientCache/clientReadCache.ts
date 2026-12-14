import { CacheReadError } from "./errors";
import { hasRevisionRetention } from "./localRetention";
import { INITIAL_CACHE_ADMISSION } from "./admission";
import { createCacheKey, utf8ByteLength } from "./identity";
import {
  CACHE_STORAGE_DEADLINE_MS,
  CacheStorageNotStartedError,
  createStorageDeadline,
} from "./storageDeadline";
import {
  CLIENT_CACHE_LIMITS,
  CLIENT_CACHE_SCHEMA,
  CLIENT_CACHE_MAX_PAGES,
  getCacheDisplayMs,
} from "./policies";
import type {
  CacheDiagnostics,
  CacheDiagnosticFamily,
  CachePersistencePhase,
  CacheDenialReason,
  CacheDomain,
  CacheEntry,
  CacheInvalidation,
  CacheLimits,
  CacheReadOptions,
  CacheReadResult,
  CacheResource,
  CacheStorageSnapshot,
  CacheValidators,
  ClientCacheStorage,
} from "./types";

// Late eligible disk data may still win while the network is pending.
export const CACHE_RESTORE_HEAD_START_MS = 100;

type CachedListener = (result: CacheReadResult<unknown>) => void;

interface Flight {
  domain: CacheDomain;
  controller: AbortController;
  listeners: Set<CachedListener>;
  cached?: CacheReadResult<unknown>;
  promise: Promise<CacheReadResult<unknown>>;
  force: boolean;
  cacheOnly: boolean;
  consumers: number;
  failure?: CacheReadError;
}

export interface CacheChange {
  kind: "scope" | "invalidate" | "denied";
  scope: string | null;
  domains?: readonly CacheDomain[];
  reason?: CacheDenialReason;
  mode?: CacheInvalidation["mode"];
}

function validators(entry?: CacheValidators | null): CacheValidators {
  return {
    ...(entry?.etag ? { etag: entry.etag } : {}),
    ...(entry?.lastModified ? { lastModified: entry.lastModified } : {}),
    ...(entry?.retention ? { retention: entry.retention } : {}),
  };
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new CacheReadError("obsolete", "cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

function copyResult<T>(result: CacheReadResult<T>): CacheReadResult<T> {
  return { ...result, data: JSON.parse(JSON.stringify(result.data)) as T };
}

/**
 * One owner per application runtime. Persisted state is restored per resource,
 * never by hydrating an entire library. UI and network clients remain adapters.
 */
export class ClientReadCache {
  private admission = INITIAL_CACHE_ADMISSION;
  private get scope() {
    return this.admission.scope;
  }
  private epoch = 0;
  private diagnosticSequence = 0;

  private observe(family: CacheDiagnosticFamily = "other") {
    const operation = ++this.diagnosticSequence;
    const started = this.now();
    return (phase: CachePersistencePhase) => {
      try {
        this.options.diagnostics?.persistence?.({
          operation,
          family,
          phase,
          elapsedMs: Math.max(0, this.now() - started),
        });
      } catch {
        /* Diagnostics cannot affect cache ownership. */
      }
    };
  }
  private readonly flights = new Map<string, Flight>();
  /** Live pagination fence only; no duplicate content snapshots. */
  private readonly pageHeads = new Map<string, number | undefined>();
  private readonly changes = new Set<(change: CacheChange) => void>();
  private readonly invalidations = new Map<string, Promise<boolean>>();
  /** Authoritative clears are distinct from uncertain optional writes. */
  private readonly blockedStorageScopes = new Set<string>();
  private readonly degradedStorageScopes = new Set<string>();
  private readonly repairs = new Map<string, Promise<boolean>>();
  private readonly repairAfter = new Map<string, number>();
  private readonly writes = new Map<
    string,
    {
      scope: string;
      domain: CacheDomain;
      controller: AbortController;
      started: boolean;
      done: Promise<void>;
    }
  >();
  private readonly unsubscribeStorage?: () => void;
  private activeFetches = 0;
  private readonly maxFetch: number;
  private readonly fetchWaiters = new Set<() => void>();
  private readonly now: () => number;
  private readonly limits: CacheLimits;
  private readonly storageOperation = createStorageDeadline();

  constructor(
    private readonly storage: ClientCacheStorage,
    private readonly options: {
      now?: () => number;
      limits?: CacheLimits;
      diagnostics?: CacheDiagnostics;
      /** May lower, never raise, the owner-wide four-request bound. */
      maxFetch?: number;
    } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.limits = options.limits ?? CLIENT_CACHE_LIMITS;
    this.maxFetch =
      Number.isSafeInteger(options.maxFetch) && options.maxFetch! > 0
        ? Math.min(4, options.maxFetch!)
        : 4;
    this.unsubscribeStorage = storage.subscribe?.(
      ({ scope, domains, reason, mode }) => {
        if (!reason && mode === "repair") {
          // A peer repaired disposable JSON only. Fence queued publications,
          // but do not cancel live reads or emit a visible reset/refresh.
          this.cancelWrites(scope, domains);
          return;
        }
        if (scope !== this.scope) return;
        this.cancelWrites(scope, domains);
        // Denial is not a mutation-triggered refresh. Notify before cancellation,
        // and never persist/rebroadcast a peer event back to its sender.
        if (reason) this.emit({ kind: "denied", scope, domains, reason });
        this.cancelFlights(domains);
        this.emit({
          kind: "invalidate",
          scope,
          domains,
          ...(reason ? { reason } : {}),
          ...(!reason && domains && mode === "refresh" ? { mode } : {}),
        });
      },
    );
  }

  /** Auth owns eligibility. null means protected cache must not be read. */
  setScope(scope: string | null): void {
    if (this.scope === scope) return;
    this.cancelWrites(undefined, undefined, true);
    this.cancelFlights();
    this.pageHeads.clear();
    this.admission = { scope, epoch: this.admission.epoch + 1 };
    this.emit({ kind: "scope", scope });
  }

  getScope(): string | null {
    return this.scope;
  }

  getAdmission() {
    return this.admission;
  }

  /** Secondary renderers sharing this owner's storage must not bypass a pending
   * or failed clear. This is storage eligibility, not authentication admission. */
  canRestoreScope(scope: string): boolean {
    return (
      !this.blockedStorageScopes.has(scope) &&
      !this.degradedStorageScopes.has(scope)
    );
  }

  subscribe(listener: (change: CacheChange) => void): () => void {
    this.changes.add(listener);
    return () => this.changes.delete(listener);
  }

  dispose(): void {
    this.setScope(null);
    this.unsubscribeStorage?.();
    this.changes.clear();
  }

  async usage(scope?: string, domains?: readonly CacheDomain[]) {
    // A failure is intentionally not reported as zero bytes / successful cleanup.
    return this.storageOperation(() => this.storage.usage(scope, domains));
  }

  async invalidate(domains?: readonly CacheDomain[]): Promise<boolean> {
    return this.scope ? this.invalidateScope(this.scope, domains) : true;
  }

  /** Refresh retires temporary JSON and old writers, preserving revision-retained
   * content and eligible mounted display/media. Explicit invalidation still clears. */
  async refresh(domains: readonly CacheDomain[]): Promise<boolean> {
    return this.scope ? this.refreshScope(this.scope, domains) : true;
  }

  async refreshScope(
    scope: string,
    domains: readonly CacheDomain[],
  ): Promise<boolean> {
    return this.invalidateScope(scope, domains, undefined, "refresh");
  }

  /** Also used when removing a saved (currently inactive) account. */
  async invalidateScope(
    scope: string,
    domains?: readonly CacheDomain[],
    reason?: CacheDenialReason,
    mode?: CacheInvalidation["mode"],
  ): Promise<boolean> {
    if (!reason && mode === "repair") return this.repairScope(scope);
    const observe = this.observe();
    observe("clear-start");
    this.cancelWrites(scope, domains);
    const previous = this.invalidations.get(scope);
    const recoveringFailedClear =
      this.blockedStorageScopes.has(scope) && !previous;
    let effectiveDomains = recoveringFailedClear ? undefined : domains;
    let effectiveMode =
      !reason && effectiveDomains && mode === "refresh" ? mode : undefined;
    if (scope === this.scope) {
      // A separate live owner can deny access before cached content revalidates.
      // Fence display even when the adapter has no peer notifications.
      if (reason) this.emit({ kind: "denied", scope, domains, reason });
      this.cancelFlights(effectiveDomains);
      this.emit({
        kind: "invalidate",
        scope,
        domains: effectiveDomains,
        ...(reason ? { reason } : {}),
        ...(effectiveMode ? { mode: effectiveMode } : {}),
      });
    }
    if (!effectiveMode) this.blockedStorageScopes.add(scope);
    const operation = (async () => {
      const previousSucceeded = await previous;
      let mayContinueCleanup = true;
      try {
        if (
          previous &&
          !previousSucceeded &&
          effectiveDomains &&
          this.blockedStorageScopes.has(scope)
        ) {
          // Recovery clears every domain's durable generation. Mounted owners
          // must retire and restart before that fence advances, including reads
          // outside the originally requested domains that were left running.
          effectiveDomains = undefined;
          effectiveMode = undefined;
          this.cancelWrites(scope);
          if (scope === this.scope) {
            this.cancelFlights();
            this.emit({ kind: "invalidate", scope });
          }
        }
        // After any failed clear, clear the whole scope before trusting disk again.
        await this.storageOperation(async () => {
          if (reason && domains && !effectiveDomains) {
            // The recovery's physical cleanup is wider than its denial. Peers
            // must latch only the authoritative domains, then refresh the rest.
            await this.storage.invalidate(scope, domains, reason);
            // A timed-out native first step may settle later; never admit a
            // second write after the shared operation's deadline has expired.
            if (!mayContinueCleanup) return;
            await this.storage.invalidate(scope, undefined, undefined);
          } else if (effectiveMode) {
            await this.storage.invalidate(
              scope,
              effectiveDomains,
              reason,
              effectiveMode,
            );
          } else {
            await this.storage.invalidate(scope, effectiveDomains, reason);
          }
        });
        return true;
      } catch {
        return false;
      } finally {
        mayContinueCleanup = false;
      }
    })();
    this.invalidations.set(scope, operation);
    const succeeded = await operation;
    observe(succeeded ? "clear-complete" : "clear-failed");
    if (this.invalidations.get(scope) === operation) {
      this.invalidations.delete(scope);
      if (succeeded) {
        this.blockedStorageScopes.delete(scope);
        if (!effectiveDomains) this.degradedStorageScopes.delete(scope);
      } else if (effectiveMode === "refresh") {
        this.degradedStorageScopes.add(scope);
        void this.repairScope(scope);
      }
    }
    return succeeded;
  }

  /** Physical cleanup never substitutes for an authoritative withdrawal. */
  private repairScope(scope: string): Promise<boolean> {
    const pending = this.repairs.get(scope);
    if (pending) return pending;
    if (
      this.blockedStorageScopes.has(scope) ||
      this.now() < (this.repairAfter.get(scope) ?? 0)
    )
      return Promise.resolve(false);
    this.degradedStorageScopes.add(scope);
    this.cancelWrites(scope);
    this.repairAfter.set(scope, this.now() + 30_000);
    const observe = this.observe();
    observe("repair-start");
    const repair = this.storageOperation(() =>
      this.storage.invalidate(scope, undefined, undefined, "repair"),
    )
      .then(
        () => {
          this.degradedStorageScopes.delete(scope);
          observe("repair-complete");
          return true;
        },
        () => {
          observe("repair-failed");
          return false;
        },
      )
      .finally(() => {
        if (this.repairs.get(scope) === repair) this.repairs.delete(scope);
      });
    this.repairs.set(scope, repair);
    return repair;
  }

  private cancelWrites(
    scope?: string,
    domains?: readonly CacheDomain[],
    quarantine = false,
  ): void {
    for (const write of this.writes.values()) {
      if (
        (scope === undefined || write.scope === scope) &&
        (!domains || domains.includes(write.domain))
      ) {
        if (quarantine && write.started)
          this.degradedStorageScopes.add(write.scope);
        write.controller.abort();
      }
    }
  }

  read<T>(
    resource: CacheResource<T>,
    options: CacheReadOptions<T> = {},
  ): Promise<CacheReadResult<T>> {
    if (!this.scope || options.signal?.aborted) {
      return Promise.reject(new CacheReadError("obsolete", "runtime-fence"));
    }
    const scope = this.scope;
    const epoch = this.epoch;
    const key = createCacheKey(resource);
    // A hidden disk lookup must neither suppress validation nor join its wait.
    // Storage identity remains unchanged; only live flight ownership differs.
    const flightKey = options.cacheOnly ? `cache-only:${key}` : key;
    let flight = this.flights.get(flightKey);
    if (flight?.controller.signal.aborted) {
      this.flights.delete(flightKey);
      flight = undefined;
    }
    if (!flight) {
      if (this.flights.size >= 64)
        return Promise.reject(new CacheReadError("unavailable"));
      flight = {
        domain: resource.domain,
        controller: new AbortController(),
        listeners: new Set(),
        promise: undefined as unknown as Promise<CacheReadResult<unknown>>,
        force: options.force ?? false,
        cacheOnly: options.cacheOnly ?? false,
        consumers: 0,
      };
      const owner = flight;
      // Defer work until the first caller has attached its cached publication callback.
      owner.promise = Promise.resolve()
        .then(() => this.run(resource, scope, epoch, key, owner))
        .finally(() => {
          if (this.flights.get(flightKey) === owner)
            this.flights.delete(flightKey);
        });
      this.flights.set(flightKey, owner);
    } else if (options.force) {
      flight.force = true;
    }
    return this.attach<T>(flight, options);
  }

  /** Low-priority warming only. Callers serialize resources and cancel on loss
   * of focus/connectivity. UI reads never wait for optional persistence.
   * A resolved warm means the persistence attempt settled, not a storage ACK. */
  async prefetch<T>(
    resource: CacheResource<T>,
    { signal: caller }: { signal: AbortSignal },
  ): Promise<CacheReadResult<T>> {
    const admission = this.admission;
    const controller = new AbortController();
    const { signal } = controller;
    const cancel = () => controller.abort();
    caller.addEventListener("abort", cancel, { once: true });
    if (caller.aborted) cancel();
    const unsubscribe = this.subscribe((event) => {
      if (
        event.kind === "scope" ||
        (event.scope === admission.scope &&
          (!event.domains || event.domains.includes(resource.domain)))
      )
        cancel();
    });
    const check = () => {
      if (!admission.scope || signal.aborted || this.admission !== admission)
        throw new CacheReadError("obsolete", "runtime-fence");
    };
    try {
      check();
      // Do not enqueue more native work behind foreground reads or their writes.
      // Recheck after reads settle, because those reads may have created writes.
      for (;;) {
        const pending = [
          ...[...this.flights.values()].map((flight) => flight.promise),
          ...[...this.writes.values()]
            .filter((write) => write.scope === admission.scope)
            .map((write) => write.done),
        ];
        if (!pending.length) break;
        await abortable(Promise.allSettled(pending), signal);
        check();
      }
      const result = await this.read(resource, { signal });
      const write = this.writes.get(
        JSON.stringify([admission.scope, createCacheKey(resource)]),
      );
      if (write) await abortable(write.done, signal);
      check();
      return result;
    } finally {
      unsubscribe();
      caller.removeEventListener("abort", cancel);
    }
  }

  private attach<T>(
    flight: Flight,
    options: CacheReadOptions<T>,
  ): Promise<CacheReadResult<T>> {
    return new Promise((resolve, reject) => {
      let settled = false;
      flight.consumers++;
      const onCached: CachedListener = (value) => {
        if (settled) return;
        try {
          options.onCached?.(copyResult(value as CacheReadResult<T>));
        } catch {
          // A view callback cannot break another subscriber or the network read.
        }
      };
      const cleanup = (cancelFlight = true) => {
        settled = true;
        flight.listeners.delete(onCached);
        options.signal?.removeEventListener("abort", abort);
        flight.controller.signal.removeEventListener("abort", abort);
        if (--flight.consumers === 0 && cancelFlight) flight.controller.abort();
      };
      const abort = () => {
        if (settled) return;
        cleanup();
        reject(flight.failure ?? new CacheReadError("obsolete", "cancelled"));
      };
      flight.listeners.add(onCached);
      options.signal?.addEventListener("abort", abort, { once: true });
      flight.controller.signal.addEventListener("abort", abort, { once: true });
      if (flight.cached) onCached(flight.cached);
      flight.promise.then(
        (value) => {
          if (settled) return;
          // Successful publication is not cancellation. A fast network response
          // can finish before a queued native read supplies the generation needed
          // by optional persistence. Keep that bounded read alive; writes retain
          // their own admission/clear cancellation fences.
          cleanup(false);
          resolve(copyResult(value as CacheReadResult<T>));
        },
        (error: unknown) => {
          if (settled) return;
          cleanup();
          reject(error);
        },
      );
    });
  }

  private async run<T>(
    resource: CacheResource<T>,
    scope: string,
    epoch: number,
    key: string,
    flight: Flight,
  ): Promise<CacheReadResult<T>> {
    const started = this.now();
    const observe = this.observe(resource.diagnosticFamily);
    const page = resource.page;
    const pageFamily = page
      ? createCacheKey({ ...resource, page: { index: 0 } })
      : undefined;
    const familyId = pageFamily
      ? JSON.stringify([scope, pageFamily])
      : undefined;
    const persistPage =
      !page ||
      (page.index < CLIENT_CACHE_MAX_PAGES &&
        (page.index === 0 || page.revision !== undefined));
    const check = (checkPage = true) => {
      if (
        this.scope !== scope ||
        this.epoch !== epoch ||
        flight.controller.signal.aborted
      ) {
        this.record(resource.domain, "obsolete");
        throw new CacheReadError("obsolete", "runtime-fence");
      }
      if (
        checkPage &&
        page &&
        page.index > 0 &&
        page.revision !== undefined &&
        familyId &&
        this.pageHeads.has(familyId) &&
        this.pageHeads.get(familyId) !== page.revision
      )
        throw new CacheReadError("obsolete", "page-publish");
    };
    let networkFinished = false;
    try {
      check();
      if (this.degradedStorageScopes.has(scope)) void this.repairScope(scope);
      let reservedPageRevision: number | undefined;
      const restored: { entry: CacheEntry | null } = { entry: null };
      let cached: T | undefined;
      let acceptLateSnapshot:
        ((snapshot: CacheStorageSnapshot) => void) | undefined;
      const storageRead = (
        persistPage
          ? this.restoreSnapshot(
              scope,
              key,
              page?.index === 0,
              flight.controller.signal,
              () => this.scope === scope && this.epoch === epoch,
              (late) => acceptLateSnapshot?.(late),
              observe,
            )
          : Promise.resolve(null)
      ).catch((error: unknown) => {
        if (!(error instanceof CacheReadError))
          this.record(resource.domain, "storage-failure");
        return null;
      });
      const snapshot = storageRead
        .then((read) => read?.wait ?? null)
        .catch(() => {
          this.record(resource.domain, "storage-failure");
          return null;
        });
      // Persistence consumes the original operation's actual result, not the UI
      // wait deadline. It must never acquire a new generation after validation.
      const completedSnapshot = storageRead
        .then((read) => read?.completion ?? null)
        .catch(() => null);
      const restore = (snapshot: CacheStorageSnapshot | null) => {
        if (!snapshot || networkFinished || flight.controller.signal.aborted)
          return;
        try {
          check();
          reservedPageRevision = snapshot.pageRevision;
          const candidate = snapshot.entry;
          if (
            candidate &&
            candidate.schema === CLIENT_CACHE_SCHEMA &&
            candidate.scope === scope &&
            candidate.key === key &&
            candidate.domain === resource.domain &&
            candidate.representation === resource.representation &&
            (!page ||
              (candidate.pageFamily === pageFamily &&
                candidate.pageIndex === page.index &&
                (page.index === 0 ||
                  candidate.pageRevision === page.revision))) &&
            candidate.bytes <=
              this.limits.domains[resource.domain].maxEntryBytes &&
            Number.isFinite(candidate.validatedAt) &&
            candidate.validatedAt <= this.now() &&
            (hasRevisionRetention(candidate) ||
              candidate.retainUntil > this.now()) &&
            candidate.bytes === utf8ByteLength(candidate.payload)
          ) {
            const parsed: unknown = JSON.parse(candidate.payload);
            if (
              resource.validate(parsed) &&
              (resource.validateStored?.(parsed) ?? true)
            ) {
              cached = resource.restore ? resource.restore(parsed) : parsed;
              restored.entry = candidate;
            }
          }
          if (canDisplay()) publishDisk();
        } catch (error) {
          if (!(error instanceof CacheReadError))
            this.record(resource.domain, "storage-failure");
        }
      };
      acceptLateSnapshot = restore;
      const restoration = snapshot.then(restore);
      const policy = this.limits.domains[resource.domain];
      const displayMs = getCacheDisplayMs(resource, this.limits);
      const canDisplay = () =>
        restored.entry !== null &&
        (hasRevisionRetention(restored.entry) ||
          this.now() - restored.entry.validatedAt < displayMs) &&
        !(
          page?.index === 0 &&
          familyId &&
          this.pageHeads.has(familyId) &&
          this.pageHeads.get(familyId) !== restored.entry.pageRevision
        );
      const diskResult = (): CacheReadResult<T> => ({
        data: cached as T,
        updatedAt: restored.entry!.validatedAt,
        retained: hasRevisionRetention(restored.entry),
        source: "disk",
        stale:
          restored.entry!.needsRevalidation === true ||
          this.now() - restored.entry!.validatedAt >= policy.freshMs,
        refreshFailed: false,
        ...(restored.entry?.pageRevision != null
          ? { pageRevision: restored.entry.pageRevision }
          : {}),
      });
      const publishDisk = () => {
        if (
          page?.index === 0 &&
          familyId &&
          restored.entry?.pageRevision != null
        )
          this.rememberPageHead(familyId, restored.entry.pageRevision);
        const result = diskResult();
        this.record(resource.domain, result.stale ? "stale-hit" : "hit");
        flight.cached = result;
        for (const listener of flight.listeners) listener(result);
      };
      if (flight.cacheOnly) {
        // There is no network race in this mode. Allow the existing bounded
        // storage wait to finish, including stale-but-displayable snapshots.
        await abortable(restoration, flight.controller.signal);
        check();
        if (canDisplay()) return diskResult();
        this.record(resource.domain, "miss");
        throw new CacheReadError("unavailable");
      }
      let timer!: ReturnType<typeof setTimeout>;
      try {
        await abortable(
          Promise.race([
            restoration,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, CACHE_RESTORE_HEAD_START_MS);
            }),
          ]),
          flight.controller.signal,
        );
      } finally {
        clearTimeout(timer);
      }
      check();
      if (canDisplay() && !diskResult().stale && !flight.force)
        return diskResult();
      if (!canDisplay()) this.record(resource.domain, "miss");
      let response;
      try {
        const release = await this.acquireFetch(flight.controller.signal);
        let completion: ReturnType<typeof resource.fetch> | undefined;
        try {
          check();
          this.record(resource.domain, "revalidate");
          completion = resource.fetch({
            signal: flight.controller.signal,
            validators: validators(restored.entry),
          });
          response = await abortable(completion, flight.controller.signal);
          check();
          if (response.status === "not-modified" && !restored.entry) {
            completion = resource.fetch({
              signal: flight.controller.signal,
              validators: {},
            });
            response = await abortable(completion, flight.controller.signal);
            check();
            if (response.status === "not-modified")
              throw new CacheReadError("invalid-response");
          }
        } finally {
          // Consumers retire promptly, but a cancelled fetch still owns its
          // slot until physical work (including 304 repair/teardown) settles.
          // Keep this count across runtime changes; never lend an old slot to
          // the next account merely because the outer abort race completed.
          if (completion) void completion.then(release, release);
          else release();
        }
      } catch (error) {
        check();
        const failure =
          error instanceof CacheReadError
            ? error
            : new CacheReadError("unavailable");
        if (["unauthorized", "forbidden", "not-found"].includes(failure.code)) {
          flight.failure = failure;
          const denialDomains =
            failure.code === "unauthorized"
              ? undefined
              : [
                  ...new Set([
                    resource.domain,
                    ...(resource.denialDomains ?? []),
                  ]),
                ];
          await this.invalidateScope(
            scope,
            denialDomains,
            failure.code as CacheDenialReason,
          );
          throw failure;
        }
        if (failure.code === "revision-changed") {
          // A confirmed replacement is not an outage. Retire the old bytes'
          // projections durably, so a restart cannot resurrect that stale slot.
          flight.failure = failure;
          await this.invalidateScope(
            scope,
            [...new Set([resource.domain, ...(resource.denialDomains ?? [])])],
            "revision-changed",
          );
          throw failure;
        }
        if (failure.code === "unavailable") {
          // A cold offline open may obtain its only usable content from disk.
          await abortable(restoration, flight.controller.signal);
          check();
          if (canDisplay()) return { ...diskResult(), refreshFailed: true };
        }
        throw failure;
      }
      networkFinished = true;
      const entry = restored.entry;
      if (
        response.status !== "modified" &&
        response.status !== "not-modified"
      ) {
        throw new CacheReadError("invalid-response");
      }
      const data =
        response.status === "modified" ? response.data : (cached as T);
      if (!resource.validate(data))
        throw new CacheReadError("invalid-response");
      let payload: string;
      try {
        payload = JSON.stringify(data);
        if (payload === undefined) throw new Error("Not JSON");
      } catch {
        throw new CacheReadError("invalid-response");
      }
      const validatedAt = this.now();
      const pageRevision =
        page?.index === 0
          ? entry?.payload === payload &&
            (!familyId ||
              !this.pageHeads.has(familyId) ||
              this.pageHeads.get(familyId) === entry.pageRevision)
            ? (entry.pageRevision ?? reservedPageRevision)
            : reservedPageRevision
          : entry && entry.payload !== payload
            ? undefined
            : page?.revision;
      if (page?.index === 0 && familyId)
        this.rememberPageHead(familyId, pageRevision);
      else if (page && familyId && entry && entry.payload !== payload)
        this.rememberPageHead(familyId, undefined);
      if (persistPage) {
        this.persist(
          {
            schema: CLIENT_CACHE_SCHEMA,
            scope,
            key,
            domain: resource.domain,
            representation: resource.representation,
            payload,
            bytes: utf8ByteLength(payload),
            validatedAt,
            accessedAt: validatedAt,
            retainUntil:
              response.cacheable === false ||
              resource.validateStored?.(data) === false ||
              hasRevisionRetention(response)
                ? validatedAt
                : validatedAt + policy.retainMs,
            ...(page
              ? {
                  pageFamily,
                  pageIndex: page.index,
                  pageRevision: page.index === 0 ? pageRevision : page.revision,
                }
              : {}),
            ...(response.status === "not-modified"
              ? { ...validators(entry), ...validators(response) }
              : validators(response)),
            retention:
              response.cacheable !== false &&
              resource.validateStored?.(data) !== false
                ? response.retention
                : undefined,
          },
          completedSnapshot,
          observe,
        );
      }
      check(false);
      return {
        data,
        updatedAt: validatedAt,
        retained: hasRevisionRetention(response),
        source: response.status === "modified" ? "network" : "validated",
        stale: false,
        refreshFailed: false,
        ...(pageRevision !== undefined ? { pageRevision } : {}),
      };
    } finally {
      networkFinished = true;
      try {
        this.options.diagnostics?.readDuration?.(
          resource.domain,
          Math.max(0, this.now() - started),
        );
      } catch {
        /* Diagnostics cannot break a successful read. */
      }
    }
  }

  private async restoreSnapshot(
    scope: string,
    key: string,
    head: boolean,
    signal: AbortSignal,
    current: () => boolean,
    onLate: (snapshot: CacheStorageSnapshot) => void,
    observe: (phase: CachePersistencePhase) => void,
  ): Promise<{
    wait: Promise<CacheStorageSnapshot>;
    completion: Promise<CacheStorageSnapshot>;
  } | null> {
    let invalidation = this.invalidations.get(scope);
    if (invalidation) {
      let expired = false;
      let timer!: ReturnType<typeof setTimeout>;
      const deadline = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          expired = true;
          resolve();
        }, CACHE_STORAGE_DEADLINE_MS);
      });
      try {
        while (invalidation && !expired) {
          await abortable(Promise.race([invalidation, deadline]), signal);
          invalidation = this.invalidations.get(scope);
        }
        if (expired) return null;
      } finally {
        clearTimeout(timer);
      }
    }
    if (!this.canRestoreScope(scope) || !current()) return null;
    const operation = this.storageOperation(
      () => {
        if (!current() || !this.canRestoreScope(scope))
          throw new CacheStorageNotStartedError();
        return head
          ? this.storage.read(
              scope,
              key,
              this.now(),
              { reservePageRevision: true },
              signal,
            )
          : this.storage.read(scope, key, this.now(), undefined, signal);
      },
      (late) => {
        // The wait budget is not an eligibility deadline. An already-started
        // native read may finish while the network is still pending; the caller
        // rechecks age/identity and never replaces a completed network result.
        if (!signal.aborted && current() && this.canRestoreScope(scope))
          onLate(late);
      },
      signal,
      (phase) => observe(`restore-${phase}`),
    );
    return { wait: operation, completion: operation.completion };
  }

  private rememberPageHead(family: string, revision: number | undefined): void {
    this.pageHeads.delete(family);
    this.pageHeads.set(family, revision);
    if (this.pageHeads.size > this.limits.maxEntries)
      this.pageHeads.delete(this.pageHeads.keys().next().value!);
  }

  private persist(
    entry: CacheEntry,
    snapshot: Promise<CacheStorageSnapshot | null>,
    observe: (phase: CachePersistencePhase) => void,
  ): void {
    observe("candidate");
    const id = JSON.stringify([entry.scope, entry.key]);
    const previous = this.writes.get(id);
    if (!previous && this.writes.size >= 64) {
      observe("capacity");
      return;
    }
    previous?.controller.abort();
    const admission = this.admission;
    const write = {
      scope: entry.scope,
      domain: entry.domain,
      controller: new AbortController(),
      started: false,
      done: Promise.resolve(),
    };
    this.writes.set(id, write);
    write.done = (async () => {
      const restored = await snapshot;
      if (!restored) {
        observe("generation-unavailable");
        return;
      }
      if (entry.pageIndex === 0 && entry.pageRevision == null)
        entry = { ...entry, pageRevision: restored.pageRevision };
      const pending = this.invalidations.get(entry.scope);
      if (pending) await abortable(pending, write.controller.signal);
      return this.storageOperation(
        () => {
          if (
            write.controller.signal.aborted ||
            this.admission !== admission ||
            !this.canRestoreScope(entry.scope)
          )
            throw new CacheStorageNotStartedError();
          write.started = true;
          return this.storage.commit(
            entry,
            restored.generation,
            this.limits,
            this.now(),
            write.controller.signal,
          );
        },
        undefined,
        write.controller.signal,
        (phase) => observe(`commit-${phase}`),
      ).completion;
    })()
      .then((committed) => {
        if (!committed) return;
        observe(committed.status);
        if (
          committed.status === "stored" &&
          entry.pageIndex === 0 &&
          entry.pageFamily &&
          committed.pageRevision !== undefined &&
          this.admission === admission &&
          !write.controller.signal.aborted &&
          this.writes.get(id) === write
        )
          this.rememberPageHead(
            JSON.stringify([entry.scope, entry.pageFamily]),
            committed.pageRevision,
          );
        if (committed.evicted)
          this.record(entry.domain, "eviction", committed.evicted);
        if (committed.status === "obsolete")
          this.record(entry.domain, "obsolete");
      })
      .catch((error: unknown) => {
        if (write.controller.signal.aborted) {
          observe("cancelled");
          return;
        }
        this.record(entry.domain, "storage-failure");
        if (!(error instanceof CacheStorageNotStartedError)) {
          this.degradedStorageScopes.add(entry.scope);
          void this.repairScope(entry.scope);
        }
      })
      .finally(() => {
        if (this.writes.get(id) === write) this.writes.delete(id);
      });
  }

  private async acquireFetch(signal: AbortSignal): Promise<() => void> {
    while (this.activeFetches >= this.maxFetch) {
      await new Promise<void>((resolve, reject) => {
        const done = () => {
          this.fetchWaiters.delete(done);
          signal.removeEventListener("abort", abort);
          resolve();
        };
        const abort = () => {
          this.fetchWaiters.delete(done);
          reject(new CacheReadError("obsolete", "cancelled"));
        };
        this.fetchWaiters.add(done);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      });
    }
    if (signal.aborted) throw new CacheReadError("obsolete", "cancelled");
    this.activeFetches++;
    return () => {
      this.activeFetches--;
      this.fetchWaiters.values().next().value?.();
    };
  }

  private cancelFlights(domains?: readonly CacheDomain[]): void {
    if (!domains) this.epoch++;
    for (const [key, flight] of this.flights) {
      if (domains && !domains.includes(flight.domain)) continue;
      flight.controller.abort();
      this.flights.delete(key);
    }
  }

  private emit(change: CacheChange): void {
    for (const listener of this.changes) {
      try {
        listener(change);
      } catch {
        /* Other lifecycle subscribers must still run. */
      }
    }
  }

  private record(
    domain: CacheDomain,
    event: Parameters<CacheDiagnostics["record"]>[1],
    count = 1,
  ): void {
    try {
      this.options.diagnostics?.record(domain, event, count);
    } catch {
      /* Diagnostics are best effort. */
    }
  }
}
