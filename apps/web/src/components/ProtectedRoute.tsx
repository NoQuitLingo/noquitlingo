/**
 * Protected Route - Redirects to login if not authenticated
 */
import type { ReactNode } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useDesktopRuntime } from "../context/DesktopRuntimeContext";
import OfflineRequirementState from "./desktop/OfflineRequirementState";
import { getLocalOnlyRouteCapability } from "../utils/offlineCapabilities";

interface ProtectedRouteProps {
  children: ReactNode;
}

interface AuthState {
  isAuthenticated: boolean;
  loading: boolean;
}

export default function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { t } = useI18n();
  const { isAuthenticated, loading } = useAuth() as AuthState;
  const desktopRuntime = useDesktopRuntime();
  const location = useLocation();

  // Show loading spinner while checking auth
  if (loading || desktopRuntime.loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-surface-canvas">
        <div
          role="status"
          aria-live="polite"
          className="flex flex-col items-center gap-4"
        >
          <div
            aria-hidden="true"
            className="w-12 h-12 border-4 border-action-primary-bg/30 border-t-action-primary-bg rounded-full animate-spin"
          />
          <p className="text-text-muted">{t("common:status.loadingApp")}</p>
        </div>
      </div>
    );
  }

  if (
    desktopRuntime.isDesktop &&
    desktopRuntime.desktopRuntimeMode === "local-only"
  ) {
    if (!desktopRuntime.localProfile || !isAuthenticated) {
      return (
        <OfflineRequirementState
          title={t("common:desktopSetup.unavailableTitle")}
          description={t("common:desktopSetup.unavailableMessage")}
        />
      );
    }

    const capability = getLocalOnlyRouteCapability(location.pathname, {
      settings: desktopRuntime.settings,
    });

    if (
      capability.canRead ||
      capability.canWrite ||
      capability.canQueueMutation
    ) {
      return children;
    }

    return <OfflineRequirementState capability={capability} />;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return children;
}
