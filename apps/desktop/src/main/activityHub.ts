import {
  createActivityHub,
  createActivityNarrationProjector,
  validateAndSanitizeActivityProducerFrame,
  type ActivityHubIngestResult,
  type ActivityProducerFrameRejectionReason,
} from "@lumoralingo/shared/current-activity";
import type { CurrentActivityInspectorStateV1 } from "../shared/ipc";

const DESKTOP_RENDERER_PRODUCER_ID = "desktop-renderer";
const DESKTOP_RENDERER_PRODUCER_PLATFORM = "desktop";

export type DesktopActivityFrameResult =
  | ActivityHubIngestResult
  | {
      accepted: false;
      reason: ActivityProducerFrameRejectionReason;
    };

export interface DesktopActivityHub {
  ingestDesktopRendererFrame: (
    rawFrame: unknown,
    receivedAtMs?: number,
  ) => DesktopActivityFrameResult;
  disconnectDesktopRenderer: (
    instanceId?: string,
    receivedAtMs?: number,
  ) => void;
  getState: (nowMs?: number) => CurrentActivityInspectorStateV1;
  subscribe: (
    listener: (state: CurrentActivityInspectorStateV1) => void,
  ) => () => void;
  tick: (nowMs?: number) => void;
  reset: () => void;
}

export function createDesktopActivityHub(): DesktopActivityHub {
  const hub = createActivityHub();
  const narration = createActivityNarrationProjector();
  const listeners = new Set<(state: CurrentActivityInspectorStateV1) => void>();
  let currentState: CurrentActivityInspectorStateV1 = hub.getSnapshot();

  const updateState = (
    snapshot: Omit<CurrentActivityInspectorStateV1, "narration">,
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
        // An Inspector subscriber must never affect Activity capture.
      }
    }
  };

  hub.subscribe((snapshot) => {
    updateState(snapshot, Date.parse(snapshot.generatedAt));
  });

  return {
    ingestDesktopRendererFrame(rawFrame, receivedAtMs = Date.now()) {
      const validated = validateAndSanitizeActivityProducerFrame(rawFrame);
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
