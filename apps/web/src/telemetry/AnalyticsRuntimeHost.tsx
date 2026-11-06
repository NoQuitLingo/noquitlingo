import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import {
  captureLocalAdmissionGuard,
  getAuthSessionScope,
  getAuthBaseUrl,
  subscribeAuthSessionScope,
  subscribeAccessToken,
} from "../api/auth";
import { useAuth } from "../context/AuthContext";
import { useDesktopRuntime } from "../context/DesktopRuntimeContext";
import { resolveBackendOrigin } from "../utils/backendEndpoint";
import type { WebUsageAnalytics } from "./usageAnalytics";
import { webUsageActivity } from "./invitationActivity";

/** Non-blocking composition only; optional code never gates useful-screen paint. */
export function AnalyticsRuntimeHost() {
  const {
    user,
    loading,
    isAuthenticated,
    hasRetainedLocalAccess,
    remoteAdmission,
  } = useAuth();
  const desktop = useDesktopRuntime();
  const owner = useRef<WebUsageAnalytics | null>(null);
  const localBinding = useRef<{
    runtime: WebUsageAnalytics;
    isCurrent(): boolean;
    dispose(): void;
  } | null>(null);
  const localIdentity = useRef("");
  // Local account identity comes from the API scope/generation fence below.
  // Browser AuthContext clears its display user when only remote proof expires.
  const identity = JSON.stringify([
    desktop.desktopRuntimeMode,
    desktop.isDesktop,
  ]);
  const retireActivity = useCallback(() => {
    localBinding.current?.dispose();
    localBinding.current = null;
  }, []);
  useLayoutEffect(() => {
    localIdentity.current = identity;
    if (localBinding.current && !localBinding.current.isCurrent())
      retireActivity();
  }, [identity, retireActivity]);

  useEffect(() => {
    const retire = () => {
      owner.current?.leave();
      // Online proof expiry does not erase locally measured background audio.
      if (localBinding.current && !localBinding.current.isCurrent())
        retireActivity();
    };
    const unbindScope = subscribeAuthSessionScope(retire);
    const unbindToken = subscribeAccessToken((token) => {
      if (!token) retire();
    });
    const storageChanged = (event: StorageEvent) => {
      void owner.current?.consent.synchronizeStoredDecision(event.key);
    };
    const visibilityChanged = () => {
      webUsageActivity.setVisible(
        document.visibilityState === "visible" && document.hasFocus(),
      );
    };
    const pageHidden = () => webUsageActivity.setVisible(false);
    visibilityChanged();
    window.addEventListener("storage", storageChanged);
    window.addEventListener("focus", visibilityChanged);
    window.addEventListener("blur", pageHidden);
    window.addEventListener("pagehide", pageHidden);
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      unbindScope();
      unbindToken();
      window.removeEventListener("storage", storageChanged);
      window.removeEventListener("focus", visibilityChanged);
      window.removeEventListener("blur", pageHidden);
      window.removeEventListener("pagehide", pageHidden);
      document.removeEventListener("visibilitychange", visibilityChanged);
      owner.current?.leave();
      retireActivity();
    };
  }, [retireActivity]);

  const account = user?.id == null ? null : String(user.id);
  const admitted =
    !loading &&
    !desktop.loading &&
    isAuthenticated &&
    !hasRetainedLocalAccess &&
    remoteAdmission?.isCurrent() === true &&
    !user?.isLocalProfile &&
    (!user?.email_verification_required || user.is_verified === true);
  const mode = desktop.desktopRuntimeMode;
  const platform = desktop.isDesktop ? "desktop" : "web";

  useEffect(() => {
    if (
      !admitted ||
      !account ||
      !remoteAdmission ||
      (mode !== "cloud" && mode !== "self-hosted")
    ) {
      owner.current?.leave();
      return;
    }
    let mounted = true;
    const isCurrent = () => mounted && remoteAdmission.isCurrent();
    const unbindAdmission = remoteAdmission.subscribeRetirement(() => {
      owner.current?.leave();
    });
    void import("./usageAnalytics")
      .then(async ({ getWebUsageAnalytics }) => {
        if (!isCurrent()) return;
        const runtime = getWebUsageAnalytics();
        if (!runtime) return;
        owner.current = runtime;
        await runtime.admit({
          mode,
          backend: getAuthBaseUrl() || resolveBackendOrigin(),
          account,
          admitted: true,
          platform,
          isCurrent,
        });
        if (!isCurrent() || !runtime.getDisclosure()) return;
        if (
          localBinding.current?.runtime === runtime &&
          localBinding.current.isCurrent()
        )
          return;
        retireActivity();
        const localCurrent = captureLocalAdmissionGuard();
        const scope = getAuthSessionScope();
        const backend = getAuthBaseUrl() || resolveBackendOrigin();
        const admittedIdentity = localIdentity.current;
        const current = () =>
          localCurrent() &&
          scope !== null &&
          scope === getAuthSessionScope() &&
          backend === (getAuthBaseUrl() || resolveBackendOrigin()) &&
          admittedIdentity === localIdentity.current;
        if (!current()) return;
        localBinding.current = {
          runtime,
          isCurrent: current,
          dispose: webUsageActivity.bind(
            runtime.createActiveUse(current),
            runtime.learning,
          ),
        };
      })
      .catch(() => {
        if (mounted) owner.current?.leave();
      });
    return () => {
      mounted = false;
      unbindAdmission();
      owner.current?.leave();
    };
  }, [account, admitted, mode, platform, remoteAdmission, retireActivity]);

  return null;
}
