import {
  readingPreviewDiagnosticsApi,
  subscribeApiRequestObserver,
  type ApiRequestObservation,
  type ReadingPreviewDiagnosticUpload,
} from "@lumoralingo/api";
import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import * as Device from "expo-device";
import {
  AppState,
  Dimensions,
  PixelRatio,
  Platform,
  type AppStateStatus,
} from "react-native";

import { mobileStorageAsync } from "../../lib/mmkvStorage";
import { resolveScopedPersistenceKey } from "../../lib/persistenceScope";

export const READING_PREVIEW_DIAGNOSTICS_ENABLED =
  process.env.EXPO_PUBLIC_READING_PREVIEW_DIAGNOSTICS === "true";

const PENDING_KEY = "reading-preview-diagnostics-pending-v1";
const MAX_PENDING_SNAPSHOTS = 3;
const MAX_EVENTS = 200;
const UPLOAD_DELAY_MS = 3_000;
const LOCAL_PERSIST_DELAY_MS = 250;
const DIAGNOSTICS_PATH_PREFIX = "/api/diagnostics/reading-preview";
const ALLOWED_DIMENSIONS = new Set([
  "anchor_kind",
  "app_state",
  "collocation_mode",
  "error_kind",
  "method",
  "network_state",
  "outcome",
  "path",
  "phase",
  "platform",
  "request_id",
  "source_type",
  "status_group",
  "trigger",
]);

type DiagnosticEvent = ReadingPreviewDiagnosticUpload["events"][number];
type EventInput = {
  elapsedMs?: number | null;
  dimensions?: Record<string, string | null | undefined>;
  measurements?: Record<string, number | boolean | null | undefined>;
};

const tokenValue = (value: unknown, maxLength = 80) => {
  const normalized = String(value || "")
    .trim()
    .replace(/[^A-Za-z0-9_.:-]/g, "_")
    .slice(0, maxLength);
  return normalized || "unknown";
};

export function sanitizeReadingDiagnosticApiPath(path: string) {
  const pathname = path.split("?", 1)[0] || "/api/unknown";
  const normalized = pathname
    .split("/")
    .map((segment) => {
      if (!segment) return segment;
      if (/^\d+$/.test(segment)) return "{id}";
      if (
        /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(segment) ||
        segment.includes("%") ||
        segment.length > 48
      ) {
        return "{value}";
      }
      return segment.replace(/[^A-Za-z0-9_.:{}-]/g, "_");
    })
    .join("/");
  return normalized.startsWith("/api/")
    ? normalized.slice(0, 160)
    : "/api/unknown";
}

const sanitizeDimensions = (input: EventInput["dimensions"]) => {
  const result: Record<string, string> = {};
  Object.entries(input || {}).forEach(([key, raw]) => {
    if (!ALLOWED_DIMENSIONS.has(key) || raw == null) return;
    const value =
      key === "path"
        ? sanitizeReadingDiagnosticApiPath(String(raw))
        : tokenValue(raw);
    result[key] = value;
  });
  return result;
};

const sanitizeMeasurements = (input: EventInput["measurements"]) => {
  const result: Record<string, number | boolean> = {};
  Object.entries(input || {}).forEach(([key, raw]) => {
    if (!/^[a-z][a-z0-9_]{0,47}$/.test(key) || raw == null) return;
    if (typeof raw === "boolean") {
      result[key] = raw;
      return;
    }
    if (Number.isFinite(raw)) {
      result[key] = Math.max(-1e12, Math.min(1e12, raw));
    }
  });
  return result;
};

const getPendingKey = () => resolveScopedPersistenceKey(PENDING_KEY);

async function readPendingSnapshots() {
  try {
    const parsed = JSON.parse(
      (await mobileStorageAsync.getItem(await getPendingKey())) || "[]",
    );
    return Array.isArray(parsed)
      ? (parsed.slice(
          -MAX_PENDING_SNAPSHOTS,
        ) as ReadingPreviewDiagnosticUpload[])
      : [];
  } catch {
    return [];
  }
}

async function writePendingSnapshots(
  snapshots: ReadingPreviewDiagnosticUpload[],
) {
  await mobileStorageAsync.setItem(
    await getPendingKey(),
    JSON.stringify(snapshots.slice(-MAX_PENDING_SNAPSHOTS)),
  );
}

async function persistPendingSnapshot(
  snapshot: ReadingPreviewDiagnosticUpload,
) {
  const pending = await readPendingSnapshots();
  const next = pending.filter(
    (item) => item.session_id !== snapshot.session_id,
  );
  next.push(snapshot);
  await writePendingSnapshots(next);
}

async function removePendingSnapshot(sessionId: string) {
  const pending = await readPendingSnapshots();
  await writePendingSnapshots(
    pending.filter((item) => item.session_id !== sessionId),
  );
}

let pendingFlushPromise: Promise<void> | null = null;

export async function flushPendingReadingPreviewDiagnostics() {
  if (!READING_PREVIEW_DIAGNOSTICS_ENABLED) return;
  if (pendingFlushPromise) return pendingFlushPromise;
  pendingFlushPromise = (async () => {
    const pending = await readPendingSnapshots();
    const retained: ReadingPreviewDiagnosticUpload[] = [];
    for (const snapshot of pending) {
      try {
        await readingPreviewDiagnosticsApi.upload(snapshot);
      } catch {
        retained.push(snapshot);
      }
    }
    await writePendingSnapshots(retained);
  })().finally(() => {
    pendingFlushPromise = null;
  });
  return pendingFlushPromise;
}

class ReadingPreviewDiagnosticsSession {
  readonly key: string;
  private readonly sessionId = Crypto.randomUUID();
  private readonly startedAt = new Date();
  private readonly startedAtMs = Date.now();
  private readonly sourceType: string;
  private readonly sourceHashPromise: Promise<string>;
  private events: DiagnosticEvent[] = [];
  private sequence = 0;
  private uploadSequence = 0;
  private uploadTimer: ReturnType<typeof setTimeout> | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private uploadPromise: Promise<void> | null = null;
  private dirtyDuringUpload = false;
  private disposed = false;
  private unsubscribeRequestObserver: (() => void) | null = null;
  private appStateSubscription: { remove: () => void } | null = null;

  constructor(sourceId: string, sourceType: string) {
    this.key = `${sourceType}:${sourceId}`;
    this.sourceType = tokenValue(sourceType, 32).toLowerCase();
    this.sourceHashPromise = Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      sourceId,
    ).then((hash) => `sha256:${hash.toLowerCase()}`);
    this.unsubscribeRequestObserver = subscribeApiRequestObserver((event) =>
      this.recordRequest(event),
    );
    this.appStateSubscription = AppState.addEventListener(
      "change",
      (state: AppStateStatus) => {
        this.record("app.state", { dimensions: { app_state: state } });
        if (state !== "active") void this.flush();
      },
    );
    this.record("session.start", {
      dimensions: {
        platform: Platform.OS,
        source_type: this.sourceType,
        app_state: AppState.currentState,
      },
    });
    void flushPendingReadingPreviewDiagnostics();
  }

  private recordRequest(observation: ApiRequestObservation) {
    if (observation.path.startsWith(DIAGNOSTICS_PATH_PREFIX)) return;
    this.record("api.request", {
      elapsedMs: observation.durationMs,
      dimensions: {
        method: observation.method,
        path: observation.path,
        status_group:
          observation.status === null
            ? "network_error"
            : `${Math.floor(observation.status / 100)}xx`,
        request_id: observation.requestId,
        error_kind: observation.errorName,
      },
      measurements: {
        status_code: observation.status,
        response_bytes: observation.responseBytes,
        retry_count: observation.retryCount,
      },
    });
  }

  record(name: string, input: EventInput = {}) {
    if (this.disposed || this.events.length >= MAX_EVENTS) return;
    const safeName = /^[a-z][a-z0-9_.-]{0,63}$/.test(name)
      ? name
      : "diagnostic.invalid_event";
    this.events.push({
      sequence: this.sequence++,
      at_ms: Math.min(Date.now() - this.startedAtMs, 24 * 60 * 60 * 1000),
      name: safeName,
      ...(typeof input.elapsedMs === "number" &&
      Number.isFinite(input.elapsedMs)
        ? { elapsed_ms: Math.max(0, Math.min(input.elapsedMs, 600_000)) }
        : {}),
      dimensions: sanitizeDimensions(input.dimensions),
      measurements: sanitizeMeasurements(input.measurements),
    });
    if (this.uploadPromise) this.dirtyDuringUpload = true;
    this.schedulePersist();
    this.scheduleUpload();
  }

  private schedulePersist() {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.buildSnapshot()
        .then(persistPendingSnapshot)
        .catch(() => undefined);
    }, LOCAL_PERSIST_DELAY_MS);
  }

  private scheduleUpload() {
    if (this.uploadTimer || this.uploadPromise) return;
    this.uploadTimer = setTimeout(() => {
      this.uploadTimer = null;
      void this.flush();
    }, UPLOAD_DELAY_MS);
  }

  private async buildSnapshot(): Promise<ReadingPreviewDiagnosticUpload> {
    const viewport = Dimensions.get("window");
    const expoConfig = Constants.expoConfig;
    const runtimeVersion =
      typeof expoConfig?.runtimeVersion === "string"
        ? expoConfig.runtimeVersion
        : null;
    return {
      schema_version: 1,
      session_id: this.sessionId,
      upload_sequence: this.uploadSequence,
      started_at: this.startedAt.toISOString(),
      captured_at: new Date().toISOString(),
      source_hash: await this.sourceHashPromise,
      source_type: this.sourceType,
      app: {
        channel: "preview",
        version: tokenValue(
          Constants.nativeAppVersion || expoConfig?.version || "0.0.0",
          40,
        ),
        build: tokenValue(Constants.nativeBuildVersion || "unknown", 40),
        runtime_version: runtimeVersion
          ? tokenValue(runtimeVersion, 80)
          : undefined,
      },
      device: {
        platform: Platform.OS === "ios" ? "ios" : "android",
        os_version: String(
          Device.osVersion || Platform.Version || "unknown",
        ).slice(0, 40),
        model: Device.modelName?.slice(0, 80) || undefined,
        manufacturer: Device.manufacturer?.slice(0, 80) || undefined,
        is_device: Device.isDevice,
      },
      viewport: {
        width: viewport.width,
        height: viewport.height,
        pixel_ratio: PixelRatio.get(),
        font_scale: PixelRatio.getFontScale(),
      },
      events: [...this.events],
    };
  }

  async flush() {
    if (this.uploadTimer) {
      clearTimeout(this.uploadTimer);
      this.uploadTimer = null;
    }
    if (this.uploadPromise) return this.uploadPromise;
    this.uploadSequence += 1;
    this.uploadPromise = (async () => {
      const snapshot = await this.buildSnapshot();
      await persistPendingSnapshot(snapshot);
      await readingPreviewDiagnosticsApi.upload(snapshot);
      await removePendingSnapshot(snapshot.session_id);
    })()
      .catch(() => undefined)
      .finally(() => {
        this.uploadPromise = null;
        if (this.dirtyDuringUpload && !this.disposed) {
          this.dirtyDuringUpload = false;
          this.scheduleUpload();
        }
      });
    return this.uploadPromise;
  }

  async end(outcome = "unmount") {
    if (this.disposed) return;
    this.record("session.end", { dimensions: { outcome } });
    this.unsubscribeRequestObserver?.();
    this.unsubscribeRequestObserver = null;
    this.appStateSubscription?.remove();
    this.appStateSubscription = null;
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    await this.flush();
    this.disposed = true;
  }
}

let activeSession: ReadingPreviewDiagnosticsSession | null = null;

export function ensureReadingPreviewDiagnosticsSession(
  sourceId: string,
  sourceType: string,
) {
  if (!READING_PREVIEW_DIAGNOSTICS_ENABLED || !sourceId.trim()) return null;
  const key = `${sourceType}:${sourceId}`;
  if (activeSession?.key === key) return activeSession;
  if (activeSession) void activeSession.end("source_change");
  activeSession = new ReadingPreviewDiagnosticsSession(sourceId, sourceType);
  return activeSession;
}

export function recordReadingPreviewDiagnostic(
  name: string,
  input: EventInput = {},
) {
  activeSession?.record(name, input);
}

export async function endReadingPreviewDiagnosticsSession(
  outcome = "unmount",
  expectedKey?: string,
) {
  const session = activeSession;
  if (expectedKey && session?.key !== expectedKey) return;
  activeSession = null;
  await session?.end(outcome);
}
