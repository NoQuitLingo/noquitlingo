import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import type { AnalyticsFeature } from "@noquitlingo/shared/telemetry";
import { useIsFocused } from "expo-router";
import { authService } from "@noquitlingo/api";
import { useAuthStore } from "@noquitlingo/store";
import { mobileUsageActivity } from "./invitationActivity";

/** Returns a handler for real touch/drag actions; restored anchors are not input. */
export function useActiveLearning(
  ready: boolean,
  identity: unknown,
  feature: AnalyticsFeature = "reading",
): () => void {
  const focused = useIsFocused();
  const scope = useAuthStore((state) => state.sessionScope);
  const foreground = useRef<ReturnType<
    typeof mobileUsageActivity.beginForeground
  > | null>(null);
  useEffect(() => {
    if (!focused || !ready || !scope) return;
    const current = mobileUsageActivity.beginForeground(
      authService.captureLocalAdmissionGuard(),
      feature,
    );
    foreground.current = current;
    current.ready();
    return () => {
      current.dispose();
      if (foreground.current === current) foreground.current = null;
    };
  }, [focused, ready, identity, scope, feature]);
  return useCallback(() => foreground.current?.interact(), []);
}

/** Entry ownership precedes passive render-readiness effects. Completion must
 * name the accepted domain session; an old callback cannot use a new owner. */
export function useLearningAttempt(
  feature: AnalyticsFeature,
  identity: unknown,
  enabled = true,
) {
  const focused = useIsFocused();
  const scope = useAuthStore((state) => state.sessionScope);
  // A retained study/review session owns in-flight accepted completions across
  // blur. Refocusing must not mint a new, possibly post-consent completion owner.
  const entryActive = feature === "study" || feature === "review" || focused;
  const owner = useMemo(
    () => ({
      feature,
      identity,
      enabled,
      entryActive,
      scope,
      attempt: null as ReturnType<
        typeof mobileUsageActivity.beginAttempt
      > | null,
    }),
    [feature, identity, enabled, entryActive, scope],
  );
  useLayoutEffect(() => {
    if (!owner.enabled || !owner.entryActive || !owner.scope) return;
    owner.attempt = mobileUsageActivity.beginAttempt(
      owner.feature,
      authService.captureLocalAdmissionGuard(),
    );
    return () => {
      owner.attempt?.dispose();
      owner.attempt = null;
    };
  }, [owner]);
  return useCallback(
    (completedIdentity: unknown) => {
      if (completedIdentity === owner.identity) owner.attempt?.complete();
    },
    [owner],
  );
}

/** A retained but unfocused Home/Library screen cannot invite consent. */
export function useAnalyticsStoppingPoint(ready: boolean): void {
  const focused = useIsFocused();
  const scope = useAuthStore((state) => state.sessionScope);
  useEffect(() => {
    if (!focused || !ready || !scope) return;
    return mobileUsageActivity.beginStoppingPoint(
      authService.captureLocalAdmissionGuard(),
    );
  }, [focused, ready, scope]);
}
