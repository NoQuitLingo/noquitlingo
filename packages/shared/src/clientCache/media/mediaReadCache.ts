import { CacheReadError } from "../errors";
import { runWithRequestDeadline } from "@lumoralingo/api";
import {
  CACHE_STORAGE_DEADLINE_MS,
  createStorageDeadline,
} from "../storageDeadline";
import type { CacheDenialReason, CacheValidators } from "../types";
import type { ConditionalImage } from "./conditionalImage";
import {
  MEDIA_CACHE_LIMITS,
  type MediaEntry,
  type MediaFile,
  type MediaStorage,
  type MediaCacheLimits,
} from "./types";
import { isMediaKey } from "./validation";

export interface MediaResource {
  key: string;
  fetch(context: {
    signal: AbortSignal;
    validators: CacheValidators;
  }): Promise<ConditionalImage>;
}
export interface MediaReadResult {
  file: MediaFile | null;
  updatedAt: number;
  source: "disk" | "network" | "validated";
  refreshFailed: boolean;
}
export interface MediaCacheChange {
  kind: "scope" | "invalidate" | "denied" | "revision-changed";
  scope: string | null;
  reason?: CacheDenialReason;
  key?: string;
}
type HeldResult = Omit<MediaReadResult, "file"> & {
  file: ReturnType<typeof holdFile> | null;
};
interface Flight {
  controller: AbortController;
  consumers: number;
  cached?: HeldResult;
  held: Set<ReturnType<typeof holdFile>>;
  listeners: Set<(value: HeldResult) => void>;
  promise: Promise<HeldResult>;
  force: boolean;
  failure?: CacheReadError;
}

/** Each visible consumer owns one lease. Closing an in-flight read cannot revoke
 * a Blob URL still displayed by another consumer. Views release on replacement. */
function holdFile(file: MediaFile) {
  let references = 1;
  const release = () => {
    if (--references === 0) file.release();
  };
  return {
    release,
    lease(): MediaFile {
      references++;
      let released = false;
      return {
        ...file,
        release() {
          if (!released) {
            released = true;
            release();
          }
        },
      };
    },
  };
}
const deliver = (value: HeldResult): MediaReadResult => ({
  ...value,
  file: value.file?.lease() ?? null,
});

/** Scoped raster read coordinator. No audio/document downloads, business writes,
 * signed URLs, or UI state live here. Platforms own only index/files and transport. */
export class MediaReadCache {
  private scope: string | null = null;
  private epoch = 0;
  private flights = new Map<string, Flight>();
  private changes = new Set<(event: MediaCacheChange) => void>();
  private clearing = new Map<string, Promise<boolean>>();
  private blocked = new Set<string>();
  private operation = createStorageDeadline();
  private active = 0;
  private waiters = new Set<() => void>();
  private unsubscribe: (() => void) | undefined;

  constructor(
    private storage: MediaStorage,
    private now: () => number = Date.now,
    readonly limits: MediaCacheLimits = MEDIA_CACHE_LIMITS,
  ) {
    this.unsubscribe = storage.subscribe?.((change) =>
      this.acceptInvalidation(change.scope, change.reason, change.key),
    );
  }
  getScope() {
    return this.scope;
  }
  setScope(scope: string | null) {
    if (scope === this.scope) return;
    this.cancel();
    this.scope = scope;
    this.emit({ kind: "scope", scope });
  }
  subscribe(listener: (event: MediaCacheChange) => void) {
    this.changes.add(listener);
    return () => {
      this.changes.delete(listener);
    };
  }
  dispose() {
    this.unsubscribe?.();
    this.setScope(null);
    this.changes.clear();
  }
  usage(scope?: string) {
    return this.operation(() => this.storage.usage(scope));
  }
  /** Peer JSON invalidation is broadcast only after the shared media store was
   * cleared. Fence this runtime's requests without clearing/rebroadcasting again. */
  acceptInvalidation(scope: string, reason?: CacheDenialReason, key?: string) {
    if (scope === this.scope) {
      if (reason)
        this.emit({
          kind: reason === "revision-changed" ? "revision-changed" : "denied",
          scope,
          reason,
          key,
        });
      if (key) {
        const flight = this.flights.get(key);
        if (flight && reason) flight.failure = new CacheReadError(reason);
        flight?.controller.abort();
        this.flights.delete(key);
      } else this.cancel();
    }
    this.emit({ kind: "invalidate", scope, reason, key });
  }
  async invalidateScope(
    scope: string,
    reason?: CacheDenialReason,
    key?: string,
  ): Promise<boolean> {
    if (scope === this.scope) {
      if (reason)
        this.emit({
          kind: reason === "revision-changed" ? "revision-changed" : "denied",
          scope,
          reason,
          key,
        });
      if (key) {
        this.flights.get(key)?.controller.abort();
        this.flights.delete(key);
      } else this.cancel();
    }
    this.emit({ kind: "invalidate", scope, reason, key });
    const previous = this.clearing.get(scope);
    const recoveringFailedClear = this.blocked.has(scope) && !previous;
    this.blocked.add(scope);
    const operation = (async () => {
      const previousSucceeded = await previous;
      try {
        await this.operation(() =>
          this.storage.invalidate(
            scope,
            recoveringFailedClear || (previous && !previousSucceeded)
              ? undefined
              : key,
            reason,
          ),
        );
        return true;
      } catch {
        return false;
      }
    })();
    this.clearing.set(scope, operation);
    const succeeded = await operation;
    if (this.clearing.get(scope) === operation) {
      this.clearing.delete(scope);
      if (succeeded) this.blocked.delete(scope);
    }
    return succeeded;
  }
  read(
    resource: MediaResource,
    options: {
      signal?: AbortSignal;
      force?: boolean;
      onCached?: (result: MediaReadResult) => void;
    } = {},
  ): Promise<MediaReadResult> {
    if (!this.scope || options.signal?.aborted)
      return Promise.reject(new CacheReadError("obsolete"));
    if (!isMediaKey(resource.key))
      return Promise.reject(new CacheReadError("invalid-response"));
    let flight = this.flights.get(resource.key);
    if (!flight || flight.controller.signal.aborted) {
      if (this.flights.size >= 64)
        return Promise.reject(new CacheReadError("unavailable"));
      flight = {
        controller: new AbortController(),
        consumers: 0,
        held: new Set(),
        listeners: new Set(),
        promise: undefined as unknown as Promise<HeldResult>,
        force: options.force ?? false,
      };
      const owner = flight;
      const scope = this.scope;
      const epoch = this.epoch;
      owner.promise = Promise.resolve()
        .then(() => this.run(resource, scope, epoch, owner))
        .finally(() => {
          if (this.flights.get(resource.key) === owner)
            this.flights.delete(resource.key);
        });
      this.flights.set(resource.key, owner);
    } else if (options.force) flight.force = true;
    const owner = flight;
    return new Promise((resolve, reject) => {
      owner.consumers++;
      let settled = false;
      const cleanup = () => {
        settled = true;
        owner.listeners.delete(onCached);
        options.signal?.removeEventListener("abort", abort);
        owner.controller.signal.removeEventListener("abort", abort);
        if (--owner.consumers === 0) {
          owner.controller.abort();
          for (const held of owner.held) held.release();
          owner.held.clear();
        }
      };
      const abort = () => {
        if (!settled) {
          cleanup();
          reject(owner.failure ?? new CacheReadError("obsolete"));
        }
      };
      const onCached = (result: HeldResult) => {
        if (settled || !options.onCached) return;
        const value = deliver(result);
        try {
          options.onCached(value);
        } catch {
          value.file?.release();
        }
      };
      owner.listeners.add(onCached);
      options.signal?.addEventListener("abort", abort, { once: true });
      owner.controller.signal.addEventListener("abort", abort, { once: true });
      if (owner.cached) onCached(owner.cached);
      owner.promise.then(
        (value) => {
          if (!settled) {
            const result = deliver(value);
            cleanup();
            resolve(result);
          }
        },
        (error: unknown) => {
          if (!settled) {
            cleanup();
            reject(error);
          }
        },
      );
    });
  }

  private async run(
    resource: MediaResource,
    scope: string,
    epoch: number,
    flight: Flight,
  ): Promise<HeldResult> {
    const check = () => {
      if (
        this.scope !== scope ||
        epoch !== this.epoch ||
        flight.controller.signal.aborted
      )
        throw new CacheReadError("obsolete");
    };
    const hold = (file: MediaFile | null) => {
      if (!file) return null;
      try {
        check();
      } catch (error) {
        file.release();
        throw error;
      }
      const held = holdFile(file);
      flight.held.add(held);
      return held;
    };
    let invalidation = this.clearing.get(scope);
    let clearWaitExpired = false;
    if (invalidation) {
      // Different image keys can append a clear without cancelling this flight.
      // Drain the current tail, within one budget, before deciding disk eligibility.
      let timer!: ReturnType<typeof setTimeout>;
      let interrupt!: () => void;
      const interrupted = new Promise<void>((resolve) => {
        interrupt = resolve;
        timer = setTimeout(() => {
          clearWaitExpired = true;
          resolve();
        }, CACHE_STORAGE_DEADLINE_MS);
        flight.controller.signal.addEventListener("abort", interrupt, {
          once: true,
        });
        if (flight.controller.signal.aborted) resolve();
      });
      try {
        while (invalidation && !clearWaitExpired) {
          await Promise.race([invalidation, interrupted]);
          check();
          invalidation = this.clearing.get(scope);
        }
      } finally {
        clearTimeout(timer);
        flight.controller.signal.removeEventListener("abort", interrupt);
      }
    }
    check();
    let generation: number | undefined;
    let entry: MediaEntry | null = null;
    let cached: HeldResult | undefined;
    const readStorage = () =>
      this.operation(
        () => this.storage.read(scope, resource.key, this.now()),
        (snapshot) => snapshot.file?.release(),
      );
    if (!clearWaitExpired && !this.blocked.has(scope)) {
      try {
        // A late timed-out read may allocate a Blob URL; release it if nobody can
        // observe it. Timing out does not cancel an uninterruptible native driver.
        const snapshot = await readStorage();
        generation = snapshot.generation;
        entry = snapshot.entry;
        const file = hold(snapshot.file);
        if (
          entry &&
          file &&
          this.now() - entry.validatedAt < this.limits.displayMs
        )
          cached = {
            file,
            updatedAt: entry.validatedAt,
            source: "disk",
            refreshFailed: false,
          };
      } catch (error) {
        if (error instanceof CacheReadError) throw error;
      }
    }
    check();
    if (cached) {
      flight.cached = cached;
      for (const listener of flight.listeners) listener(cached);
      check();
      if (!flight.force && this.now() - cached.updatedAt < this.limits.freshMs)
        return cached;
    }
    let response: ConditionalImage;
    try {
      const release = await this.acquire(flight.controller.signal);
      try {
        check();
        response = await runWithRequestDeadline(
          (signal) =>
            resource.fetch({
              signal,
              validators: {
                ...(entry?.etag ? { etag: entry.etag } : {}),
                ...(entry?.lastModified
                  ? { lastModified: entry.lastModified }
                  : {}),
              },
            }),
          15_000,
          flight.controller.signal,
        );
        check();
        if (response.status === "not-modified" && !entry) {
          response = await runWithRequestDeadline(
            (signal) =>
              resource.fetch({
                signal,
                validators: {},
              }),
            15_000,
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
      if (failure.code === "revision-changed") {
        flight.failure = failure;
        void this.invalidateScope(scope, "revision-changed", resource.key);
        throw failure;
      }
      if (["unauthorized", "forbidden", "not-found"].includes(failure.code)) {
        flight.failure = failure;
        // Fail closed. Denial is emitted before cancellation so UI blocks an
        // automatic retry loop and removes already published image leases.
        void this.invalidateScope(
          scope,
          failure.code as CacheDenialReason,
          failure.code === "unauthorized" ? undefined : resource.key,
        );
        throw failure;
      }
      if (
        failure.code === "unavailable" &&
        cached &&
        this.now() - cached.updatedAt < this.limits.displayMs
      )
        return { ...cached, refreshFailed: true };
      throw failure;
    }
    const publish = async (
      response: ConditionalImage,
      canRetry = true,
    ): Promise<HeldResult> => {
      if (!response.cacheable) {
        this.blocked.add(scope);
        try {
          await this.operation(() =>
            this.storage.invalidate(scope, resource.key),
          );
          this.blocked.delete(scope);
        } catch {
          /* Do not restore an older persisted entity after no-store. */
        }
        check();
        return {
          file: null,
          updatedAt: this.now(),
          source: "network",
          refreshFailed: false,
        };
      }
      const now = this.now();
      if (generation !== undefined && !this.blocked.has(scope)) {
        try {
          const metadata = {
            scope,
            key: resource.key,
            mime: response.status === "modified" ? response.mime : entry!.mime,
            bytes:
              response.status === "modified"
                ? response.bytes.byteLength
                : entry!.bytes,
            validatedAt: now,
            accessedAt: now,
            retainUntil: now + this.limits.retainMs,
            ...(response.status === "not-modified"
              ? { etag: entry!.etag, lastModified: entry!.lastModified }
              : {}),
            ...(response.etag ? { etag: response.etag } : {}),
            ...(response.lastModified
              ? { lastModified: response.lastModified }
              : {}),
          };
          const committed = response.cacheable
            ? await this.operation(() =>
                response.status === "modified"
                  ? this.storage.commit(
                      metadata,
                      response.bytes,
                      generation!,
                      now,
                    )
                  : this.storage.revalidate(
                      { ...metadata, fileId: entry!.fileId },
                      generation!,
                      now,
                    ),
              )
            : "rejected";
          check();
          if (committed === "obsolete") throw new CacheReadError("obsolete");
          if (committed === "stored") {
            const read = await readStorage();
            const file = hold(read.file);
            if (file)
              return {
                file,
                updatedAt: now,
                source:
                  response.status === "modified" ? "network" : "validated",
                refreshFailed: false,
              };
          }
          // The OS may reclaim a file between the initial local read and 304.
          // Re-fetch the entity once instead of treating that 304 as an image.
          if (response.status === "not-modified" && canRetry) {
            const release = await this.acquire(flight.controller.signal);
            let replacement: ConditionalImage;
            try {
              replacement = await runWithRequestDeadline(
                (signal) => resource.fetch({ signal, validators: {} }),
                15_000,
                flight.controller.signal,
              );
              check();
              if (replacement.status === "not-modified")
                throw new CacheReadError("invalid-response");
            } catch (error) {
              check();
              const failure =
                error instanceof CacheReadError
                  ? error
                  : new CacheReadError("unavailable");
              if (failure.code === "revision-changed") {
                flight.failure = failure;
                void this.invalidateScope(
                  scope,
                  "revision-changed",
                  resource.key,
                );
                throw failure;
              }
              if (
                ["unauthorized", "forbidden", "not-found"].includes(
                  failure.code,
                )
              ) {
                flight.failure = failure;
                void this.invalidateScope(
                  scope,
                  failure.code as CacheDenialReason,
                  failure.code === "unauthorized" ? undefined : resource.key,
                );
              }
              throw failure;
            } finally {
              release();
            }
            return publish(replacement, false);
          }
        } catch (error) {
          if (error instanceof CacheReadError) throw error;
          this.blocked.add(scope);
        }
      }
      check();
      // Persistence/quota failure never turns a valid image response into a product
      // error. The view uses its live remote source if no local URI can be published.
      return {
        file: null,
        updatedAt: now,
        source: "network",
        refreshFailed: false,
      };
    };
    return publish(response);
  }
  private async acquire(signal: AbortSignal): Promise<() => void> {
    while (this.active >= this.limits.maxRequests)
      await new Promise<void>((resolve, reject) => {
        const done = () => {
          this.waiters.delete(done);
          signal.removeEventListener("abort", abort);
          resolve();
        };
        const abort = () => {
          this.waiters.delete(done);
          reject(new CacheReadError("obsolete"));
        };
        this.waiters.add(done);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      });
    if (signal.aborted) throw new CacheReadError("obsolete");
    this.active++;
    return () => {
      this.active--;
      this.waiters.values().next().value?.();
    };
  }
  private cancel() {
    this.epoch++;
    for (const flight of this.flights.values()) flight.controller.abort();
    this.flights.clear();
  }
  private emit(event: MediaCacheChange) {
    for (const listener of this.changes)
      try {
        listener(event);
      } catch {
        /* Other consumers still receive revocation. */
      }
  }
}
