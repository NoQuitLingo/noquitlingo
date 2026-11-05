import { useEffect, useRef } from "react";
import {
  getAuthBaseUrl,
  subscribeAuthSessionScope,
  subscribeAccessToken,
} from "../api/auth";
import { useAuth } from "../context/AuthContext";
import { useDesktopRuntime } from "../context/DesktopRuntimeContext";
import { resolveBackendOrigin } from "../utils/backendEndpoint";
import type { WebUsageAnalytics } from "./usageAnalytics";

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

  useEffect(() => {
    const retire = () => {
      owner.current?.leave();
    };
    const unbindScope = subscribeAuthSessionScope(retire);
    const unbindToken = subscribeAccessToken((token) => {
      if (!token) retire();
    });
    const storageChanged = (event: StorageEvent) => {
      void owner.current?.consent.synchronizeStoredDecision(event.key);
    };
    window.addEventListener("storage", storageChanged);
    return () => {
      unbindScope();
      unbindToken();
      window.removeEventListener("storage", storageChanged);
      owner.current?.leave();
    };
  }, []);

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
      })
      .catch(() => {
        if (mounted) owner.current?.leave();
      });
    return () => {
      mounted = false;
      unbindAdmission();
      owner.current?.leave();
    };
  }, [account, admitted, mode, platform, remoteAdmission]);

  return null;
}
