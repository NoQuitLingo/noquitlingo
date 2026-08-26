import { AppState } from "react-native";
import { analyticsApi } from "@lumoralingo/api";
import {
  sanitizeAnalyticsAttributes,
  sanitizeAnalyticsErrorCode,
} from "@lumoralingo/shared";
import {
  migrateLegacyStorageKey,
  resolveScopedPersistenceKey,
} from "../lib/persistenceScope";
import { mobileStorageAsync } from "../lib/mmkvStorage";

type AnalyticsSource = "web" | "mobile" | "desktop";

export interface AnalyticsTrackPayload {
  event_name: string;
  module: string;
  action: string;
  source?: AnalyticsSource;
  source_type?: string;
  source_id?: string;
  content_id?: string;
  session_id?: string;
  duration_ms?: number;
  position_seconds?: number;
  count?: number;
  success?: boolean;
  error_code?: string;
  event_version?: number;
  client_event_id?: string;
  dedupe_key?: string;
  attributes?: Record<string, unknown>;
  occurred_at?: string;
}

interface AnalyticsQueueEvent {
  event_name: string;
  module: string;
  action: string;
  source: AnalyticsSource;
  source_type?: string;
  source_id?: string;
  content_id?: string;
  session_id?: string;
  duration_ms?: number;
  position_seconds?: number;
  count?: number;
  success?: boolean;
  error_code?: string;
  event_version: number;
  client_event_id: string;
  dedupe_key: string;
  attributes: Record<string, unknown>;
  occurred_at: string;
}

export interface AnalyticsTrackerDebugFlushEntry {
  startedAt: string;
  finishedAt?: string;
  eventCount: number;
  success: boolean;
}

export interface AnalyticsTrackerDebugSnapshot {
  initialized: boolean;
  queueLength: number;
  isFlushing: boolean;
  recentEvents: AnalyticsQueueEvent[];
  flushHistory: AnalyticsTrackerDebugFlushEntry[];
}

const DEFAULT_FLUSH_MS = 5000;
const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_AUTH_FAILURE_BACKOFF_MS = 60000;
const MAX_DEBUG_EVENTS = 200;
const MAX_DEBUG_FLUSHES = 100;
const MAX_PERSISTED_QUEUE_EVENTS = 500;
const TRACKER_QUEUE_STORAGE_KEY = "mobile:analytics:queue:v1";

async function resolveTrackerQueueStorageKey() {
  const scopedKey = await resolveScopedPersistenceKey(
    "mobile:analytics:queue",
    "v1",
  );
  await migrateLegacyStorageKey(scopedKey, TRACKER_QUEUE_STORAGE_KEY);
  return scopedKey;
}

let debugSnapshot: AnalyticsTrackerDebugSnapshot = {
  initialized: false,
  queueLength: 0,
  isFlushing: false,
  recentEvents: [],
  flushHistory: [],
};

const debugListeners = new Set<() => void>();

const publishDebugSnapshot = (
  partial: Partial<AnalyticsTrackerDebugSnapshot>,
) => {
  debugSnapshot = {
    ...debugSnapshot,
    ...partial,
  };
  debugListeners.forEach((listener) => listener());
};

const pushRecentDebugEvent = (event: AnalyticsQueueEvent) => {
  publishDebugSnapshot({
    recentEvents: [event, ...debugSnapshot.recentEvents].slice(
      0,
      MAX_DEBUG_EVENTS,
    ),
  });
};

const pushFlushHistoryEntry = (entry: AnalyticsTrackerDebugFlushEntry) => {
  publishDebugSnapshot({
    flushHistory: [entry, ...debugSnapshot.flushHistory].slice(
      0,
      MAX_DEBUG_FLUSHES,
    ),
  });
};

const newEventId = (): string => {
  const cryptoRef = globalThis.crypto as
    | { randomUUID?: () => string }
    | undefined;
  if (cryptoRef?.randomUUID) {
    return cryptoRef.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

const parseStoredQueue = (raw: string | null): AnalyticsQueueEvent[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map<AnalyticsQueueEvent | null>((item) => {
        if (!item || typeof item !== "object") return null;
        const eventName = String((item as any).event_name || "").trim();
        const moduleName = String((item as any).module || "").trim();
        const action = String((item as any).action || "").trim();
        const sourceValue = String((item as any).source || "mobile");
        const source: AnalyticsSource =
          sourceValue === "web" || sourceValue === "desktop"
            ? sourceValue
            : "mobile";

        if (!eventName || !moduleName || !action) return null;

        const occurredAt = String((item as any).occurred_at || "").trim();
        const occurredAtIso =
          occurredAt && !Number.isNaN(Date.parse(occurredAt))
            ? occurredAt
            : new Date().toISOString();

        const clientEventId =
          String((item as any).client_event_id || "").trim() || newEventId();

        const attributes = sanitizeAnalyticsAttributes(
          (item as any).attributes &&
            typeof (item as any).attributes === "object"
            ? ((item as any).attributes as Record<string, unknown>)
            : {},
        );

        return {
          event_name: eventName,
          module: moduleName,
          action,
          source,
          source_type: (item as any).source_type
            ? String((item as any).source_type)
            : undefined,
          source_id: (item as any).source_id
            ? String((item as any).source_id)
            : undefined,
          content_id: (item as any).content_id
            ? String((item as any).content_id)
            : undefined,
          session_id: (item as any).session_id
            ? String((item as any).session_id)
            : undefined,
          duration_ms:
            typeof (item as any).duration_ms === "number"
              ? (item as any).duration_ms
              : undefined,
          position_seconds:
            typeof (item as any).position_seconds === "number"
              ? (item as any).position_seconds
              : undefined,
          count:
            typeof (item as any).count === "number"
              ? (item as any).count
              : undefined,
          success:
            typeof (item as any).success === "boolean"
              ? (item as any).success
              : undefined,
          error_code: sanitizeAnalyticsErrorCode(
            (item as any).error_code
              ? String((item as any).error_code)
              : undefined,
          ),
          event_version:
            typeof (item as any).event_version === "number"
              ? (item as any).event_version
              : 1,
          client_event_id: clientEventId,
          dedupe_key:
            String((item as any).dedupe_key || "").trim() || clientEventId,
          attributes,
          occurred_at: occurredAtIso,
        };
      })
      .filter((item): item is AnalyticsQueueEvent => item !== null)
      .slice(-MAX_PERSISTED_QUEUE_EVENTS);
  } catch {
    return [];
  }
};

const getHttpStatus = (error: unknown): number | null => {
  if (!error || typeof error !== "object") {
    return null;
  }

  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : null;
};

const isAuthFailure = (error: unknown): boolean => {
  const status = getHttpStatus(error);
  return status === 401 || status === 403;
};

export function createAnalyticsTracker(options?: {
  flushIntervalMs?: number;
  maxBatchSize?: number;
  authFailureBackoffMs?: number;
}) {
  const flushIntervalMs = options?.flushIntervalMs ?? DEFAULT_FLUSH_MS;
  const maxBatchSize = options?.maxBatchSize ?? DEFAULT_BATCH_SIZE;
  const authFailureBackoffMs =
    options?.authFailureBackoffMs ?? DEFAULT_AUTH_FAILURE_BACKOFF_MS;
  let queue: AnalyticsQueueEvent[] = [];
  let isFlushing = false;
  let hasHydrated = false;
  let flushPausedUntilMs = 0;
  const storageKeyPromise = resolveTrackerQueueStorageKey();

  const persistQueue = async () => {
    try {
      const storageKey = await storageKeyPromise;
      if (queue.length === 0) {
        await mobileStorageAsync.removeItem(storageKey);
        return;
      }
      await mobileStorageAsync.setItem(
        storageKey,
        JSON.stringify(queue.slice(-MAX_PERSISTED_QUEUE_EVENTS)),
      );
    } catch {
      // best effort only
    }
  };

  const hydrationPromise = (async () => {
    try {
      const storageKey = await storageKeyPromise;
      const restored = parseStoredQueue(
        await mobileStorageAsync.getItem(storageKey),
      );
      if (restored.length > 0) {
        queue = [...restored, ...queue].slice(-MAX_PERSISTED_QUEUE_EVENTS);
      }
    } finally {
      hasHydrated = true;
      publishDebugSnapshot({ queueLength: queue.length });
    }
  })();

  publishDebugSnapshot({
    initialized: true,
    queueLength: 0,
    isFlushing: false,
  });

  const sendBatch = async (batch: AnalyticsQueueEvent[]) => {
    await analyticsApi.batchEvents({ events: batch });
  };

  const flush = async (): Promise<void> => {
    await hydrationPromise;
    if (Date.now() < flushPausedUntilMs) return;
    if (isFlushing || queue.length === 0) return;
    isFlushing = true;
    publishDebugSnapshot({ isFlushing: true, queueLength: queue.length });
    try {
      while (queue.length > 0) {
        const batch = queue.slice(0, maxBatchSize);
        queue = queue.slice(batch.length);
        publishDebugSnapshot({ queueLength: queue.length });
        await persistQueue();
        const flushEntry: AnalyticsTrackerDebugFlushEntry = {
          startedAt: new Date().toISOString(),
          eventCount: batch.length,
          success: false,
        };
        try {
          await sendBatch(batch);
          flushPausedUntilMs = 0;
          pushFlushHistoryEntry({
            ...flushEntry,
            finishedAt: new Date().toISOString(),
            success: true,
          });
        } catch (error) {
          queue = [...batch, ...queue];
          publishDebugSnapshot({ queueLength: queue.length });
          await persistQueue();
          if (isAuthFailure(error)) {
            flushPausedUntilMs = Date.now() + authFailureBackoffMs;
          }
          pushFlushHistoryEntry({
            ...flushEntry,
            finishedAt: new Date().toISOString(),
            success: false,
          });
          break;
        }
      }
    } finally {
      isFlushing = false;
      publishDebugSnapshot({ isFlushing: false, queueLength: queue.length });
    }
  };

  const timer = setInterval(() => {
    void flush();
  }, flushIntervalMs);

  const appStateSubscription = AppState.addEventListener("change", (state) => {
    if (state.match(/inactive|background/)) {
      void flush();
    }
  });

  return {
    trackEvent(payload: AnalyticsTrackPayload) {
      const clientEventId = payload.client_event_id || newEventId();
      queue.push({
        event_name: payload.event_name,
        module: payload.module,
        action: payload.action,
        source: payload.source || "mobile",
        source_type: payload.source_type,
        source_id: payload.source_id,
        content_id: payload.content_id,
        session_id: payload.session_id,
        duration_ms: payload.duration_ms,
        position_seconds: payload.position_seconds,
        count: payload.count,
        success: payload.success,
        error_code: sanitizeAnalyticsErrorCode(payload.error_code),
        event_version: payload.event_version || 1,
        client_event_id: clientEventId,
        dedupe_key: payload.dedupe_key || clientEventId,
        attributes: sanitizeAnalyticsAttributes(payload.attributes),
        occurred_at: payload.occurred_at || new Date().toISOString(),
      });

      const latest = queue[queue.length - 1];
      if (latest) {
        pushRecentDebugEvent(latest);
      }
      publishDebugSnapshot({ queueLength: queue.length });

      if (hasHydrated) {
        void persistQueue();
      } else {
        void hydrationPromise.then(() => persistQueue());
      }

      if (queue.length >= maxBatchSize) {
        void flush();
      }
    },

    async flushNow() {
      await flush();
    },

    dispose() {
      clearInterval(timer);
      appStateSubscription.remove();
    },
  };
}

let globalTracker: ReturnType<typeof createAnalyticsTracker> | null = null;

export function initAnalyticsTracker(): void {
  if (globalTracker) return;
  globalTracker = createAnalyticsTracker();
}

export function trackEvent(payload: AnalyticsTrackPayload): void {
  if (!globalTracker) {
    initAnalyticsTracker();
  }
  globalTracker?.trackEvent(payload);
}

export function trackScreenView(
  screenName: string,
  attributes?: Record<string, unknown>,
): void {
  const normalized = screenName.trim();
  if (!normalized) return;
  trackEvent({
    event_name: "mobile_screen_view",
    module: "navigation",
    action: "screen_view",
    source_type: "mobile_screen",
    content_id: normalized,
    attributes: {
      screen: normalized,
      ...(attributes || {}),
    },
  });
}

export async function flushAnalyticsTrackerNow(): Promise<void> {
  if (!globalTracker) {
    initAnalyticsTracker();
  }
  await globalTracker?.flushNow();
}

export function trackSampleAnalyticsEvent(): void {
  trackEvent({
    event_name: "debug_tracker_sample",
    module: "debug",
    action: "sample",
    source_type: "debug",
    content_id: "analytics-tracker-mobile",
    attributes: { origin: "mobile_debug_screen" },
  });
}

export function clearAnalyticsTrackerDebugState(): void {
  publishDebugSnapshot({
    recentEvents: [],
    flushHistory: [],
  });
}

export function getAnalyticsTrackerDebugSnapshot(): AnalyticsTrackerDebugSnapshot {
  return debugSnapshot;
}

export function subscribeAnalyticsTrackerDebug(
  listener: () => void,
): () => void {
  debugListeners.add(listener);
  return () => {
    debugListeners.delete(listener);
  };
}
