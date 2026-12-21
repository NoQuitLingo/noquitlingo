import { CacheReadError } from "../errors";
import { hasRevisionRetention } from "../localRetention";
import { INITIAL_CACHE_ADMISSION } from "../admission";
import { runWithRequestDeadline } from "@lumoralingo/api";
import {
  CACHE_STORAGE_DEADLINE_MS,
  CacheStorageNotStartedError,
  createStorageDeadline,
} from "../storageDeadline";
import type { CacheDenialReason, CacheValidators } from "../types";
import type { ConditionalImage } from "./conditionalImage";
import {
  COVER_DELIVERY_MAX_BYTES,
  createImageReadSession,
  type ImageReadSession,
} from "./coverDelivery";
import {
  MEDIA_CACHE_LIMITS,
  type CachedImageMime,
  type MediaEntry,
  type MediaFile,
  type MediaStorage,
  type MediaWriteStatus,
  type MediaCacheLimits,
} from "./types";
import { isMediaKey } from "./validation";
import { WarmMediaLeases } from "./warmMediaLeases";

export interface MediaResource {
  key: string;
  fetch(context: {
    signal: AbortSignal;
    validators: CacheValidators;
    /** Forward unchanged to fetchConditionalImage, including 304 repair calls. */
    imageSession?: ImageReadSession;
  }): Promise<ConditionalImage>;
  /** Optional bounded, memory-only display of validated bytes. Never persists
   * or caches the source; the last consumer owns release through its file lease. */
  createTransientFile?(
    bytes: Uint8Array,
    mime: CachedImageMime,
  ): MediaFile | null;
}
export interface MediaReadResult {
  file: MediaFile | null;
  /** View-owned response bytes, ineligible for detached/warm/native caching. */
  transient?: true;
  updatedAt: number;
  source: "disk" | "network" | "validated";
  refreshFailed: boolean;
}
export interface MediaCacheChange {
  kind:
    | "scope"
    | "invalidate"
    | "denied"
    | "revision-changed"
    | "delivery-terminal";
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
  cacheOnly: boolean;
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
const cachedFlightKey = (key: string) => `cached:${key}`;
const deliver = (value: HeldResult): MediaReadResult => ({
  ...value,
  file: value.file?.lease() ?? null,
});

/** Scoped raster read coordinator. No audio/document downloads, business writes,
 * signed URLs, or UI state live here. Platforms own only index/files and transport. */
export class MediaReadCache {
  readonly warm: WarmMediaLeases;
  private admission = INITIAL_CACHE_ADMISSION;
  private get scope() {
    return this.admission.scope;
  }
  private epoch = 0;
  private flights = new Map<string, Flight>();
  private changes = new Set<(event: MediaCacheChange) => void>();
  private clearing = new Map<string, Promise<boolean>>();
  // A clear owns its temporary block; null means an independent failed/uncertain
  // operation. A successful key clear must not release another operation's block.
  private blocked = new Map<string, Promise<boolean> | null>();
  private operation = createStorageDeadline();
  private active = 0;
  private waiters = new Set<() => void>();
  private unsubscribe: (() => void) | undefined;

  constructor(
    private storage: MediaStorage,
    private now: () => number = Date.now,
    readonly limits: MediaCacheLimits = MEDIA_CACHE_LIMITS,
  ) {
    this.warm = new WarmMediaLeases(limits.displayMs, now);
    this.unsubscribe = storage.subscribe?.((change) =>
      this.acceptInvalidation(change.scope, change.reason, change.key),
    );
  }
  getScope() {
    return this.scope;
  }
  getAdmission() {
    return this.admission;
  }
  setScope(scope: string | null) {
    if (scope === this.scope) return;
    this.cancel();
    this.admission = { scope, epoch: this.admission.epoch + 1 };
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
      if (key) this.cancelKey(key, reason);
      else this.cancel();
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
      if (key) this.cancelKey(key, reason);
      else this.cancel();
    }
    this.emit({ kind: "invalidate", scope, reason, key });
    return this.clearStorage(scope, reason, key);
  }
  private cancelKey(
    key: string,
    reason?: CacheDenialReason | "delivery-terminal",
  ) {
    for (const flightKey of [key, cachedFlightKey(key)]) {
      const flight = this.flights.get(flightKey);
      if (flight && reason) flight.failure = new CacheReadError(reason);
      flight?.controller.abort();
      this.flights.delete(flightKey);
    }
  }
  private async clearStorage(
    scope: string,
    reason?: CacheDenialReason,
    key?: string,
  ): Promise<boolean> {
    const previous = this.clearing.get(scope);
    const recoveringFailedClear =
      this.blocked.has(scope) && this.blocked.get(scope) !== previous;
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
    this.blocked.set(scope, operation);
    const succeeded = await operation;
    if (this.clearing.get(scope) === operation) {
      this.clearing.delete(scope);
      if (this.blocked.get(scope) === operation) {
        if (succeeded) this.blocked.delete(scope);
        else this.blocked.set(scope, null);
      }
    }
    return succeeded;
  }
  /** A caller timeout is not a failed native commit. Keep this operation's
   * actual completion and every overlapping block; never clear healthy files
   * or release another failed/uncertain writer merely because this one settled. */
  private settleUncertainWrite(scope: string, completion: Promise<unknown>) {
    const previous = this.blocked.has(scope) ? this.blocked.get(scope) : true;
    const settled = Promise.all([
      previous,
      completion.then(
        () => true,
        () => false,
      ),
    ]).then(
      ([previousSucceeded, writeSucceeded]) =>
        previousSucceeded === true && writeSucceeded,
    );
    this.blocked.set(scope, settled);
    void settled.then((succeeded) => {
      if (this.blocked.get(scope) !== settled) return;
      if (succeeded) this.blocked.delete(scope);
      else this.blocked.set(scope, null);
    });
  }
  private async afterClearing<T>(
    scope: string,
    signal: AbortSignal,
    check: () => void,
    admit: (cleared: boolean) => T | Promise<T>,
    waitForWrites = false,
  ): Promise<T> {
    // Disk-only restoration can briefly wait for known native completion.
    // Ordinary reads must still reach live transport if a write is hung.
    const pending = () =>
      this.clearing.get(scope) ??
      (waitForWrites ? this.blocked.get(scope) : undefined);
    let invalidation = pending();
    if (!invalidation) return admit(true);
    let expired = false;
    let timer!: ReturnType<typeof setTimeout>;
    let interrupt!: () => void;
    const interrupted = new Promise<void>((resolve) => {
      interrupt = resolve;
      timer = setTimeout(() => {
        expired = true;
        resolve();
      }, CACHE_STORAGE_DEADLINE_MS);
      signal.addEventListener("abort", interrupt, { once: true });
      if (signal.aborted) resolve();
    });
    try {
      // Different keys can append a clear without cancelling this flight.
      // Drain the latest tail within one budget, including before a commit.
      while (invalidation && !expired) {
        await Promise.race([invalidation, interrupted]);
        check();
        invalidation = pending();
      }
      // Admit synchronously after checking the tail: yielding back to a caller
      // here would let a new no-store clear turn healthy storage into a skip.
      return admit(!expired);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", interrupt);
    }
  }
  read(
    resource: MediaResource,
    options: {
      signal?: AbortSignal;
      force?: boolean;
      /** Restore admitted local bytes only; never fetch, even on miss or expiry. */
      cacheOnly?: boolean;
      onCached?: (result: MediaReadResult) => void;
    } = {},
  ): Promise<MediaReadResult> {
    if (!this.scope || options.signal?.aborted)
      return Promise.reject(new CacheReadError("obsolete"));
    if (!isMediaKey(resource.key))
      return Promise.reject(new CacheReadError("invalid-response"));
    const cacheOnly = options.cacheOnly ?? false;
    const flightKey = cacheOnly ? cachedFlightKey(resource.key) : resource.key;
    let flight = this.flights.get(flightKey);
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
        cacheOnly,
      };
      const owner = flight;
      const scope = this.scope;
      const epoch = this.epoch;
      owner.promise = Promise.resolve()
        .then(() => this.run(resource, scope, epoch, owner))
        .finally(() => {
          if (this.flights.get(flightKey) === owner)
            this.flights.delete(flightKey);
        });
      this.flights.set(flightKey, owner);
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
    check();
    const imageSession = createImageReadSession();
    const failureFor = (error: unknown) => {
      const failure =
        error instanceof CacheReadError
          ? error
          : new CacheReadError("unavailable");
      if (
        imageSession.managed &&
        (!(error instanceof CacheReadError) ||
          ![
            "obsolete",
            "unavailable",
            "unauthorized",
            "forbidden",
            "not-found",
            "revision-changed",
          ].includes(failure.code))
      )
        return new CacheReadError("delivery-terminal");
      return failure;
    };
    const withdraw = (failure: CacheReadError) => {
      if (failure.code === "delivery-terminal") {
        flight.failure = failure;
        this.emit({ kind: "delivery-terminal", scope, key: resource.key });
        this.cancelKey(resource.key, "delivery-terminal");
        this.emit({ kind: "invalidate", scope, key: resource.key });
        void this.clearStorage(scope, undefined, resource.key);
      } else if (
        ["unauthorized", "forbidden", "not-found", "revision-changed"].includes(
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
    };
    const fetchImage = (validators: CacheValidators) =>
      runWithRequestDeadline(
        async (signal) => {
          const release = await this.acquire(signal);
          try {
            check();
            // Preserve the generic adapter's deadline even when it ignores
            // abort. Managed transport separately owns its actual completion.
            return await runWithRequestDeadline(
              (fetchSignal) =>
                resource.fetch({
                  signal: fetchSignal,
                  validators,
                  imageSession,
                }),
              imageSession.remainingMs(),
              signal,
            );
          } finally {
            if (imageSession.managed) await imageSession.drain();
            release();
          }
        },
        imageSession.remainingMs(),
        flight.controller.signal,
      );
    let generation: number | undefined;
    let entry: MediaEntry | null = null;
    let cached: HeldResult | undefined;
    const readStorage = () =>
      this.operation(
        () => {
          check();
          return this.storage.read(
            scope,
            resource.key,
            this.now(),
            flight.controller.signal,
          );
        },
        (snapshot) => snapshot.file?.release(),
        flight.controller.signal,
      );
    try {
      // A late timed-out read may allocate a Blob URL; release it if nobody can
      // observe it. Timing out does not cancel an uninterruptible native driver.
      const snapshot = await this.afterClearing(
        scope,
        flight.controller.signal,
        check,
        (cleared) =>
          cleared && !this.blocked.has(scope) ? readStorage() : null,
        flight.cacheOnly,
      );
      if (snapshot) {
        generation = snapshot.generation;
        entry = snapshot.entry;
        const file = hold(snapshot.file);
        if (
          entry &&
          file &&
          (hasRevisionRetention(entry) ||
            this.now() - entry.validatedAt < this.limits.displayMs)
        )
          cached = {
            file,
            updatedAt: entry.validatedAt,
            source: "disk",
            refreshFailed: false,
          };
      }
    } catch (error) {
      if (error instanceof CacheReadError) throw error;
    }
    check();
    if (cached) {
      flight.cached = cached;
      for (const listener of flight.listeners) listener(cached);
      check();
      if (
        flight.cacheOnly ||
        (!flight.force && this.now() - cached.updatedAt < this.limits.freshMs)
      )
        return cached;
    }
    if (flight.cacheOnly)
      return {
        file: null,
        updatedAt: 0,
        source: "disk",
        refreshFailed: false,
      };
    let response: ConditionalImage;
    try {
      response = await fetchImage({
        ...(entry?.retention ? { retention: entry.retention } : {}),
        ...(entry?.etag ? { etag: entry.etag } : {}),
        ...(entry?.lastModified ? { lastModified: entry.lastModified } : {}),
      });
      check();
      if (
        response.status === "not-modified" &&
        (!entry ||
          (imageSession.managed &&
            (entry.mime !== "image/webp" ||
              entry.bytes > COVER_DELIVERY_MAX_BYTES ||
              (response.etag && response.etag !== entry.etag))))
      ) {
        response = await fetchImage({});
        check();
        if (response.status === "not-modified")
          throw new CacheReadError("invalid-response");
      }
    } catch (error) {
      check();
      const failure = failureFor(error);
      // Publish terminal withdrawal before cancellation; never label transport
      // integrity/configuration failure as account denial or revision change.
      withdraw(failure);
      if (
        failure.code === "unavailable" &&
        cached &&
        (hasRevisionRetention(entry) ||
          this.now() - cached.updatedAt < this.limits.displayMs)
      )
        return { ...cached, refreshFailed: true };
      throw failure;
    }
    const transientResponse = (response: ConditionalImage): HeldResult => {
      check();
      let file: MediaFile | null = null;
      if (response.status === "modified" && resource.createTransientFile) {
        try {
          file = resource.createTransientFile(response.bytes, response.mime);
        } catch {
          // A failed/budget-exhausted display adapter keeps the live fallback.
        }
      }
      const held = hold(file);
      check();
      if (!held && imageSession.managed)
        throw new CacheReadError("delivery-terminal");
      return {
        file: held,
        ...(held ? { transient: true } : {}),
        updatedAt: this.now(),
        source: "network",
        refreshFailed: false,
      };
    };
    const publish = async (
      response: ConditionalImage,
      canRetry = true,
    ): Promise<HeldResult> => {
      if (!response.cacheable) {
        let validatedFile: ReturnType<typeof holdFile> | null = null;
        if (imageSession.managed && response.status === "not-modified") {
          // Reconfirm local bytes before destroying the reusable entry. A
          // no-store 304 validates a view lease, never a new durable/warm entry.
          try {
            if (
              !imageSession.resolved ||
              (response.etag && response.etag === entry?.etag)
            )
              validatedFile = hold((await readStorage()).file);
          } catch (error) {
            if (error instanceof CacheReadError) throw error;
          }
          check();
          if (!validatedFile) {
            if (!canRetry) throw new CacheReadError("delivery-terminal");
            const replacement = await fetchImage({});
            check();
            if (replacement.status === "not-modified")
              throw new CacheReadError("delivery-terminal");
            return publish(replacement, false);
          }
        }
        // Withdraw the old entity through the shared clear owner without
        // cancelling this valid no-store response or refreshing it in a loop.
        this.warm.clear(resource.key);
        void this.clearStorage(scope, undefined, resource.key);
        await this.afterClearing(
          scope,
          flight.controller.signal,
          check,
          () => undefined,
        );
        check();
        if (validatedFile)
          return {
            file: validatedFile,
            transient: true,
            updatedAt: this.now(),
            source: "validated",
            refreshFailed: false,
          };
        return transientResponse(response);
      }
      check();
      const now = this.now();
      if (generation !== undefined) {
        let writeSettled = false;
        let writeCompletion: Promise<unknown> | undefined;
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
            // The explicit revision policy owns lifetime. This legacy deadline
            // remains a finite timestamp only for temporary rows.
            retainUntil: response.retention ? now : now + this.limits.retainMs,
            ...(response.retention ? { retention: response.retention } : {}),
            ...(response.status === "not-modified"
              ? { etag: entry!.etag, lastModified: entry!.lastModified }
              : {}),
            ...(response.etag ? { etag: response.etag } : {}),
            ...(response.lastModified
              ? { lastModified: response.lastModified }
              : {}),
          };
          const committed = await this.afterClearing(
            scope,
            flight.controller.signal,
            check,
            (cleared) => {
              if (!cleared || this.blocked.has(scope)) return null;
              const operation = this.operation<MediaWriteStatus | MediaFile>(
                () => {
                  check();
                  if (response.status === "modified") {
                    const args = [
                      metadata,
                      response.bytes,
                      generation!,
                      now,
                    ] as const;
                    return (
                      this.storage.commitAndOpen?.(...args) ??
                      this.storage.commit(...args)
                    );
                  }
                  return this.storage.revalidate(
                    { ...metadata, fileId: entry!.fileId },
                    generation!,
                    now,
                  );
                },
                (result) => {
                  if (typeof result !== "string") result.release();
                },
                flight.controller.signal,
              );
              writeCompletion = operation.completion;
              return operation;
            },
          );
          writeSettled = true;
          // hold() checks current admission and releases an obsolete handoff.
          if (committed && typeof committed !== "string")
            return {
              file: hold(committed),
              updatedAt: now,
              source: "network",
              refreshFailed: false,
            };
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
          if (
            committed !== null &&
            response.status === "not-modified" &&
            canRetry
          ) {
            let replacement: ConditionalImage;
            try {
              replacement = await fetchImage({});
              check();
              if (replacement.status === "not-modified")
                throw new CacheReadError("invalid-response");
            } catch (error) {
              check();
              throw failureFor(error);
            }
            return publish(replacement, false);
          }
        } catch (error) {
          if (error instanceof CacheReadError) throw error;
          // Queue refusal cannot produce a late write; a failed follow-up read
          // cannot make an already-settled commit's outcome unknown either.
          if (
            !writeSettled &&
            !(error instanceof CacheStorageNotStartedError)
          ) {
            if (writeCompletion)
              this.settleUncertainWrite(scope, writeCompletion);
            else this.blocked.set(scope, null);
          }
        }
      }
      check();
      // Reuse validated bytes when persistence/quota fails rather than downloading
      // them again. Platforms without a transient adapter retain the live fallback.
      return transientResponse(response);
    };
    try {
      return await publish(response);
    } catch (error) {
      check();
      const failure = failureFor(error);
      withdraw(failure);
      throw failure;
    }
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
    if (event.kind === "scope") this.warm.clear();
    else if (event.scope === this.scope) this.warm.clear(event.key);
    for (const listener of this.changes)
      try {
        listener(event);
      } catch {
        /* Other consumers still receive revocation. */
      }
  }
}
