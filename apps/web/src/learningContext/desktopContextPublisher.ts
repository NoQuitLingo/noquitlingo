import {
  getLearningContextTransportSnapshot,
  subscribeLearningContext,
  type ContextProducerFrameV1,
  type LearningContextTransportSnapshot,
} from "@lumoralingo/shared";
import type { DesktopApi } from "../utils/desktopBridge";

export type DesktopContextPublisherApi = Required<
  Pick<
    DesktopApi,
    | "getContextCaptureEnabled"
    | "publishContextFrame"
    | "subscribeContextCaptureEnabled"
  >
>;

export interface CreateDesktopContextPublisherOptions {
  api: DesktopContextPublisherApi;
  getProjection?: () => LearningContextTransportSnapshot;
  subscribeStore?: (listener: () => void) => () => void;
  createInstanceId?: () => string;
  coalesceMs?: number;
  heartbeatMs?: number;
}

export interface DesktopContextPublisher {
  start: () => Promise<void>;
  stop: () => void;
}

type ContextProducerFramePayloadV1 =
  | {
      kind: "snapshot";
      sources: LearningContextTransportSnapshot["sources"];
      recentEvents: LearningContextTransportSnapshot["recentEvents"];
      diagnostics?: ContextProducerFrameV1["diagnostics"];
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

export function createDesktopContextPublisher({
  api,
  getProjection = getLearningContextTransportSnapshot,
  subscribeStore = subscribeLearningContext,
  createInstanceId: createInstanceIdOverride = createInstanceId,
  coalesceMs = DEFAULT_COALESCE_MS,
  heartbeatMs = DEFAULT_HEARTBEAT_MS,
}: CreateDesktopContextPublisherOptions): DesktopContextPublisher {
  const instanceId = createInstanceIdOverride();
  let seq = 0;
  let active = false;
  let started = false;
  let unsubscribeStore: (() => void) | undefined;
  let unsubscribeCapture: (() => void) | undefined;
  let coalesceTimer: ReturnType<typeof setTimeout> | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let lastPublishedEventId: string | undefined;

  const sendFrame = (frame: ContextProducerFramePayloadV1) => {
    seq += 1;
    api.publishContextFrame({
      ...frame,
      protocolVersion: 1,
      producer: {
        id: "desktop-renderer",
        instanceId,
        platform: "desktop",
      },
      seq,
      sentAt: new Date().toISOString(),
    } as ContextProducerFrameV1);
  };

  const sendSnapshot = () => {
    if (!active) return;
    const projection = getProjection();
    lastPublishedEventId = projection.recentEvents[0]?.id;
    sendFrame({
      kind: "snapshot",
      sources: projection.sources,
      recentEvents: projection.recentEvents,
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
    const newestEventId = projection.recentEvents[0]?.id;
    if (newestEventId && newestEventId !== lastPublishedEventId) {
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
    if (sendDisconnect) {
      sendFrame({ kind: "disconnect" });
    }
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

  const setEnabled = (enabled: boolean) => {
    if (enabled) enable();
    else disable(true);
  };

  return {
    async start() {
      if (started) return;
      started = true;
      unsubscribeCapture = api.subscribeContextCaptureEnabled(setEnabled);
      try {
        setEnabled(await api.getContextCaptureEnabled());
      } catch {
        setEnabled(false);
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

export function initializeDesktopContextPublisher(): (() => void) | undefined {
  if (typeof window === "undefined") return undefined;
  const desktopApi = window.lumoraDesktop as
    | (typeof window.lumoraDesktop & Partial<DesktopContextPublisherApi>)
    | undefined;
  if (
    !desktopApi?.getContextCaptureEnabled ||
    !desktopApi.publishContextFrame ||
    !desktopApi.subscribeContextCaptureEnabled
  ) {
    return undefined;
  }

  const publisher = createDesktopContextPublisher({
    api: desktopApi as DesktopContextPublisherApi,
  });
  void publisher.start();
  const cleanup = () => publisher.stop();
  window.addEventListener("beforeunload", cleanup, { once: true });
  return cleanup;
}
