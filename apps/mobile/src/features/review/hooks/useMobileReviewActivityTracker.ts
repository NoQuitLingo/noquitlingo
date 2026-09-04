import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";

import {
  buildReviewActiveAnalyticsEvent,
  ReviewActivityTracker,
  type ReviewActivityFlushReason,
  type ReviewActivityItem,
} from "@lumoralingo/shared";
import {
  flushAnalyticsTrackerNow,
  trackEvent,
} from "../../../utils/analyticsTracker";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";

interface UseMobileReviewActivityTrackerOptions {
  item: ReviewActivityItem | null;
  enabled?: boolean;
}

const reportTrackerError = (error: unknown) => {
  reportMobileActionFailure(error, {
    operation: "review.activity.flush",
    severity: "warning",
  });
};

export function useMobileReviewActivityTracker({
  item,
  enabled = true,
}: UseMobileReviewActivityTrackerOptions) {
  const trackerRef = useRef<ReviewActivityTracker | null>(null);
  const activeItemRef = useRef<ReviewActivityItem | null>(null);

  if (trackerRef.current == null) {
    trackerRef.current = new ReviewActivityTracker({
      initialForeground: AppState.currentState === "active",
      emitDelta: async (delta) => {
        trackEvent(buildReviewActiveAnalyticsEvent(delta, "mobile"));
        await flushAnalyticsTrackerNow();
      },
      onEmitError: reportTrackerError,
    });
  }

  useEffect(() => {
    const tracker = trackerRef.current;
    if (!tracker) return;

    if (!enabled || !item) {
      if (activeItemRef.current) {
        activeItemRef.current = null;
        void tracker.stop("route_exit").catch(reportTrackerError);
      }
      return;
    }

    if (!activeItemRef.current) {
      activeItemRef.current = item;
      tracker.start(item);
      return;
    }

    activeItemRef.current = item;
    void tracker.changeItem(item).catch(reportTrackerError);
  }, [enabled, item]);

  useEffect(() => {
    const tracker = trackerRef.current;
    if (!tracker) return;

    const subscription = AppState.addEventListener("change", (state) => {
      void tracker
        .setForeground(state === "active", "background")
        .catch(reportTrackerError);
    });

    return () => {
      subscription.remove();
      activeItemRef.current = null;
      void tracker.stop("unmount").catch(reportTrackerError);
    };
  }, []);

  const recordInteraction = useCallback(() => {
    trackerRef.current?.recordInteraction();
  }, []);

  const flush = useCallback(
    (reason: ReviewActivityFlushReason = "manual") =>
      trackerRef.current?.flush(reason) ?? Promise.resolve(),
    [],
  );

  const stop = useCallback(
    (reason: "route_exit" | "unmount" = "route_exit") => {
      activeItemRef.current = null;
      return trackerRef.current?.stop(reason) ?? Promise.resolve();
    },
    [],
  );

  return { recordInteraction, flush, stop };
}
