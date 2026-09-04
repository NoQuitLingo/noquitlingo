import { useCallback, useEffect, useRef } from "react";

import {
  buildReviewActiveAnalyticsEvent,
  ReviewActivityTracker,
  type ReviewActivityFlushReason,
  type ReviewActivityItem,
} from "@lumoralingo/shared";
import {
  flushAnalyticsTrackerNow,
  trackEvent,
} from "../utils/analyticsTracker";
import { reportWebActionFailure } from "../utils/actionFailureReporting";

interface UseReviewActivityTrackerOptions {
  item: ReviewActivityItem | null;
  enabled?: boolean;
}

const reportTrackerError = (error: unknown) => {
  reportWebActionFailure(error, {
    operation: "review.activity.flush",
    severity: "warning",
  });
};

export function useReviewActivityTracker({
  item,
  enabled = true,
}: UseReviewActivityTrackerOptions) {
  const trackerRef = useRef<ReviewActivityTracker | null>(null);
  const activeItemRef = useRef<ReviewActivityItem | null>(null);

  if (trackerRef.current == null) {
    trackerRef.current = new ReviewActivityTracker({
      initialForeground: document.visibilityState !== "hidden",
      emitDelta: async (delta) => {
        const source = window.lumoraDesktop ? "desktop" : "web";
        trackEvent(buildReviewActiveAnalyticsEvent(delta, source));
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

    const recordInteraction = () => tracker.recordInteraction();
    const handleVisibilityChange = () => {
      void tracker
        .setForeground(document.visibilityState !== "hidden", "hidden")
        .catch(reportTrackerError);
    };
    const handlePageHide = () => {
      void tracker.setForeground(false, "hidden").catch(reportTrackerError);
    };

    document.addEventListener("pointerdown", recordInteraction, true);
    document.addEventListener("touchstart", recordInteraction, true);
    document.addEventListener("keydown", recordInteraction, true);
    document.addEventListener("input", recordInteraction, true);
    document.addEventListener("scroll", recordInteraction, true);
    document.addEventListener("wheel", recordInteraction, true);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      document.removeEventListener("pointerdown", recordInteraction, true);
      document.removeEventListener("touchstart", recordInteraction, true);
      document.removeEventListener("keydown", recordInteraction, true);
      document.removeEventListener("input", recordInteraction, true);
      document.removeEventListener("scroll", recordInteraction, true);
      document.removeEventListener("wheel", recordInteraction, true);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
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
