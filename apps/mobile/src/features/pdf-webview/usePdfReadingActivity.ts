import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";
import { useIsFocused } from "expo-router";
import { contentProgressApi, runWithRequestDeadline } from "@noquitlingo/api";
import { ContentActivityBuffer } from "@noquitlingo/shared";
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
    activity: new ContentActivityBuffer(),
  });

  const accrue = useCallback(() => {
    const current = state.current;
    if (!current.active) return;
    const now = Date.now();
    current.activity.record(current.measuredAt, Math.min(now, current.idleAt));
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
    try {
      await state.current.activity.flush(
        {
          source_type: "pdf",
          source_id: sourceId,
          mode: "reading",
          update_resume: false,
        },
        (request) =>
          runWithRequestDeadline(
            (signal) => contentProgressApi.postActivity(request, { signal }),
            15_000,
          ),
        isCurrent,
      );
    } catch (error) {
      if (!isCurrent()) return;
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
