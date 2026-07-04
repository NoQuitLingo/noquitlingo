import { analyticsApi, authService } from "@lumoralingo/api";
import { resolveApiUrl } from "./backendEndpoint";
import { isDesktopRuntime, loadDesktopSettingsSnapshot } from "./desktopBridge";

type AnalyticsSource = "web" | "mobile" | "desktop";

export interface AnalyticsTrackPayload {
  event_name: string;
  module: string;
  action: string;
  source?: AnalyticsSource;
  source_type?: string;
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

interface AnalyticsTrackerOptions {
  flushIntervalMs?: number;
  maxBatchSize?: number;
}

interface AnalyticsQueueEvent {
  event_name: string;
  module: string;
  action: string;
  source: AnalyticsSource;
  source_type?: string;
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

interface AnalyticsFlushTransportOptions {
  keepalive?: boolean;
}

export interface AnalyticsTrackerDebugFlushEntry {
  startedAt: string;
  finishedAt?: string;
  eventCount: number;
  transport: "default" | "keepalive" | "local-disabled";
  success: boolean;
}

export interface AnalyticsTrackerDebugSnapshot {
  initialized: boolean;
  queueLength: number;
  isFlushing: boolean;
  recentEvents: AnalyticsQueueEvent[];
  flushHistory: AnalyticsTrackerDebugFlushEntry[];
}

interface PersistedAnalyticsTrackerDebugHistory {
  recentEvents: AnalyticsQueueEvent[];
  flushHistory: AnalyticsTrackerDebugFlushEntry[];
}

const DEFAULT_FLUSH_MS = 5000;
const DEFAULT_BATCH_SIZE = 10;
const MAX_DEBUG_EVENTS = 500;
const MAX_DEBUG_FLUSHES = 100;
const DEBUG_HISTORY_STORAGE_KEY = "analytics-tracker-debug-history";

let debugSnapshot: AnalyticsTrackerDebugSnapshot = {
  initialized: false,
  queueLength: 0,
  isFlushing: false,
  recentEvents: [],
  flushHistory: [],
};

const debugListeners = new Set<() => void>();

function isDevMode(): boolean {
  return typeof import.meta !== "undefined" && !!import.meta.env?.DEV;
}

function getDebugStorage(): Storage | null {
  if (!isDevMode()) {
    return null;
  }
  if (typeof localStorage === "undefined") {
    return null;
  }
  return localStorage;
}

function persistDebugHistory(snapshot: AnalyticsTrackerDebugSnapshot): void {
  const storage = getDebugStorage();
  if (!storage) return;
  const payload: PersistedAnalyticsTrackerDebugHistory = {
    recentEvents: snapshot.recentEvents,
    flushHistory: snapshot.flushHistory,
  };
  storage.setItem(DEBUG_HISTORY_STORAGE_KEY, JSON.stringify(payload));
}

function loadPersistedDebugHistory(): PersistedAnalyticsTrackerDebugHistory {
  const storage = getDebugStorage();
  if (!storage) {
    return { recentEvents: [], flushHistory: [] };
  }

  const raw = storage.getItem(DEBUG_HISTORY_STORAGE_KEY);
  if (!raw) {
    return { recentEvents: [], flushHistory: [] };
  }

  try {
    const parsed = JSON.parse(
      raw,
    ) as Partial<PersistedAnalyticsTrackerDebugHistory>;
    return {
      recentEvents: Array.isArray(parsed.recentEvents)
        ? parsed.recentEvents
        : [],
      flushHistory: Array.isArray(parsed.flushHistory)
        ? parsed.flushHistory
        : [],
    };
  } catch {
    return { recentEvents: [], flushHistory: [] };
  }
}

function hydrateDebugSnapshotFromStorage(): void {
  const persisted = loadPersistedDebugHistory();
  debugSnapshot = {
    ...debugSnapshot,
    recentEvents: persisted.recentEvents,
    flushHistory: persisted.flushHistory,
  };
}

function publishDebugSnapshot(
  partial: Partial<AnalyticsTrackerDebugSnapshot>,
): void {
  debugSnapshot = {
    ...debugSnapshot,
    ...partial,
  };
  persistDebugHistory(debugSnapshot);
  debugListeners.forEach((listener) => listener());
}

function pushRecentDebugEvent(event: AnalyticsQueueEvent): void {
  publishDebugSnapshot({
    recentEvents: [event, ...debugSnapshot.recentEvents].slice(
      0,
      MAX_DEBUG_EVENTS,
    ),
  });
}

function pushFlushHistoryEntry(entry: AnalyticsTrackerDebugFlushEntry): void {
  publishDebugSnapshot({
    flushHistory: [entry, ...debugSnapshot.flushHistory].slice(
      0,
      MAX_DEBUG_FLUSHES,
    ),
  });
}

function newEventId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function shouldDisableRemoteAnalyticsFlush(): boolean | Promise<boolean> {
  if (!isDesktopRuntime()) {
    return false;
  }

  return loadDesktopSettingsSnapshot()
    .then((snapshot) => snapshot?.desktopRuntimeMode === "local-only")
    .catch(() => true);
}

export function createAnalyticsTracker(options: AnalyticsTrackerOptions = {}) {
  const flushIntervalMs = options.flushIntervalMs ?? DEFAULT_FLUSH_MS;
  const maxBatchSize = options.maxBatchSize ?? DEFAULT_BATCH_SIZE;
  let queue: AnalyticsQueueEvent[] = [];
  let isFlushing = false;
  hydrateDebugSnapshotFromStorage();
  publishDebugSnapshot({
    initialized: true,
    queueLength: 0,
    isFlushing: false,
  });

  const sendBatch = async (
    batch: AnalyticsQueueEvent[],
    transportOptions: AnalyticsFlushTransportOptions = {},
  ): Promise<void> => {
    if (transportOptions.keepalive && typeof fetch === "function") {
      const token = await authService.getAccessToken();
      const response = await fetch(
        resolveApiUrl("/api/analytics/events/batch"),
        {
          method: "POST",
          keepalive: true,
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ events: batch }),
        },
      );
      if (!response.ok) {
        throw new Error(`Analytics flush failed (${response.status})`);
      }
      return;
    }

    await analyticsApi.batchEvents({ events: batch });
  };

  const flush = async (
    transportOptions: AnalyticsFlushTransportOptions = {},
  ): Promise<void> => {
    if (isFlushing || queue.length === 0) return;
    isFlushing = true;
    publishDebugSnapshot({ isFlushing: true, queueLength: queue.length });
    try {
      while (queue.length > 0) {
        const batch = queue.slice(0, maxBatchSize);
        queue = queue.slice(batch.length);
        publishDebugSnapshot({ queueLength: queue.length });
        const remoteDisabledState = shouldDisableRemoteAnalyticsFlush();
        const remoteDisabled =
          typeof remoteDisabledState === "boolean"
            ? remoteDisabledState
            : await remoteDisabledState;
        const flushEntry: AnalyticsTrackerDebugFlushEntry = {
          startedAt: new Date().toISOString(),
          eventCount: batch.length,
          transport: remoteDisabled
            ? "local-disabled"
            : transportOptions.keepalive
              ? "keepalive"
              : "default",
          success: false,
        };
        try {
          if (!remoteDisabled) {
            await sendBatch(batch, transportOptions);
          }
          pushFlushHistoryEntry({
            ...flushEntry,
            finishedAt: new Date().toISOString(),
            success: true,
          });
        } catch {
          queue = [...batch, ...queue];
          publishDebugSnapshot({ queueLength: queue.length });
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

  const timer = window.setInterval(() => {
    void flush();
  }, flushIntervalMs);

  const handleVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      void flush({ keepalive: true });
    }
  };

  const handlePageHide = () => {
    void flush({ keepalive: true });
  };

  document.addEventListener("visibilitychange", handleVisibilityChange);
  window.addEventListener("pagehide", handlePageHide);

  return {
    trackEvent(payload: AnalyticsTrackPayload) {
      const clientEventId = payload.client_event_id || newEventId();
      queue.push({
        event_name: payload.event_name,
        module: payload.module,
        action: payload.action,
        source: payload.source || "web",
        source_type: payload.source_type,
        content_id: payload.content_id,
        session_id: payload.session_id,
        duration_ms: payload.duration_ms,
        position_seconds: payload.position_seconds,
        count: payload.count,
        success: payload.success,
        error_code: payload.error_code,
        event_version: payload.event_version || 1,
        client_event_id: clientEventId,
        dedupe_key: payload.dedupe_key || clientEventId,
        attributes: payload.attributes || {},
        occurred_at: payload.occurred_at || new Date().toISOString(),
      });
      pushRecentDebugEvent(queue[queue.length - 1]);
      publishDebugSnapshot({ queueLength: queue.length });

      if (queue.length >= maxBatchSize) {
        void flush();
      }
    },
    async flushNow() {
      await flush();
    },
    dispose() {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
    },
  };
}

let globalTracker: ReturnType<typeof createAnalyticsTracker> | null = null;

export function initAnalyticsTracker(): void {
  if (globalTracker) return;
  globalTracker = createAnalyticsTracker();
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
    content_id: "analytics-tracker",
    attributes: { origin: "debug_page" },
  });
}

export function clearAnalyticsTrackerDebugState(): void {
  publishDebugSnapshot({
    recentEvents: [],
    flushHistory: [],
  });
}

export function trackEvent(payload: AnalyticsTrackPayload): void {
  if (!globalTracker) {
    initAnalyticsTracker();
  }
  globalTracker?.trackEvent(payload);
}
