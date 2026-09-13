import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";
import { useIsFocused } from "expo-router";
import { contentProgressApi, runWithRequestDeadline } from "@lumoralingo/api";
import { buildVisualReadingActivityRequest } from "@lumoralingo/shared";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";

const IDLE_MS = 30_000;
const FLUSH_MS = 30_000;

/** Native owns time and lifecycle. The WebView supplies interaction signals,
 * never durations or resume anchors. Each mount is one scoped PDF lifetime. */
export function usePdfReadingActivity({
  sourceId,
  enabled,
  isCurrent,
}: {
  sourceId: string;
  enabled: boolean;
  isCurrent: () => boolean;
}) {
  const focused = useIsFocused();
  const state = useRef({
    active: false,
    measuredAt: 0,
    idleAt: 0,
    pendingMs: 0,
  });

  const accrue = useCallback(() => {
    const current = state.current;
    if (!current.active) return;
    const now = Date.now();
    current.pendingMs += Math.max(
      0,
      Math.min(now, current.idleAt) - current.measuredAt,
    );
    current.measuredAt = now;
  }, []);

  const onInteraction = useCallback(() => {
    if (!state.current.active || !isCurrent()) return;
    accrue();
    state.current.idleAt = Date.now() + IDLE_MS;
  }, [accrue, isCurrent]);

  const flush = useCallback(async () => {
    if (!isCurrent()) return;
    accrue();
    const seconds = Math.min(300, Math.floor(state.current.pendingMs / 1000));
    if (!seconds) return;
    // Drain before awaiting so blur/background/unmount cannot double-count.
    state.current.pendingMs -= seconds * 1000;
    const now = new Date();
    const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    try {
      await runWithRequestDeadline(
        (signal) =>
          contentProgressApi.postActivity(
            {
              ...buildVisualReadingActivityRequest({
                sourceType: "pdf",
                sourceId,
                localDate,
                activeSecondsDelta: seconds,
              }),
              update_resume: false,
            },
            { signal },
          ),
        15_000,
      );
    } catch (error) {
      if (!isCurrent()) return;
      state.current.pendingMs += seconds * 1000;
      reportMobileActionFailure(error, {
        operation: "pdf.activity.flush",
        severity: "warning",
      });
    }
  }, [accrue, isCurrent, sourceId]);

  useEffect(() => {
    const synchronize = () => {
      accrue();
      const active =
        enabled && focused && AppState.currentState === "active" && isCurrent();
      if (active && !state.current.active) {
        state.current.measuredAt = Date.now();
        state.current.idleAt = Date.now() + IDLE_MS;
      }
      state.current.active = active;
      if (!active) void flush();
    };
    synchronize();
    const subscription = AppState.addEventListener("change", synchronize);
    const timer = setInterval(() => void flush(), FLUSH_MS);
    return () => {
      accrue();
      state.current.active = false;
      clearInterval(timer);
      subscription.remove();
      void flush();
    };
  }, [accrue, enabled, flush, focused, isCurrent]);

  return onInteraction;
}
