import {
  PostHogCoreStateless,
  PostHogPersistedProperty,
  type PostHogEventProperties,
  type PostHogFetchOptions,
  type PostHogFetchResponse,
  type PostHogQueueItem,
} from "@posthog/core";
import {
  ANALYTICS_DEFINITION_VERSION,
  ANALYTICS_LIMITS,
  analyticsQueueKey,
  isPseudonym,
  isRandomId,
  isRecord,
  normalizeDestination,
  validMetadata,
  validMilestone,
  type AnalyticsDestination,
  type AnalyticsMetadata,
  type AnalyticsMilestone,
  type AnalyticsStorage,
} from "./contracts";
import { purgeOwnedAnalyticsQueue } from "./queueStorage";

export interface AnalyticsAdapterOptions {
  destination: AnalyticsDestination;
  metadata: AnalyticsMetadata;
  distinctId: string;
  scope: string;
  grantId: string;
  grantedAt: number;
  storage: AnalyticsStorage;
  /** Rechecked at collection, queue access and immediately before EVERY request/retry. */
  allowed(): boolean;
  now?: () => number;
  transport?: typeof fetch;
}

export interface AnalyticsAdapter {
  capture(milestone: AnalyticsMilestone): boolean;
  flush(): Promise<void>;
  /** Close first, abort pending sends and delete only this optional queue. Never flush. */
  discard(): boolean;
  status(): { active: boolean; dropped: number; transportFailures: number };
}

const SDK_VERSION = "1.64.0";
const LIBRARY = "lumoralingo-posthog-core";
const queueKey = analyticsQueueKey;
const eventUuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const emptyResponse = (status = 204): PostHogFetchResponse => ({
  status,
  text: async () => "",
  json: async () => ({}),
});

/**
 * Private subclass of the SDK's exported extension boundary, not the stateful
 * browser/native SDK. No automatic flags, identity, sessions, replay or logs.
 * App owns only authorization, allowlisting, persistence and fetch cancellation;
 * the pinned SDK owns UUIDs, envelopes, batching, deadlines and bounded retries.
 */
class ScopedPostHog extends PostHogCoreStateless {
  private closed = false;
  private purged = true;
  private dropped = 0;
  private transportFailures = 0;
  private readonly requests = new Set<AbortController>();
  private readonly clock: () => number;

  constructor(private readonly config: AnalyticsAdapterOptions) {
    super(config.destination.token, {
      host: config.destination.host,
      flushAt: ANALYTICS_LIMITS.batch,
      maxBatchSize: ANALYTICS_LIMITS.batch,
      maxQueueSize: ANALYTICS_LIMITS.events + 1,
      flushInterval: ANALYTICS_LIMITS.flushMs,
      fetchRetryCount: 2,
      fetchRetryDelay: 3_000,
      requestTimeout: ANALYTICS_LIMITS.requestMs,
      disableCompression: true,
      disableGeoip: true,
      preloadFeatureFlags: false,
      disableRemoteFeatureFlags: true,
      disableSurveys: true,
    });
    this.clock = config.now ?? Date.now;
  }

  getLibraryId() {
    return LIBRARY;
  }
  getLibraryVersion() {
    return SDK_VERSION;
  }
  getCustomUserAgent() {
    return undefined;
  }

  active(): boolean {
    if (this.closed) return false;
    try {
      if (this.config.allowed()) return true;
    } catch {
      /* Unreadable authorization is OFF. */
    }
    this.discard();
    return false;
  }

  status() {
    return {
      active: this.active(),
      dropped: this.dropped,
      transportFailures: this.transportFailures,
    };
  }

  capture(milestone: AnalyticsMilestone): boolean {
    if (!this.active() || !validMilestone(milestone)) return false;
    this.captureStateless(
      this.config.distinctId,
      milestone.event,
      {
        feature: milestone.feature,
        visit_id: milestone.visitId,
        attempt_id: milestone.attemptId,
        ...this.config.metadata,
        definition_version: ANALYTICS_DEFINITION_VERSION,
      },
      { timestamp: new Date(this.clock()) },
    );
    return this.active();
  }

  discard(): boolean {
    if (this.closed) return this.purged;
    this.closed = true;
    this.disabled = true;
    clearTimeout(this._flushTimer);
    this._flushTimer = undefined;
    for (const controller of this.requests) controller.abort();
    this.purged = purgeOwnedAnalyticsQueue(
      this.config.storage,
      this.config.scope,
      this.config.grantId,
    );
    if (!this.purged) this.dropped++;
    return this.purged;
  }

  private sanitizeMessage(value: unknown): PostHogEventProperties | null {
    if (!isRecord(value) || !isRecord(value.properties)) return null;
    const p = value.properties;
    const timestamp =
      value.timestamp instanceof Date
        ? value.timestamp.getTime()
        : typeof value.timestamp === "string"
          ? Date.parse(value.timestamp)
          : NaN;
    const now = this.clock();
    if (
      value.distinct_id !== this.config.distinctId ||
      typeof value.uuid !== "string" ||
      !eventUuid.test(value.uuid) ||
      !Number.isFinite(timestamp) ||
      timestamp < this.config.grantedAt ||
      timestamp > now ||
      now - timestamp > ANALYTICS_LIMITS.maxAgeMs ||
      p.definition_version !== ANALYTICS_DEFINITION_VERSION ||
      !validMetadata(p) ||
      !validMilestone({
        event: value.event,
        feature: p.feature,
        visitId: p.visit_id,
        attemptId: p.attempt_id,
      })
    )
      return null;
    // Rebuild the WHOLE SDK message, never spread untrusted/restored properties.
    return {
      distinct_id: this.config.distinctId,
      event: value.event as string,
      timestamp: new Date(timestamp).toISOString(),
      uuid: value.uuid,
      properties: {
        feature: p.feature as string,
        visit_id: p.visit_id as string,
        attempt_id: p.attempt_id as string,
        platform: p.platform as string,
        environment: p.environment as string,
        release: p.release as string,
        definition_version: ANALYTICS_DEFINITION_VERSION,
        $geoip_disable: true,
        $process_person_profile: false,
        $lib: LIBRARY,
        $lib_version: SDK_VERSION,
      },
    };
  }

  protected processBeforeEnqueue(message: PostHogEventProperties) {
    return this.active() ? this.sanitizeMessage(message) : null;
  }

  private boundedQueue(value: unknown): PostHogQueueItem[] {
    if (!Array.isArray(value)) return [];
    const queue: PostHogQueueItem[] = [];
    // Bound work before walking a possibly corrupt restored queue.
    for (const item of value.slice(-ANALYTICS_LIMITS.events)) {
      const message = isRecord(item)
        ? this.sanitizeMessage(item.message)
        : null;
      if (message) queue.push({ message });
    }
    // All admitted strings are ASCII, so length equals UTF-8 wire/storage bytes.
    while (
      queue.length &&
      JSON.stringify(queue).length > ANALYTICS_LIMITS.bytes - 512
    )
      queue.shift();
    this.dropped += value.length - queue.length;
    return queue;
  }

  private persist(queue: PostHogQueueItem[]): void {
    if (!this.active()) return;
    try {
      this.config.storage.setItem(
        queueKey(this.config.scope),
        JSON.stringify({
          version: 1,
          scope: this.config.scope,
          grant: this.config.grantId,
          queue,
        }),
      );
    } catch {
      this.dropped += queue.length;
      this.discard();
    }
  }

  getPersistedProperty<T>(key: PostHogPersistedProperty): T | undefined {
    if (key !== PostHogPersistedProperty.Queue || !this.active())
      return undefined;
    try {
      const raw = this.config.storage.getItem(queueKey(this.config.scope));
      if (!raw) return [] as T;
      if (raw.length > ANALYTICS_LIMITS.bytes)
        throw new Error("invalid optional queue");
      const parsed: unknown = JSON.parse(raw);
      if (
        !isRecord(parsed) ||
        parsed.version !== 1 ||
        parsed.scope !== this.config.scope ||
        parsed.grant !== this.config.grantId ||
        !Array.isArray(parsed.queue)
      ) {
        throw new Error("invalid optional queue");
      }
      const queue = this.boundedQueue(parsed.queue);
      if (JSON.stringify(queue) !== JSON.stringify(parsed.queue))
        this.persist(queue);
      return (this.active() ? queue : []) as T;
    } catch {
      this.dropped++;
      this.discard();
      return undefined;
    }
  }

  setPersistedProperty<T>(
    key: PostHogPersistedProperty,
    value: T | null,
  ): void {
    if (key === PostHogPersistedProperty.Queue && this.active())
      this.persist(this.boundedQueue(value));
  }

  async fetch(
    url: string,
    options: PostHogFetchOptions,
  ): Promise<PostHogFetchResponse> {
    if (!this.active()) return emptyResponse();
    // This adapter has exactly one external channel. No redirects, flags, config,
    // cookies, referrer, custom headers, unload beacons or automatic retry relay.
    if (
      url !== `${this.host}/batch/` ||
      options.method !== "POST" ||
      typeof options.body !== "string" ||
      options.body.length > ANALYTICS_LIMITS.bytes
    ) {
      this.dropped++;
      return emptyResponse(400);
    }
    // SDK retries keep a serialized body. Revalidate it on EVERY attempt, not
    // only queue reads: a suspended app may resume after the age deadline.
    try {
      const wire: unknown = JSON.parse(options.body);
      if (
        !isRecord(wire) ||
        Object.keys(wire).sort().join() !== "api_key,batch,sent_at" ||
        wire.api_key !== this.projectToken ||
        typeof wire.sent_at !== "string" ||
        !Array.isArray(wire.batch) ||
        wire.batch.length < 1 ||
        wire.batch.length > ANALYTICS_LIMITS.batch
      ) {
        throw new Error("invalid optional envelope");
      }
      if (
        wire.batch.some((message) => {
          const sanitized = this.sanitizeMessage(message);
          return (
            !sanitized || JSON.stringify(message) !== JSON.stringify(sanitized)
          );
        })
      ) {
        this.dropped += wire.batch.length;
        return emptyResponse(400);
      }
    } catch {
      this.dropped++;
      return emptyResponse(400);
    }
    const controller = new AbortController();
    this.requests.add(controller);
    const abort = () => controller.abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    let onAbort: () => void = () => {};
    try {
      const cancelled = new Promise<PostHogFetchResponse>((resolve, reject) => {
        onAbort = () =>
          this.closed
            ? resolve(emptyResponse())
            : reject(new Error("optional transport cancelled"));
        controller.signal.addEventListener("abort", onAbort, { once: true });
      });
      if (!this.active()) return emptyResponse();
      if (controller.signal.aborted)
        throw new Error("optional transport cancelled");
      const transport = this.config.transport ?? globalThis.fetch;
      const request = transport(url, {
        method: "POST",
        body: options.body,
        headers: { "Content-Type": "application/json" },
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
        cache: "no-store",
        signal: controller.signal,
      }).then((response) => {
        // Never retain/read/log provider bodies, headers or reflected payloads.
        void response.body?.cancel().catch(() => {});
        if (response.status < 200 || response.status >= 300)
          this.transportFailures++;
        return emptyResponse(response.status);
      });
      return await Promise.race([request, cancelled]);
    } catch {
      if (this.closed) return emptyResponse();
      this.transportFailures++;
      throw new Error("optional analytics transport unavailable");
    } finally {
      options.signal?.removeEventListener("abort", abort);
      controller.signal.removeEventListener("abort", onAbort);
      this.requests.delete(controller);
    }
  }
}

/** Import this module lazily, only after durable consent in the admitted context. */
export function createPostHogAdapter(
  options: AnalyticsAdapterOptions,
): AnalyticsAdapter | null {
  const destination = normalizeDestination(options.destination);
  if (
    !destination ||
    !validMetadata(options.metadata) ||
    !isPseudonym(options.distinctId) ||
    !/^[0-9a-f]{64}$/.test(options.scope) ||
    !isRandomId(options.grantId) ||
    !Number.isFinite(options.grantedAt) ||
    options.grantedAt < 0
  )
    return null;
  try {
    if (!options.allowed()) return null;
  } catch {
    return null;
  }
  const client = new ScopedPostHog({
    ...options,
    destination,
    metadata: { ...options.metadata },
  });
  return {
    capture: (milestone) => client.capture(milestone),
    flush: async () => {
      try {
        if (client.active()) await client.flush();
      } catch {
        /* No recursive app logging. */
      }
    },
    discard: () => client.discard(),
    status: () => client.status(),
  };
}
