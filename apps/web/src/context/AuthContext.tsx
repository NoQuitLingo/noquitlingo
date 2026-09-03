/**
 * Authentication Context - Provides user authentication state
 */
import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from "react";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import type { ReactNode } from "react";
import {
  getCurrentUser,
  getAuthBaseUrl,
  logout as apiLogout,
  login as apiLogin,
} from "../api/auth";
import { readAccountRegistry } from "../auth/accountProfiles";
import { useDesktopRuntime } from "./DesktopRuntimeContext";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../utils/actionFailureReporting";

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
  const [user, setUserState] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const userStateVersionRef = useRef(0);
  const setUser = useCallback((nextUser: AuthUser | null) => {
    userStateVersionRef.current += 1;
    setUserState(nextUser);
  }, []);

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

      setLoading(true);
      try {
        const userData = await getCurrentUser();
        if (cancelled) {
          return;
        }
        setUser(userData as AuthUser | null);
      } catch (err: unknown) {
        if (cancelled) {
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
      if (!nextUser || userStateVersionRef.current !== requestVersion) {
        return;
      }

      const currentScope = getActiveAuthScope();
      if (
        currentScope.accountId !== requestScope.accountId ||
        currentScope.backendBaseUrl !== requestScope.backendBaseUrl
      ) {
        return;
      }

      setUserState(nextUser);
      setError(null);
    } catch (err: unknown) {
      reportWebActionFailure(err, {
        operation: "auth.profile.revalidate",
        severity: "warning",
      });
    }
  }, [
    desktopRuntime.desktopRuntimeMode,
    desktopRuntime.isDesktop,
    desktopRuntime.loading,
  ]);

  // Listen for session expiration events from axios client
  useEffect(() => {
    const handleSessionExpired = () => {
      setUser(null);
      setError(describeMessage("auth:session.expired"));
    };

    window.addEventListener("auth:session-expired", handleSessionExpired);
    return () => {
      window.removeEventListener("auth:session-expired", handleSessionExpired);
    };
  }, [setUser]);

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
    if (
      desktopRuntime.isDesktop &&
      desktopRuntime.desktopRuntimeMode === "local-only"
    ) {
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
    } finally {
      setUser(null);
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
