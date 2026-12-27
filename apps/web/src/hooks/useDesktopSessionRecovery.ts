import { useCallback } from "react";
import { authService } from "@noquitlingo/api";
import { useReauthenticationEpisode } from "@noquitlingo/shared";
import { useLocation, useNavigate } from "react-router-dom";
import { getAuthSessionScope } from "../api/auth";
import { useAuth } from "../context/AuthContext";
import { useOptionalDesktopRuntime } from "../context/DesktopRuntimeContext";

export function useDesktopSessionRecovery() {
  const { user, hasRetainedLocalAccess, recoveryPending } = useAuth();
  const runtime = useOptionalDesktopRuntime();
  const episode = useReauthenticationEpisode();
  const location = useLocation();
  const navigate = useNavigate();
  const scope = getAuthSessionScope();
  const eligible = Boolean(
    runtime?.isDesktop &&
    (runtime.desktopRuntimeMode === "cloud" ||
      runtime.desktopRuntimeMode === "self-hosted") &&
    hasRetainedLocalAccess &&
    user?.email &&
    user.id != null,
  );
  const available = eligible && episode !== null && scope !== null;
  const requestedEpisode: unknown = location.state?.desktopRecoveryEpisode;
  const target =
    eligible &&
    location.pathname === "/login" &&
    !location.search &&
    scope !== null &&
    location.state?.desktopRecoveryScope === scope &&
    typeof requestedEpisode === "number" &&
    (requestedEpisode === episode ||
      (recoveryPending?.episode === requestedEpisode &&
        recoveryPending.isCurrent()))
      ? {
          scope,
          episode: requestedEpisode,
          email: user?.email ?? "",
          subject: String(user?.id),
          provider: user?.passwordless_provider ?? null,
        }
      : null;

  const openRecovery = useCallback(() => {
    if (
      !available ||
      authService.getReauthenticationEpisode() !== episode ||
      getAuthSessionScope() !== scope
    )
      return;
    navigate("/login", {
      state: {
        reauthenticate: true,
        desktopRecoveryEpisode: episode,
        desktopRecoveryScope: scope,
        returnTo: `${location.pathname}${location.search}${location.hash}`,
      },
    });
  }, [available, episode, location, navigate, scope]);

  return { available, episode, openRecovery, target };
}
