import { CacheReadError } from "./errors";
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
} from "./policies";
import type {
  CacheDiagnostics,
  CacheDenialReason,
  CacheDomain,
  CacheEntry,
  CacheInvalidation,
  CacheLimits,
  CacheReadOptions,
  CacheReadResult,
  CacheResource,
  CacheValidators,
  ClientCacheStorage,
} from "./types";

type CachedListener = (result: CacheReadResult<unknown>) => void;

interface Flight {
  domain: CacheDomain;
  controller: AbortController;
  listeners: Set<CachedListener>;
  cached?: CacheReadResult<unknown>;
  promise: Promise<CacheReadResult<unknown>>;
  force: boolean;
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
  private readonly flights = new Map<string, Flight>();
  private readonly changes = new Set<(change: CacheChange) => void>();
  private readonly invalidations = new Map<string, Promise<boolean>>();
  private readonly blockedStorageScopes = new Set<string>();
  private readonly unsubscribeStorage?: () => void;
  private activeFetches = 0;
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
    } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.limits = options.limits ?? CLIENT_CACHE_LIMITS;
    this.unsubscribeStorage = storage.subscribe?.(
      ({ scope, domains, reason, mode }) => {
        if (scope !== this.scope) return;
        // Denial is not a mutation-triggered refresh. Notify before cancellation,
        // and never persist/rebroadcast a peer event back to its sender.
        if (reason) this.emit({ kind: "denied", scope, domains, reason });
        this.cancelFlights(domains);
        this.emit({
          kind: "invalidate",
          scope,
          domains,
          ...(!reason && domains && mode === "refresh" ? { mode } : {}),
        });
      },
    );
  }

  /** Auth owns eligibility. null means protected cache must not be read. */
  setScope(scope: string | null): void {
    if (this.scope === scope) return;
    this.cancelFlights();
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
    return !this.blockedStorageScopes.has(scope);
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

  /** Non-destructive mutations retire JSON, not eligible mounted display/media. */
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
        ...(effectiveMode ? { mode: effectiveMode } : {}),
      });
    }
    this.blockedStorageScopes.add(scope);
    const operation = (async () => {
      const previousSucceeded = await previous;
      let mayContinueCleanup = true;
      try {
        if (previous && !previousSucceeded && effectiveDomains) {
          // Recovery clears every domain's durable generation. Mounted owners
          // must retire and restart before that fence advances, including reads
          // outside the originally requested domains that were left running.
          effectiveDomains = undefined;
          effectiveMode = undefined;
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
    if (this.invalidations.get(scope) === operation) {
      this.invalidations.delete(scope);
      if (succeeded) this.blockedStorageScopes.delete(scope);
    }
    return succeeded;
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
    let flight = this.flights.get(key);
    if (flight?.controller.signal.aborted) {
      this.flights.delete(key);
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
        consumers: 0,
      };
      const owner = flight;
      // Defer work until the first caller has attached its cached publication callback.
      owner.promise = Promise.resolve()
        .then(() => this.run(resource, scope, epoch, key, owner))
        .finally(() => {
          if (this.flights.get(key) === owner) this.flights.delete(key);
        });
      this.flights.set(key, owner);
    } else if (options.force) {
      flight.force = true;
    }
    return this.attach<T>(flight, options);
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
      const cleanup = () => {
        settled = true;
        flight.listeners.delete(onCached);
        options.signal?.removeEventListener("abort", abort);
        flight.controller.signal.removeEventListener("abort", abort);
        if (--flight.consumers === 0) flight.controller.abort();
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
          cleanup();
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
    const page = resource.page;
    const pageFamily = page
      ? createCacheKey({ ...resource, page: { index: 0 } })
      : undefined;
    const persistPage =
      !page ||
      (page.index < CLIENT_CACHE_MAX_PAGES &&
        (page.index === 0 || page.revision !== undefined));
    const check = () => {
      if (
        this.scope !== scope ||
        this.epoch !== epoch ||
        flight.controller.signal.aborted
      ) {
        this.record(resource.domain, "obsolete");
        throw new CacheReadError("obsolete", "runtime-fence");
      }
    };
    try {
      let invalidation = this.invalidations.get(scope);
      let clearWaitExpired = false;
      if (invalidation) {
        // A later clear can replace the queue tail while this read awaits an
        // earlier one. Observe the current tail until storage is eligible; a
        // single captured promise can silently turn a valid refresh into a
        // network-only result and leave the previous disk revision behind.
        let timer!: ReturnType<typeof setTimeout>;
        const deadline = new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            clearWaitExpired = true;
            resolve();
          }, CACHE_STORAGE_DEADLINE_MS);
        });
        try {
          while (invalidation && !clearWaitExpired) {
            await abortable(
              Promise.race([invalidation, deadline]),
              flight.controller.signal,
            );
            check();
            invalidation = this.invalidations.get(scope);
          }
        } finally {
          clearTimeout(timer);
        }
      }
      check();
      let generation: number | undefined;
      let entry: CacheEntry | null = null;
      let cached: T | undefined;
      if (
        persistPage &&
        !clearWaitExpired &&
        !this.blockedStorageScopes.has(scope)
      ) {
        try {
          const snapshot = await abortable(
            this.storageOperation(
              () => {
                check();
                return this.storage.read(scope, key, this.now());
              },
              undefined,
              flight.controller.signal,
            ),
            flight.controller.signal,
          );
          check();
          generation = snapshot.generation;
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
            candidate.retainUntil > this.now() &&
            candidate.bytes === utf8ByteLength(candidate.payload)
          ) {
            const parsed: unknown = JSON.parse(candidate.payload);
            if (
              resource.validate(parsed) &&
              (resource.validateStored?.(parsed) ?? true)
            ) {
              entry = candidate;
              cached = parsed;
            }
          }
        } catch (error) {
          if (error instanceof CacheReadError) throw error;
          this.record(resource.domain, "storage-failure");
        }
      }
      check();
      const policy = this.limits.domains[resource.domain];
      const canDisplay = () =>
        entry !== null && this.now() - entry.validatedAt < policy.displayMs;
      const diskResult = (): CacheReadResult<T> => ({
        data: cached as T,
        updatedAt: entry!.validatedAt,
        source: "disk",
        stale: this.now() - entry!.validatedAt >= policy.freshMs,
        refreshFailed: false,
        ...(entry?.pageRevision != null
          ? { pageRevision: entry.pageRevision }
          : {}),
      });
      if (canDisplay()) {
        const result = diskResult();
        this.record(resource.domain, result.stale ? "stale-hit" : "hit");
        flight.cached = result;
        for (const listener of flight.listeners) listener(result);
        check();
        if (!result.stale && !flight.force) return result;
      } else {
        this.record(resource.domain, "miss");
      }
      let response;
      try {
        const release = await this.acquireFetch(flight.controller.signal);
        try {
          check();
          this.record(resource.domain, "revalidate");
          response = await abortable(
            resource.fetch({
              signal: flight.controller.signal,
              validators: validators(entry),
            }),
            flight.controller.signal,
          );
          check();
          if (response.status === "not-modified" && !entry) {
            response = await abortable(
              resource.fetch({
                signal: flight.controller.signal,
                validators: {},
              }),
              flight.controller.signal,
            );
            check();
            if (response.status === "not-modified")
              throw new CacheReadError("invalid-response");
          }
        } finally {
          release();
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
        if (failure.code === "unavailable" && canDisplay()) {
          return { ...diskResult(), refreshFailed: true };
        }
        throw failure;
      }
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
      let pageRevision = page?.revision;
      if (generation !== undefined) {
        try {
          const committed = await this.storageOperation(
            () => {
              check();
              return this.storage.commit(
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
                    resource.validateStored?.(data) === false
                      ? validatedAt
                      : validatedAt + policy.retainMs,
                  ...(page
                    ? {
                        pageFamily,
                        pageIndex: page.index,
                        pageRevision: page.revision,
                      }
                    : {}),
                  ...(response.status === "not-modified"
                    ? { ...validators(entry), ...validators(response) }
                    : validators(response)),
                },
                generation!,
                this.limits,
                this.now(),
              );
            },
            undefined,
            flight.controller.signal,
          );
          check();
          if (committed.status === "obsolete")
            throw new CacheReadError("obsolete", "storage-fence");
          pageRevision =
            committed.status === "stored" ? committed.pageRevision : undefined;
          if (committed.evicted)
            this.record(resource.domain, "eviction", committed.evicted);
        } catch (error) {
          if (error instanceof CacheReadError) throw error;
          // A timed-out native write may still commit later. Do not trust this
          // scope again until an explicit successful clear fences that write.
          // This is persistence quarantine only: the valid network result and
          // unrelated resources/accounts must remain usable.
          if (!(error instanceof CacheStorageNotStartedError))
            this.blockedStorageScopes.add(scope);
          this.record(resource.domain, "storage-failure");
        }
      }
      check();
      return {
        data,
        updatedAt: validatedAt,
        source: response.status === "modified" ? "network" : "validated",
        stale: false,
        refreshFailed: false,
        ...(pageRevision !== undefined ? { pageRevision } : {}),
      };
    } finally {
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

  private async acquireFetch(signal: AbortSignal): Promise<() => void> {
    while (this.activeFetches >= 4) {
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
