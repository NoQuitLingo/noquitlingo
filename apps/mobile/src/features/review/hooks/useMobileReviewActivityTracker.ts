import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";

import {
  buildReviewActiveAnalyticsEvent,
  ReviewActivityTracker,
  type ReviewActivityItem,
  type ReviewActivityMode,
} from "@lumoralingo/shared";
import {
  flushAnalyticsTrackerNow,
  trackEvent,
} from "../../../utils/analyticsTracker";

interface UseMobileReviewActivityTrackerOptions {
  itemId: string | null;
  mode: ReviewActivityMode;
}

const reportTrackerError = (error: unknown) => {
  console.warn("Failed to flush Review active time", error);
};

export function useMobileReviewActivityTracker({
  itemId,
  mode,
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

  return { recordInteraction };
}
