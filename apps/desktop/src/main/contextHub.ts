import {
  createContextHub,
  createNarrationProjector,
  validateAndSanitizeContextProducerFrame,
  type ContextHubIngestResult,
  type ContextProducerFrameRejectionReason,
} from "@lumoralingo/shared/learning-context";
import type { ContextInspectorStateV1 } from "../shared/ipc";

const DESKTOP_RENDERER_PRODUCER_ID = "desktop-renderer";
const DESKTOP_RENDERER_PRODUCER_PLATFORM = "desktop";

export type DesktopContextFrameResult =
  | ContextHubIngestResult
  | {
      accepted: false;
      reason: ContextProducerFrameRejectionReason;
    };

export interface DesktopContextHub {
  ingestDesktopRendererFrame: (
    rawFrame: unknown,
    receivedAtMs?: number,
  ) => DesktopContextFrameResult;
  disconnectDesktopRenderer: (
    instanceId?: string,
    receivedAtMs?: number,
  ) => void;
  getState: (nowMs?: number) => ContextInspectorStateV1;
  subscribe: (listener: (state: ContextInspectorStateV1) => void) => () => void;
  tick: (nowMs?: number) => void;
  reset: () => void;
}

export function createDesktopContextHub(): DesktopContextHub {
  const hub = createContextHub();
  const narration = createNarrationProjector();
  const listeners = new Set<(state: ContextInspectorStateV1) => void>();
  let currentState: ContextInspectorStateV1 = hub.getSnapshot();

  const updateState = (
    snapshot: Omit<ContextInspectorStateV1, "narration">,
    nowMs: number,
  ) => {
    const nextNarration = narration.project(snapshot, nowMs);
    const retainedNarration =
      currentState.narration &&
      Date.parse(currentState.narration.expiresAt) > nowMs
        ? currentState.narration
        : undefined;
    currentState = {
      ...snapshot,
      narration: nextNarration ?? retainedNarration,
    };
    for (const listener of Array.from(listeners)) {
      try {
        listener(currentState);
      } catch {
        // An Inspector subscriber must never affect Context capture.
      }
    }
  };

  hub.subscribe((snapshot) => {
    updateState(snapshot, Date.parse(snapshot.generatedAt));
  });

  return {
    ingestDesktopRendererFrame(rawFrame, receivedAtMs = Date.now()) {
      const validated = validateAndSanitizeContextProducerFrame(rawFrame);
      if (!validated.ok) {
        hub.recordRejectedFrame(validated.reason, receivedAtMs);
        return { accepted: false, reason: validated.reason };
      }

      if (
        validated.frame.producer.id !== DESKTOP_RENDERER_PRODUCER_ID ||
        validated.frame.producer.platform !== DESKTOP_RENDERER_PRODUCER_PLATFORM
      ) {
        const reason = "producer_identity_mismatch" as const;
        hub.recordRejectedFrame(reason, receivedAtMs);
        return { accepted: false, reason };
      }

      const frame = {
        ...validated.frame,
        diagnostics: {
          ...validated.frame.diagnostics,
          droppedFieldCount:
            (validated.frame.diagnostics?.droppedFieldCount ?? 0) +
            validated.droppedFieldCount,
          approximateJsonSize: validated.approximateJsonSize,
        },
      };
      return hub.ingest(frame, receivedAtMs);
    },
    disconnectDesktopRenderer(instanceId, receivedAtMs = Date.now()) {
      hub.disconnectProducer(
        DESKTOP_RENDERER_PRODUCER_ID,
        instanceId,
        receivedAtMs,
      );
    },
    getState(nowMs = Date.now()) {
      updateState(hub.getSnapshot(nowMs), nowMs);
      return currentState;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    tick(nowMs = Date.now()) {
      hub.tick(nowMs);
    },
    reset() {
      narration.reset();
      hub.reset();
    },
  };
}
