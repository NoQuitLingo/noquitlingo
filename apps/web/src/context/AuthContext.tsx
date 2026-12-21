/**
 * Authentication Context - Provides user authentication state
 */
import {
  createContext,
  useContext,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  CACHED_SESSION_LEASE_MS,
  AuthRuntimeChangedError,
  AuthSessionExpiredError,
  authService,
  type ProviderSession,
  type SocialProvider,
  type VerifiedUserAdmission,
} from "@lumoralingo/api";
import { createCacheScope } from "@lumoralingo/shared/client-cache";
import {
  adoptProfileCapabilities,
  setVerificationOnlyClientScope,
} from "@lumoralingo/shared/client-policy";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import type { ReactNode } from "react";
import {
  getCurrentUserWithAdmission,
  getAuthBaseUrl,
  getCachedCurrentUser,
  getAuthSessionScope,
  bindDesktopLocalAuthProfile,
  subscribeAuthSessionScope,
  subscribeAccessToken,
  initializeAuthBaseUrlFromStorage,
  getAccessToken,
  logout as apiLogout,
  login as apiLogin,
} from "../api/auth";
import { readAccountRegistry } from "../auth/accountProfiles";
import { getWebClientCache } from "../lib/webClientCache";
import { useDesktopRuntime } from "./DesktopRuntimeContext";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../utils/actionFailureReporting";
import {
  restoreAudiobookDownloadOwnerAdmission,
  revokeAudiobookDownloadOwnerAdmission,
} from "../utils/audiobookDownloads";
import { retireActiveWebAudioOwner } from "../services/WebAudioOwnership";
import { isWebsiteAuthBackend } from "../utils/runtimeOrigin";

interface AuthUser {
  id?: number | string;
  email?: string;
  username?: string | null;
  avatar_url?: string | null;
  localProfileId?: string;
  isLocalProfile?: boolean;
  is_verified?: boolean;
  email_verification_required?: boolean;
  passwordless_provider?: SocialProvider | null;
}

interface RemoteSessionAdmission {
  isCurrent(): boolean;
  subscribeRetirement(listener: () => void): () => void;
}

/** Verified response authority, not a cached display lease or a fresh generation. */
function createRemoteSessionAdmission(guard: () => boolean) {
  let active = true;
  const listeners = new Set<() => void>();
  return {
    isCurrent: () => active && guard(),
    subscribeRetirement(listener: () => void) {
      if (!active) listener();
      else listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    retire() {
      active = false;
      for (const listener of listeners) {
        try {
          listener();
        } catch {
          /* Optional consumers cannot block logout. */
        }
      }
      listeners.clear();
    },
  };
}

type OwnedRemoteAdmission = ReturnType<typeof createRemoteSessionAdmission>;

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  error: MessageDescriptor | null;
  isAuthenticated: boolean;
  hasRetainedLocalAccess: boolean;
  explicitlySignedOut: boolean;
  recoveryPending: { episode: number; isCurrent(): boolean } | null;
  remoteAdmission: RemoteSessionAdmission | null;
  restoreRetainedLocalAccess: () => Promise<boolean>;
  login: (email: string, password: string) => Promise<void>;
  reauthenticate: (
    credential: string | ProviderSession,
    scope: string,
    episode: number,
  ) => Promise<void>;
  loginWithProvider: (session: ProviderSession) => Promise<void>;
  logout: () => Promise<void>;
  revalidateUserProfile: () => Promise<void>;
  setUser: (user: AuthUser | null) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const getActiveAuthScope = () => ({
  accountId: readAccountRegistry().activeAccountId,
  backendBaseUrl: getAuthBaseUrl(),
});

export function AuthProvider({
  children,
  sameOriginOnly = false,
}: {
  children: ReactNode;
  sameOriginOnly?: boolean;
}) {
  const desktopRuntime = useDesktopRuntime();
  const canUseRemoteAuth = useCallback(
    () => !sameOriginOnly || isWebsiteAuthBackend(getAuthBaseUrl()),
    [sameOriginOnly],
  );
  const runtimeScope = useSyncExternalStore(
    subscribeAuthSessionScope,
    getAuthSessionScope,
    () => null,
  );
  // A sidecar port may change on restart; the installed local profile is its identity.
  const localScope =
    desktopRuntime.isDesktop &&
    desktopRuntime.desktopRuntimeMode === "local-only" &&
    desktopRuntime.localProfile
      ? createCacheScope(
          "http://desktop.local",
          `local:${desktopRuntime.localProfile.localProfileId}`,
        )
      : null;
  const localRuntimeSelected =
    desktopRuntime.isDesktop &&
    desktopRuntime.desktopRuntimeMode === "local-only";
  const [boundLocalScope, setBoundLocalScope] = useState<string | null>(null);
  const authCheckScope = localRuntimeSelected ? localScope : runtimeScope;
  const activeScope =
    desktopRuntime.loading ||
    (desktopRuntime.isDesktop && desktopRuntime.desktopRuntimeMode === "unset")
      ? null
      : localRuntimeSelected
        ? boundLocalScope === localScope && runtimeScope === localScope
          ? localScope
          : null
        : runtimeScope;
  const [session, setSession] = useState<{
    user: AuthUser;
    scope: string | null;
    retained: boolean;
    remoteAdmission: OwnedRemoteAdmission | null;
  } | null>(null);
  const sessionRef = useRef(session);
  const remoteAdmissionRef = useRef<OwnedRemoteAdmission | null>(null);
  const logoutPendingRef = useRef(false);
  const user = session?.scope === activeScope ? session.user : null;
  const [leaseExpiresAt, setLeaseExpiresAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [storedAuthRevision, setStoredAuthRevision] = useState(0);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [explicitlySignedOut, setExplicitlySignedOut] = useState(false);
  const [recoveryPending, setRecoveryPending] =
    useState<AuthContextValue["recoveryPending"]>(null);
  const remoteBootstrapCompleted = useRef(false);
  const userStateVersionRef = useRef(0);
  const publishUser = useCallback(
    (
      nextUser: AuthUser | null,
      verifiedAt = Date.now(),
      retained = false,
      admission: OwnedRemoteAdmission | null = null,
    ) => {
      const remoteAdmission =
        nextUser && !nextUser.isLocalProfile && !retained ? admission : null;
      if (remoteAdmissionRef.current !== remoteAdmission)
        remoteAdmissionRef.current?.retire();
      remoteAdmissionRef.current = remoteAdmission;
      userStateVersionRef.current += 1;
      if (nextUser) setExplicitlySignedOut(false);
      const scope = getAuthSessionScope();
      // The verification gate needs a signed-in user, but admitting the
      // learning cache here also starts background reads before Home mounts.
      const canUseLearning =
        nextUser !== null &&
        (!nextUser.email_verification_required ||
          nextUser.is_verified === true);
      getWebClientCache().setScope(canUseLearning ? scope : null);
      setVerificationOnlyClientScope(
        nextUser && !canUseLearning && !retained ? scope : null,
      );
      if (canUseLearning) {
        void restoreAudiobookDownloadOwnerAdmission(scope);
      }
      sessionRef.current = nextUser
        ? { user: nextUser, scope, retained, remoteAdmission }
        : null;
      setSession(sessionRef.current);
      setLeaseExpiresAt(
        nextUser && !nextUser.isLocalProfile && !retained
          ? verifiedAt + CACHED_SESSION_LEASE_MS
          : null,
      );
    },
    [],
  );
  const setUser = useCallback(
    (nextUser: AuthUser | null) => {
      const previous = sessionRef.current;
      // Profile edits may preserve existing authority, but cannot mint it.
      const admission =
        nextUser &&
        previous?.scope === getAuthSessionScope() &&
        String(previous.user.id) === String(nextUser.id) &&
        previous.remoteAdmission?.isCurrent()
          ? previous.remoteAdmission
          : null;
      publishUser(nextUser, Date.now(), false, admission);
    },
    [publishUser],
  );
  const publishVerifiedUser = useCallback(
    (admission: VerifiedUserAdmission) => {
      if (logoutPendingRef.current || !admission.isCurrent()) return;
      const previous = sessionRef.current;
      const existing =
        admission.user &&
        previous?.scope === getAuthSessionScope() &&
        String(previous.user.id) === String(admission.user.id) &&
        previous.remoteAdmission?.isCurrent()
          ? previous.remoteAdmission
          : null;
      // Routine /me refresh does not retire the same admitted owner's attempts.
      publishUser(
        admission.user,
        Date.now(),
        false,
        admission.user
          ? (existing ?? createRemoteSessionAdmission(admission.isCurrent))
          : null,
      );
      if (admission.capabilities) adoptProfileCapabilities(admission);
    },
    [publishUser],
  );

  const restoreRetained = useCallback(async () => {
    if (!desktopRuntime.isDesktop) return false;
    const version = userStateVersionRef.current;
    const isCurrent = authService.captureRuntimeGuard();
    const retained = await authService.getRetainedCurrentUser();
    if (!isCurrent() || !retained) return false;
    // Scope bootstrap may clear or admit this same user while the menu awaits
    // the retained binding. That publication is not an account retirement.
    const published = sessionRef.current;
    if (version !== userStateVersionRef.current && published) {
      return (
        published.scope === retained.scope &&
        String(published.user.id) === retained.subject
      );
    }
    publishUser(retained.user, retained.verifiedAt, true);
    return true;
  }, [desktopRuntime.isDesktop, publishUser]);

  useLayoutEffect(() => {
    authService.setRetainedLocalAccessEnabled(desktopRuntime.isDesktop);
  }, [desktopRuntime.isDesktop]);

  const localProfileId = desktopRuntime.localProfile?.localProfileId;
  useLayoutEffect(() => {
    let cancelled = false;
    const ownsLocalRuntime =
      desktopRuntime.isDesktop &&
      (desktopRuntime.loading ||
        desktopRuntime.desktopRuntimeMode === "unset" ||
        localRuntimeSelected);
    setBoundLocalScope(null);
    const profileId = ownsLocalRuntime
      ? !desktopRuntime.loading && localRuntimeSelected
        ? (localProfileId ?? null)
        : null
      : undefined;
    void bindDesktopLocalAuthProfile(profileId)
      .then(() => {
        if (!cancelled && profileId) setBoundLocalScope(getAuthSessionScope());
      })
      .catch((error: unknown) => {
        if (cancelled || error instanceof AuthRuntimeChangedError) return;
        setError(describeMessage("auth:session.checkUnavailableMessage"));
        setLoading(false);
        reportWebActionFailure(error, {
          operation: "auth.local-profile.bind",
          severity: "warning",
        });
      });
    return () => {
      cancelled = true;
      if (ownsLocalRuntime) void bindDesktopLocalAuthProfile(null);
    };
  }, [
    desktopRuntime.isDesktop,
    desktopRuntime.loading,
    desktopRuntime.desktopRuntimeMode,
    localRuntimeSelected,
    localProfileId,
  ]);

  // Check authentication on mount
  useEffect(() => {
    let cancelled = false;

    async function checkAuth() {
      if (desktopRuntime.loading) {
        setLoading(true);
        return;
      }

      if (desktopRuntime.isDesktop) {
        if (desktopRuntime.desktopRuntimeMode === "unset") {
          setUser(null);
          setError(null);
          setLoading(false);
          return;
        }

        if (desktopRuntime.desktopRuntimeMode === "local-only") {
          const profile = desktopRuntime.localProfile;
          if (profile && boundLocalScope !== localScope) {
            setLoading(true);
            return;
          }
          setUser(
            profile
              ? {
                  id: `local:${profile.localProfileId}`,
                  username: profile.displayName,
                  localProfileId: profile.localProfileId,
                  isLocalProfile: true,
                }
              : null,
          );
          setError(null);
          setLoading(false);
          return;
        }
      }

      // The auth-only entry must not refresh a saved session for another server.
      if (!canUseRemoteAuth()) {
        setUser(null);
        setError(null);
        remoteBootstrapCompleted.current = true;
        setLoading(false);
        return;
      }

      // An explicit successful account switch may publish before this effect runs.
      if (
        sessionRef.current &&
        sessionRef.current.scope === getAuthSessionScope() &&
        !sessionRef.current.user.isLocalProfile
      ) {
        remoteBootstrapCompleted.current = true;
        setLoading(false);
        return;
      }
      // Scope changes immediately hide the previous user, but must not reopen
      // PublicRoute's app-bootstrap gate and unmount a submitted login form.
      setLoading(!remoteBootstrapCompleted.current);
      setUser(null);
      setError(null);
      let requestVersion = userStateVersionRef.current;
      const requestScope = getAuthSessionScope();
      const current = () =>
        !cancelled &&
        canUseRemoteAuth() &&
        requestVersion === userStateVersionRef.current &&
        requestScope === getAuthSessionScope();
      try {
        const cached = await getCachedCurrentUser();
        if (!current()) return;
        if (cached) {
          publishUser(cached.user, cached.verifiedAt);
          requestVersion = userStateVersionRef.current;
          remoteBootstrapCompleted.current = true;
          setLoading(false);
        } else if (await restoreRetained()) {
          requestVersion = userStateVersionRef.current;
          remoteBootstrapCompleted.current = true;
          setLoading(false);
        }
        const admission = await getCurrentUserWithAdmission();
        if (!current() || !admission.isCurrent()) {
          return;
        }
        if (admission.user) publishVerifiedUser(admission);
        else if (!(await restoreRetained())) setUser(null);
        setError(null);
      } catch (err: unknown) {
        if (!current() || err instanceof AuthRuntimeChangedError) {
          return;
        }
        const feedback = resolveWebActionFailure(
          err,
          {
            titleDescriptor: describeMessage(
              "auth:session.checkUnavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "auth:session.checkUnavailableMessage",
            ),
          },
          { operation: "auth.session.check" },
        );
        setError(feedback.messageDescriptor);
      } finally {
        if (!cancelled) {
          remoteBootstrapCompleted.current = true;
          setLoading(false);
        }
      }
    }
    checkAuth();
    return () => {
      cancelled = true;
    };
  }, [
    desktopRuntime.desktopRuntimeMode,
    desktopRuntime.isDesktop,
    desktopRuntime.loading,
    desktopRuntime.localProfile,
    authCheckScope,
    storedAuthRevision,
    canUseRemoteAuth,
    boundLocalScope,
    localScope,
    publishUser,
    publishVerifiedUser,
    restoreRetained,
    setUser,
  ]);

  const revalidateUserProfile = useCallback(async (): Promise<void> => {
    if (
      logoutPendingRef.current ||
      desktopRuntime.loading ||
      !canUseRemoteAuth()
    ) {
      return;
    }
    if (
      desktopRuntime.isDesktop &&
      desktopRuntime.desktopRuntimeMode !== "cloud" &&
      desktopRuntime.desktopRuntimeMode !== "self-hosted"
    ) {
      return;
    }

    const requestVersion = userStateVersionRef.current + 1;
    userStateVersionRef.current = requestVersion;

    try {
      const requestScope = getActiveAuthScope();
      const admission = await getCurrentUserWithAdmission();
      const nextUser = admission.user;
      if (
        userStateVersionRef.current !== requestVersion ||
        !admission.isCurrent()
      ) {
        return;
      }

      const currentScope = getActiveAuthScope();
      if (
        currentScope.accountId !== requestScope.accountId ||
        currentScope.backendBaseUrl !== requestScope.backendBaseUrl
      ) {
        return;
      }

      if (nextUser) publishVerifiedUser(admission);
      else if (!(await restoreRetained())) setUser(null);
      setError(
        nextUser || sessionRef.current?.retained
          ? null
          : describeMessage("auth:session.expired"),
      );
    } catch (err: unknown) {
      if (
        userStateVersionRef.current !== requestVersion ||
        err instanceof AuthRuntimeChangedError
      )
        return;
      reportWebActionFailure(err, {
        operation: "auth.profile.revalidate",
        severity: "warning",
      });
    }
  }, [
    desktopRuntime.desktopRuntimeMode,
    desktopRuntime.isDesktop,
    desktopRuntime.loading,
    canUseRemoteAuth,
    restoreRetained,
    setUser,
    publishVerifiedUser,
  ]);

  // Listen for session expiration events from axios client
  useEffect(() => {
    let storageVersion = 0;
    let storageTimer: number | undefined;
    let disposed = false;
    const handleSessionExpired = () => {
      remoteAdmissionRef.current?.retire();
      if (
        desktopRuntime.isDesktop &&
        authService.getTokenClearReason() === "expired"
      ) {
        void restoreRetained();
        return;
      }
      storageVersion += 1;
      const scope = getWebClientCache().getScope();
      if (scope) void getWebClientCache().invalidateScope(scope);
      setUser(null);
      setError(describeMessage("auth:session.expired"));
    };

    window.addEventListener("auth:session-expired", handleSessionExpired);
    const unsubscribe = subscribeAccessToken((token) => {
      if (token === null && !localScope) handleSessionExpired();
    });
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== "auth_account_registry_v1" && event.key !== null)
        return;
      initializeAuthBaseUrlFromStorage();
      const scope = getAuthSessionScope();
      const version = ++storageVersion;
      if (storageTimer !== undefined) window.clearTimeout(storageTimer);
      if (!canUseRemoteAuth()) return;
      // Account creation and its access/expiry/refresh token writes are separate
      // storage events. Coalesce the burst, then re-run bounded admission if a
      // previously anonymous tab now has a token in the same account scope.
      storageTimer = window.setTimeout(() => {
        storageTimer = undefined;
        const current = () =>
          !disposed &&
          canUseRemoteAuth() &&
          version === storageVersion &&
          scope === getAuthSessionScope();
        if (!current()) return;
        void getAccessToken()
          .then((token) => {
            if (!current() || localScope) return;
            if (!token) handleSessionExpired();
            else if (sessionRef.current?.scope !== scope)
              setStoredAuthRevision((revision) => revision + 1);
          })
          .catch((error: unknown) => {
            if (current())
              reportWebActionFailure(error, {
                operation: "auth.storage.revalidate",
                severity: "warning",
              });
          });
      }, 0);
    };
    window.addEventListener("storage", handleStorage);
    return () => {
      disposed = true;
      if (storageTimer !== undefined) window.clearTimeout(storageTimer);
      unsubscribe();
      window.removeEventListener("auth:session-expired", handleSessionExpired);
      window.removeEventListener("storage", handleStorage);
    };
  }, [
    localScope,
    setUser,
    desktopRuntime.isDesktop,
    restoreRetained,
    canUseRemoteAuth,
  ]);

  useEffect(() => {
    if (leaseExpiresAt === null) return;
    const timer = window.setTimeout(
      () => {
        remoteAdmissionRef.current?.retire();
        void restoreRetained().then((retained) => {
          if (!retained) setUser(null);
          void revalidateUserProfile();
        });
      },
      Math.max(0, leaseExpiresAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [leaseExpiresAt, revalidateUserProfile, restoreRetained, setUser]);

  useEffect(() => {
    let lastAttemptAt = Date.now();
    const refresh = () => {
      if (
        document.visibilityState !== "visible" ||
        Date.now() - lastAttemptAt < 60_000
      )
        return;
      lastAttemptAt = Date.now();
      void revalidateUserProfile();
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [revalidateUserProfile]);

  const login = useCallback(
    async (email: string, password: string): Promise<void> => {
      setError(null);
      try {
        if (!canUseRemoteAuth()) throw new AuthRuntimeChangedError();
        await apiLogin(email, password);
        if (!canUseRemoteAuth()) throw new AuthRuntimeChangedError();
        const admission = await authService.getCurrentUserWithAdmission();
        if (!admission.isCurrent()) throw new AuthRuntimeChangedError();
        publishVerifiedUser(admission);
      } catch (err: unknown) {
        reportWebActionFailure(err, { operation: "auth.login" });
        setError(describeMessage("auth:session.signInFailed"));
        throw err;
      }
    },
    [publishVerifiedUser, canUseRemoteAuth],
  );

  const reauthenticate = useCallback(
    async (
      credential: string | ProviderSession,
      scope: string,
      episode: number,
    ) => {
      const retained = sessionRef.current;
      const providerSession = typeof credential !== "string";
      const desktopConnected =
        desktopRuntime.isDesktop &&
        (desktopRuntime.desktopRuntimeMode === "cloud" ||
          desktopRuntime.desktopRuntimeMode === "self-hosted");
      if (
        !desktopConnected ||
        !retained?.retained ||
        !retained.user.email ||
        retained.user.id == null ||
        Boolean(retained.user.passwordless_provider) !== providerSession ||
        (providerSession &&
          String(credential.user_id) !== String(retained.user.id)) ||
        retained.scope !== scope ||
        getAuthSessionScope() !== scope ||
        authService.getReauthenticationEpisode() !== episode
      ) {
        throw new AuthRuntimeChangedError();
      }

      // Renewal changes the credential guard, but must not retire the local
      // owner or activate another account, even if it has the same email.
      const isCurrent = authService.captureLocalAdmissionGuard();
      const pending = { episode, isCurrent };
      setRecoveryPending(pending);
      setError(null);
      const subject = String(retained.user.id);
      let installed = false;
      try {
        if (providerSession) await authService.loginWithProvider(credential);
        else
          await authService.reauthenticate(
            retained.user.email,
            credential,
            subject,
          );
        installed = true;
        if (!isCurrent()) throw new AuthRuntimeChangedError();
        const admission = await authService.getCurrentUserWithAdmission();
        if (
          !isCurrent() ||
          !admission.isCurrent() ||
          String(admission.user?.id) !== subject
        )
          throw new AuthRuntimeChangedError();
        publishVerifiedUser(admission);
      } catch (error) {
        if (
          installed &&
          isCurrent() &&
          authService.getTokenClearReason() === null
        )
          await authService.clearTokens("expired");
        reportWebActionFailure(error, {
          operation: "auth.desktop.reauthenticate",
        });
        throw error;
      } finally {
        setRecoveryPending((current) => (current === pending ? null : current));
      }
    },
    [
      desktopRuntime.desktopRuntimeMode,
      desktopRuntime.isDesktop,
      publishVerifiedUser,
    ],
  );

  const loginWithProvider = useCallback(
    async (session: ProviderSession) => {
      if (!canUseRemoteAuth()) throw new AuthRuntimeChangedError();
      await authService.loginWithProvider(session);
      if (!canUseRemoteAuth()) throw new AuthRuntimeChangedError();
      const admission = await authService.getCurrentUserWithAdmission();
      if (!admission.isCurrent()) throw new AuthRuntimeChangedError();
      if (admission.user?.id !== String(session.user_id))
        throw new AuthSessionExpiredError();
      publishVerifiedUser(admission);
    },
    [publishVerifiedUser, canUseRemoteAuth],
  );

  const logout = useCallback(async () => {
    if (logoutPendingRef.current || !canUseRemoteAuth()) return;
    logoutPendingRef.current = true;
    setExplicitlySignedOut(true);
    // Close optional consumers and pending imports before the first storage/IPC wait.
    remoteAdmissionRef.current?.retire();
    authService.invalidateRuntime();
    const logoutCurrent = authService.captureRuntimeGuard();
    try {
      retireActiveWebAudioOwner();
      const scope = getWebClientCache().getScope();
      const authScope = getAuthSessionScope();
      setUser(null);
      if (scope) void getWebClientCache().invalidateScope(scope);
      await revokeAudiobookDownloadOwnerAdmission(authScope);
      // Delayed teardown must not sign out a newly selected account.
      if (!logoutCurrent() || !canUseRemoteAuth()) return;
      if (
        desktopRuntime.isDesktop &&
        desktopRuntime.desktopRuntimeMode === "local-only"
      ) {
        await bindDesktopLocalAuthProfile(null);
        setUser(null);
        return;
      }
      try {
        await apiLogout();
      } catch (error) {
        reportWebActionFailure(error, {
          operation: "auth.logout.remote",
          severity: "warning",
        });
      }
    } finally {
      logoutPendingRef.current = false;
    }
  }, [
    desktopRuntime.desktopRuntimeMode,
    desktopRuntime.isDesktop,
    setUser,
    canUseRemoteAuth,
  ]);

  const value = {
    user,
    loading,
    error,
    isAuthenticated: !!user && !session?.retained,
    hasRetainedLocalAccess: !!user && session?.retained === true,
    explicitlySignedOut,
    recoveryPending,
    remoteAdmission: user ? (session?.remoteAdmission ?? null) : null,
    restoreRetainedLocalAccess: restoreRetained,
    login,
    reauthenticate,
    loginWithProvider,
    logout,
    revalidateUserProfile,
    setUser,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return context;
}
