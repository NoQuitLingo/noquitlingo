import { analyticsApi, authService } from "@nce/api";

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

const DEFAULT_FLUSH_MS = 5000;
const DEFAULT_BATCH_SIZE = 10;

function newEventId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createAnalyticsTracker(options: AnalyticsTrackerOptions = {}) {
  const flushIntervalMs = options.flushIntervalMs ?? DEFAULT_FLUSH_MS;
  const maxBatchSize = options.maxBatchSize ?? DEFAULT_BATCH_SIZE;
  let queue: AnalyticsQueueEvent[] = [];
  let isFlushing = false;

  const sendBatch = async (
    batch: AnalyticsQueueEvent[],
    transportOptions: AnalyticsFlushTransportOptions = {},
  ): Promise<void> => {
    if (transportOptions.keepalive && typeof fetch === "function") {
      const token = await authService.getAccessToken();
      const response = await fetch("/api/analytics/events/batch", {
        method: "POST",
        keepalive: true,
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ events: batch }),
      });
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
    try {
      while (queue.length > 0) {
        const batch = queue.slice(0, maxBatchSize);
        queue = queue.slice(batch.length);
        try {
          await sendBatch(batch, transportOptions);
        } catch {
          queue = [...batch, ...queue];
          break;
        }
      }
    } finally {
      isFlushing = false;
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

export function trackEvent(payload: AnalyticsTrackPayload): void {
  if (!globalTracker) {
    initAnalyticsTracker();
  }
  globalTracker?.trackEvent(payload);
}
