import { useCallback, useEffect, useRef } from "react";

import {
  buildReviewActiveAnalyticsEvent,
  ReviewActivityTracker,
  type ReviewActivityMode,
  type ReviewActivityItem,
} from "@lumoralingo/shared";
import {
  flushAnalyticsTrackerNow,
  trackEvent,
} from "../utils/analyticsTracker";

interface UseReviewActivityTrackerOptions {
  itemId: string | null;
  mode: ReviewActivityMode;
}

const reportTrackerError = (error: unknown) => {
  console.warn("Failed to flush Review active time", error);
};

export function useReviewActivityTracker({
  itemId,
  mode,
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

    if (!itemId) {
      if (activeItemRef.current) {
        activeItemRef.current = null;
        void tracker.stop("route_exit").catch(reportTrackerError);
      }
      return;
    }

    const nextItem = { itemId, mode };
    if (!activeItemRef.current) {
      activeItemRef.current = nextItem;
      tracker.start(nextItem);
      return;
    }

    activeItemRef.current = nextItem;
    void tracker.changeItem(nextItem).catch(reportTrackerError);
  }, [itemId, mode]);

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
    document.addEventListener("scroll", recordInteraction, true);
    document.addEventListener("wheel", recordInteraction, true);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      document.removeEventListener("pointerdown", recordInteraction, true);
      document.removeEventListener("touchstart", recordInteraction, true);
      document.removeEventListener("keydown", recordInteraction, true);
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

  return { recordInteraction };
}
