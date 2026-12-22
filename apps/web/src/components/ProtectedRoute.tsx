/**
 * Protected Route - Redirects to login if not authenticated
 */
import { useEffect, useState, type ReactNode } from "react";
import { authService } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useDesktopRuntime } from "../context/DesktopRuntimeContext";
import OfflineRequirementState from "./desktop/OfflineRequirementState";
import { EmailVerificationGate } from "./layout/EmailVerificationGate";
import { getLocalOnlyRouteCapability } from "../utils/offlineCapabilities";
import { getAuthSessionScope } from "../api/auth";
import {
  hasAudiobookDownloadBinding,
  listAudiobookDownloads,
} from "../utils/audiobookDownloads";

interface ProtectedRouteProps {
  children: ReactNode;
}

interface AuthState {
  isAuthenticated: boolean;
  hasRetainedLocalAccess: boolean;
  loading: boolean;
  user?: {
    is_verified?: boolean;
    email_verification_required?: boolean;
  } | null;
}

type OfflineAdmission = "not-applicable" | "checking" | "allowed" | "denied";

function offlineAudiobookRoute(pathname: string): {
  eligible: boolean;
  bookId: string | null;
} {
  if (pathname === "/audiobook" || pathname === "/audiobook/") {
    return { eligible: true, bookId: null };
  }
  const details = /^\/audiobook\/([^/]+)\/?$/.exec(pathname);
  const player = /^\/player\/audiobook\/([^/]+)\/?$/.exec(pathname);
  const encodedBookId = details?.[1] ?? player?.[1];
  if (!encodedBookId) return { eligible: false, bookId: null };
  try {
    return { eligible: true, bookId: decodeURIComponent(encodedBookId) };
  } catch {
    return { eligible: false, bookId: null };
  }
}

export default function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { t } = useI18n();
  const auth = useAuth();
  const { isAuthenticated, hasRetainedLocalAccess, loading, user } =
    auth as AuthState;
  const desktopRuntime = useDesktopRuntime();
  const location = useLocation();
  const ownerScope = getAuthSessionScope();
  const offlineAdmissionKey = `${ownerScope ?? "unbound"}\u0000${location.pathname}`;
  const [offlineAdmission, setOfflineAdmission] = useState<{
    key: string;
    status: OfflineAdmission;
  }>({ key: "", status: "not-applicable" });
  const offlineRoute = offlineAudiobookRoute(location.pathname);
  const effectiveOfflineAdmission =
    offlineAdmission.key === offlineAdmissionKey
      ? offlineAdmission.status
      : "checking";
  const checkingOfflineAdmission =
    !isAuthenticated &&
    !hasRetainedLocalAccess &&
    offlineRoute.eligible &&
    (effectiveOfflineAdmission === "not-applicable" ||
      effectiveOfflineAdmission === "checking");

  useEffect(() => {
    let cancelled = false;
    const route = offlineAudiobookRoute(location.pathname);
    if (isAuthenticated || loading || !route.eligible) {
      setOfflineAdmission({
        key: offlineAdmissionKey,
        status: "not-applicable",
      });
      return;
    }
    setOfflineAdmission({ key: offlineAdmissionKey, status: "checking" });
    void (async () => {
      if (!(await hasAudiobookDownloadBinding(ownerScope))) return false;
      const records = await listAudiobookDownloads(ownerScope);
      return route.bookId
        ? records.some((record) => record.parentId === route.bookId)
        : records.length > 0;
    })()
      .then((allowed) => {
        if (!cancelled) {
          setOfflineAdmission({
            key: offlineAdmissionKey,
            status: allowed ? "allowed" : "denied",
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOfflineAdmission({ key: offlineAdmissionKey, status: "denied" });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    isAuthenticated,
    loading,
    location.pathname,
    offlineAdmissionKey,
    ownerScope,
  ]);

  // Show loading spinner while checking auth or account-bound local admission.
  if (loading || desktopRuntime.loading || checkingOfflineAdmission) {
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

  if (user?.email_verification_required && user.is_verified !== true) {
    // Stay on the intended route; success resumes it without a duplicate action.
    return <EmailVerificationGate />;
  }

  if (
    !isAuthenticated &&
    !hasRetainedLocalAccess &&
    effectiveOfflineAdmission !== "allowed"
  ) {
    return (
      <Navigate
        to="/login"
        replace
        state={
          desktopRuntime.isDesktop && auth.explicitlySignedOut
            ? undefined
            : {
                returnTo: `${location.pathname}${location.search}${location.hash}`,
                reauthenticate:
                  authService.getReauthenticationEpisode() !== null,
              }
        }
      />
    );
  }

  return children;
}
