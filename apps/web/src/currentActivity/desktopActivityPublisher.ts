import {
  getCurrentActivityTransportSnapshot,
  subscribeCurrentActivity,
  type ActivityProducerFrameV1,
  type CurrentActivityTransportSnapshotV1,
} from "@noquitlingo/shared/current-activity";
import type { DesktopApi } from "../utils/desktopBridge";

export type DesktopActivityPublisherApi = Required<
  Pick<
    DesktopApi,
    | "getActivityCaptureEnabled"
    | "publishActivityFrame"
    | "subscribeActivityCaptureEnabled"
  >
>;

export interface CreateDesktopActivityPublisherOptions {
  api: DesktopActivityPublisherApi;
  getProjection?: () => CurrentActivityTransportSnapshotV1;
  subscribeStore?: (listener: () => void) => () => void;
  createInstanceId?: () => string;
  coalesceMs?: number;
  heartbeatMs?: number;
}

export interface DesktopActivityPublisher {
  start: () => Promise<void>;
  stop: () => void;
}

type ActivityFramePayloadV1 =
  | {
      kind: "snapshot";
      sources: CurrentActivityTransportSnapshotV1["sources"];
      recentFacts: CurrentActivityTransportSnapshotV1["recentFacts"];
      diagnostics?: ActivityProducerFrameV1["diagnostics"];
    }
  | { kind: "heartbeat" }
  | { kind: "disconnect" };

const DEFAULT_COALESCE_MS = 250;
const DEFAULT_HEARTBEAT_MS = 5_000;

function createInstanceId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `desktop-renderer-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function createDesktopActivityPublisher({
  api,
  getProjection = getCurrentActivityTransportSnapshot,
  subscribeStore = subscribeCurrentActivity,
  createInstanceId: createInstanceIdOverride = createInstanceId,
  coalesceMs = DEFAULT_COALESCE_MS,
  heartbeatMs = DEFAULT_HEARTBEAT_MS,
}: CreateDesktopActivityPublisherOptions): DesktopActivityPublisher {
  const instanceId = createInstanceIdOverride();
  let seq = 0;
  let active = false;
  let started = false;
  let unsubscribeStore: (() => void) | undefined;
  let unsubscribeCapture: (() => void) | undefined;
  let coalesceTimer: ReturnType<typeof setTimeout> | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let lastPublishedFactId: string | undefined;

  const sendFrame = (frame: ActivityFramePayloadV1) => {
    seq += 1;
    api.publishActivityFrame({
      ...frame,
      protocolVersion: 1,
      producer: {
        id: "desktop-renderer",
        instanceId,
        platform: "desktop",
      },
      seq,
      sentAt: new Date().toISOString(),
    } as ActivityProducerFrameV1);
  };

  const sendSnapshot = () => {
    if (!active) return;
    const projection = getProjection();
    lastPublishedFactId = projection.recentFacts[0]?.id;
    sendFrame({
      kind: "snapshot",
      sources: projection.sources,
      recentFacts: projection.recentFacts,
      diagnostics: {
        droppedFieldCount: projection.diagnostics.droppedFieldCount,
        approximateJsonSize: projection.diagnostics.approximateJsonSize,
      },
    });
  };

  const clearCoalesceTimer = () => {
    if (coalesceTimer !== undefined) {
      clearTimeout(coalesceTimer);
      coalesceTimer = undefined;
    }
  };

  const onStoreUpdate = () => {
    if (!active) return;
    const projection = getProjection();
    const newestFactId = projection.recentFacts[0]?.id;
    if (newestFactId && newestFactId !== lastPublishedFactId) {
      clearCoalesceTimer();
      sendSnapshot();
      return;
    }
    if (coalesceTimer !== undefined) return;
    coalesceTimer = setTimeout(() => {
      coalesceTimer = undefined;
      sendSnapshot();
    }, coalesceMs);
  };

  const disable = (sendDisconnect: boolean) => {
    if (!active) return;
    clearCoalesceTimer();
    if (heartbeatTimer !== undefined) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }
    unsubscribeStore?.();
    unsubscribeStore = undefined;
    if (sendDisconnect) sendFrame({ kind: "disconnect" });
    active = false;
  };

  const enable = () => {
    if (active) return;
    active = true;
    unsubscribeStore = subscribeStore(onStoreUpdate);
    sendSnapshot();
    heartbeatTimer = setInterval(() => {
      if (active) sendFrame({ kind: "heartbeat" });
    }, heartbeatMs);
  };

  return {
    async start() {
      if (started) return;
      started = true;
      unsubscribeCapture = api.subscribeActivityCaptureEnabled((enabled) => {
        if (enabled) enable();
        else disable(true);
      });
      try {
        if (await api.getActivityCaptureEnabled()) enable();
      } catch {
        disable(false);
      }
    },
    stop() {
      if (!started) return;
      disable(true);
      unsubscribeCapture?.();
      unsubscribeCapture = undefined;
      started = false;
    },
  };
}

export function initializeDesktopActivityPublisher(): (() => void) | undefined {
  if (typeof window === "undefined") return undefined;
  const desktopApi = window.noQuitLingoDesktop as
    | (typeof window.noQuitLingoDesktop & Partial<DesktopActivityPublisherApi>)
    | undefined;
  if (
    !desktopApi?.getActivityCaptureEnabled ||
    !desktopApi.publishActivityFrame ||
    !desktopApi.subscribeActivityCaptureEnabled
  ) {
    return undefined;
  }
  const publisher = createDesktopActivityPublisher({
    api: desktopApi as DesktopActivityPublisherApi,
  });
  void publisher.start();
  const cleanup = () => publisher.stop();
  window.addEventListener("beforeunload", cleanup, { once: true });
  return cleanup;
}
