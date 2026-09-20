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
} from "@lumoralingo/api";
import { createCacheScope } from "@lumoralingo/shared/client-cache";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import type { ReactNode } from "react";
import {
  getCurrentUser,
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

interface AuthUser {
  id?: number | string;
  email?: string;
  username?: string | null;
  avatar_url?: string | null;
  localProfileId?: string;
  isLocalProfile?: boolean;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  error: MessageDescriptor | null;
  isAuthenticated: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  revalidateUserProfile: () => Promise<void>;
  setUser: (user: AuthUser | null) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const getActiveAuthScope = () => ({
  accountId: readAccountRegistry().activeAccountId,
  backendBaseUrl: getAuthBaseUrl(),
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const desktopRuntime = useDesktopRuntime();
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
  } | null>(null);
  const sessionRef = useRef(session);
  const user = session?.scope === activeScope ? session.user : null;
  const [leaseExpiresAt, setLeaseExpiresAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [storedAuthRevision, setStoredAuthRevision] = useState(0);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const remoteBootstrapCompleted = useRef(false);
  const userStateVersionRef = useRef(0);
  const publishUser = useCallback(
    (nextUser: AuthUser | null, verifiedAt = Date.now()) => {
      userStateVersionRef.current += 1;
      const scope = getAuthSessionScope();
      getWebClientCache().setScope(nextUser ? scope : null);
      if (nextUser) {
        void restoreAudiobookDownloadOwnerAdmission(scope);
      }
      sessionRef.current = nextUser ? { user: nextUser, scope } : null;
      setSession(sessionRef.current);
      setLeaseExpiresAt(
        nextUser && !nextUser.isLocalProfile
          ? verifiedAt + CACHED_SESSION_LEASE_MS
          : null,
      );
    },
    [],
  );
  const setUser = useCallback(
    (nextUser: AuthUser | null) => publishUser(nextUser),
    [publishUser],
  );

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
        }
        const userData = await getCurrentUser();
        if (!current()) {
          return;
        }
        setUser(userData as AuthUser | null);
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
    boundLocalScope,
    localScope,
    publishUser,
    setUser,
  ]);

  const revalidateUserProfile = useCallback(async (): Promise<void> => {
    if (desktopRuntime.loading) {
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
      const nextUser = await getCurrentUser();
      if (userStateVersionRef.current !== requestVersion) {
        return;
      }

      const currentScope = getActiveAuthScope();
      if (
        currentScope.accountId !== requestScope.accountId ||
        currentScope.backendBaseUrl !== requestScope.backendBaseUrl
      ) {
        return;
      }

      setUser(nextUser);
      setError(nextUser ? null : describeMessage("auth:session.expired"));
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
    setUser,
  ]);

  // Listen for session expiration events from axios client
  useEffect(() => {
    let storageVersion = 0;
    let storageTimer: number | undefined;
    let disposed = false;
    const handleSessionExpired = () => {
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
      // Account creation and its access/expiry/refresh token writes are separate
      // storage events. Coalesce the burst, then re-run bounded admission if a
      // previously anonymous tab now has a token in the same account scope.
      storageTimer = window.setTimeout(() => {
        storageTimer = undefined;
        const current = () =>
          !disposed &&
          version === storageVersion &&
          scope === getAuthSessionScope();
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
  }, [localScope, setUser]);

  useEffect(() => {
    if (leaseExpiresAt === null) return;
    const timer = window.setTimeout(
      () => {
        setUser(null);
        void revalidateUserProfile();
      },
      Math.max(0, leaseExpiresAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [leaseExpiresAt, revalidateUserProfile, setUser]);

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
        await apiLogin(email, password);
        const userData = await getCurrentUser();
        setUser(userData as AuthUser | null);
      } catch (err: unknown) {
        reportWebActionFailure(err, { operation: "auth.login" });
        setError(describeMessage("auth:session.signInFailed"));
        throw err;
      }
    },
    [setUser],
  );

  const logout = useCallback(async () => {
    retireActiveWebAudioOwner();
    const scope = getWebClientCache().getScope();
    await revokeAudiobookDownloadOwnerAdmission(getAuthSessionScope());
    setUser(null);
    if (scope) void getWebClientCache().invalidateScope(scope);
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
  }, [desktopRuntime.desktopRuntimeMode, desktopRuntime.isDesktop, setUser]);

  const value = {
    user,
    loading,
    error,
    isAuthenticated: !!user,
    login,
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
