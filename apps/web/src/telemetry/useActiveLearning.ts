import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { AnalyticsFeature } from "@lumoralingo/shared/telemetry";
import {
  captureLocalAdmissionGuard,
  getAuthSessionScope,
  subscribeAuthSessionScope,
} from "../api/auth";
import { webUsageActivity } from "./invitationActivity";

/** Real surface readiness, not fetch completion or restored scroll anchors. */
export function useActiveLearning(
  ready: boolean,
  identity: unknown,
  feature: AnalyticsFeature = "reading",
): void {
  const scope = useSyncExternalStore(
    subscribeAuthSessionScope,
    getAuthSessionScope,
    getAuthSessionScope,
  );
  useEffect(() => {
    if (!ready || !scope) return;
    const foreground = webUsageActivity.beginForeground(
      captureLocalAdmissionGuard(),
      feature,
    );
    foreground.ready();
    const interact = () => foreground.interact();
    // These are input events. Programmatic scrolling/restoration is not activity.
    window.addEventListener("pointerdown", interact, { passive: true });
    window.addEventListener("keydown", interact);
    window.addEventListener("wheel", interact, { passive: true });
    window.addEventListener("touchstart", interact, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", interact);
      window.removeEventListener("keydown", interact);
      window.removeEventListener("wheel", interact);
      window.removeEventListener("touchstart", interact);
      foreground.dispose();
    };
  }, [ready, identity, scope, feature]);
}

/** Live entry, separate from readiness. No replay when admission arrives late. */
export function useLearningAttempt(
  feature: AnalyticsFeature,
  identity: unknown,
  enabled = true,
) {
  const scope = useSyncExternalStore(
    subscribeAuthSessionScope,
    getAuthSessionScope,
    getAuthSessionScope,
  );
  const owner = useMemo(
    () => ({
      feature,
      identity,
      enabled,
      scope,
      attempt: null as ReturnType<typeof webUsageActivity.beginAttempt> | null,
    }),
    [feature, identity, enabled, scope],
  );
  useLayoutEffect(() => {
    if (!owner.enabled || !owner.scope) return;
    owner.attempt = webUsageActivity.beginAttempt(
      owner.feature,
      captureLocalAdmissionGuard(),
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

/** Mounted only by the owner of actually rendered text/image content. */
export function RenderedLearningActivity({ identity }: { identity: unknown }) {
  useActiveLearning(true, identity);
  return null;
}

/** Only call from a mounted, settled non-learning surface. */
export function useAnalyticsStoppingPoint(ready: boolean): void {
  const scope = useSyncExternalStore(
    subscribeAuthSessionScope,
    getAuthSessionScope,
    getAuthSessionScope,
  );
  useEffect(() => {
    if (!ready || !scope) return;
    return webUsageActivity.beginStoppingPoint(captureLocalAdmissionGuard());
  }, [ready, scope]);
}
