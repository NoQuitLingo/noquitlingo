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
import { getActiveMobilePersistenceScope } from "../../lib/persistenceScope";
import { consumeReadingPreviewNavigationStart } from "./previewNavigationTiming";
import { sanitizeReadingDiagnosticApiPath } from "./previewDiagnosticsSanitizer";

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

const buildPendingKey = (scopeId: string) => `${PENDING_KEY}:${scopeId}`;
const getPendingKey = async () =>
  buildPendingKey((await getActiveMobilePersistenceScope()).scopeId);

const pendingStorageTails = new Map<string, Promise<void>>();

const withPendingStorageLock = <T>(
  key: string,
  operation: () => Promise<T>,
): Promise<T> => {
  const previous = pendingStorageTails.get(key) || Promise.resolve();
  const result = previous.then(operation, operation);
  const nextTail = result.then(
    () => undefined,
    () => undefined,
  );
  pendingStorageTails.set(key, nextTail);
  void nextTail.finally(() => {
    if (pendingStorageTails.get(key) === nextTail) {
      pendingStorageTails.delete(key);
    }
  });
  return result;
};

async function readPendingSnapshotsUnlocked(key: string) {
  try {
    const parsed = JSON.parse((await mobileStorageAsync.getItem(key)) || "[]");
    return Array.isArray(parsed)
      ? (parsed.slice(
          -MAX_PENDING_SNAPSHOTS,
        ) as ReadingPreviewDiagnosticUpload[])
      : [];
  } catch {
    return [];
  }
}

async function writePendingSnapshotsUnlocked(
  key: string,
  snapshots: ReadingPreviewDiagnosticUpload[],
) {
  await mobileStorageAsync.setItem(
    key,
    JSON.stringify(snapshots.slice(-MAX_PENDING_SNAPSHOTS)),
  );
}

const compareSnapshotFreshness = (
  left: ReadingPreviewDiagnosticUpload,
  right: ReadingPreviewDiagnosticUpload,
) => {
  if (left.upload_sequence !== right.upload_sequence) {
    return left.upload_sequence - right.upload_sequence;
  }
  return Date.parse(left.captured_at) - Date.parse(right.captured_at);
};

async function persistPendingSnapshot(
  snapshot: ReadingPreviewDiagnosticUpload,
  key?: string,
) {
  const pendingKey = key || (await getPendingKey());
  await withPendingStorageLock(pendingKey, async () => {
    const pending = await readPendingSnapshotsUnlocked(pendingKey);
    const existing = pending.find(
      (item) => item.session_id === snapshot.session_id,
    );
    if (existing && compareSnapshotFreshness(existing, snapshot) > 0) return;
    const next = pending.filter(
      (item) => item.session_id !== snapshot.session_id,
    );
    next.push(snapshot);
    await writePendingSnapshotsUnlocked(pendingKey, next);
  });
}

async function removePendingSnapshot(
  uploaded: ReadingPreviewDiagnosticUpload,
  key?: string,
) {
  const pendingKey = key || (await getPendingKey());
  await withPendingStorageLock(pendingKey, async () => {
    const pending = await readPendingSnapshotsUnlocked(pendingKey);
    await writePendingSnapshotsUnlocked(
      pendingKey,
      pending.filter(
        (item) =>
          item.session_id !== uploaded.session_id ||
          compareSnapshotFreshness(item, uploaded) > 0,
      ),
    );
  });
}

const pendingFlushPromises = new Map<string, Promise<void>>();

export async function flushPendingReadingPreviewDiagnostics() {
  if (!READING_PREVIEW_DIAGNOSTICS_ENABLED) return;
  const scope = await getActiveMobilePersistenceScope();
  const pendingKey = buildPendingKey(scope.scopeId);
  const existing = pendingFlushPromises.get(pendingKey);
  if (existing) return existing;
  let flushPromise: Promise<void>;
  flushPromise = (async () => {
    const pending = await withPendingStorageLock(pendingKey, () =>
      readPendingSnapshotsUnlocked(pendingKey),
    );
    for (const snapshot of pending) {
      try {
        const currentScope = await getActiveMobilePersistenceScope();
        if (currentScope.scopeId !== scope.scopeId) return;
        await readingPreviewDiagnosticsApi.upload(snapshot);
        await removePendingSnapshot(snapshot, pendingKey);
      } catch {
        // Keep the latest local snapshot for a later authenticated retry.
      }
    }
  })().finally(() => {
    if (pendingFlushPromises.get(pendingKey) === flushPromise) {
      pendingFlushPromises.delete(pendingKey);
    }
  });
  pendingFlushPromises.set(pendingKey, flushPromise);
  return flushPromise;
}

class ReadingPreviewDiagnosticsSession {
  readonly key: string;
  private readonly sessionId = Crypto.randomUUID();
  private readonly startedAt = new Date();
  private readonly startedAtMs = Date.now();
  private readonly sourceType: string;
  private readonly sourceHashPromise: Promise<string>;
  private readonly persistenceScopePromise = getActiveMobilePersistenceScope();
  private readonly pendingKeyPromise = this.persistenceScopePromise.then(
    (scope) => buildPendingKey(scope.scopeId),
  );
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
    const navigationEntry = consumeReadingPreviewNavigationStart(
      this.startedAtMs,
    );
    if (navigationEntry) {
      this.record("navigation.entry", {
        elapsedMs: navigationEntry.navigationToSessionMs,
        dimensions: { trigger: navigationEntry.trigger },
        measurements: {
          navigation_to_session_ms: navigationEntry.navigationToSessionMs,
          js_runtime_to_navigation_ms: navigationEntry.jsRuntimeToNavigationMs,
          js_runtime_to_session_ms: navigationEntry.jsRuntimeToSessionMs,
        },
      });
    }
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
      at_ms: Math.max(
        0,
        Math.min(Date.now() - this.startedAtMs, 24 * 60 * 60 * 1000),
      ),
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
      void Promise.all([this.buildSnapshot(), this.pendingKeyPromise])
        .then(([snapshot, pendingKey]) =>
          persistPendingSnapshot(snapshot, pendingKey),
        )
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
      const [capturedScope, pendingKey] = await Promise.all([
        this.persistenceScopePromise,
        this.pendingKeyPromise,
      ]);
      await persistPendingSnapshot(snapshot, pendingKey);
      const currentScope = await getActiveMobilePersistenceScope();
      if (currentScope.scopeId !== capturedScope.scopeId) return;
      await readingPreviewDiagnosticsApi.upload(snapshot);
      await removePendingSnapshot(snapshot, pendingKey);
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
