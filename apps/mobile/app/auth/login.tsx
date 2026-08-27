import { useEffect, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  type AccountRegistry,
  type LoginAccountAttempt,
  validateBackendOriginInput,
} from "@lumoralingo/shared";
import { useAuthStore, useSettingsStore } from "@lumoralingo/store";

import { LoginSurface } from "../../src/features/auth/LoginSurface";
import {
  activateMobileAccountById,
  beginMobileLoginAccountAttempt,
  getApiBaseUrl,
  initializeAuthRuntimeFromStorage,
  readMobileAccountRegistry,
  rollbackMobileLoginAccountAttempt,
  syncMobilePreferencesOnce,
} from "../../src/lib/platform-init";
import {
  invalidateAuthenticatedSseHeader,
  warmAuthenticatedSseHeader,
} from "../../src/lib/sseAuthCache";
import { getMobileLoginSuccessRedirect } from "../../src/navigation/authGuard";
import { mobileRoutes } from "../../src/navigation/routes";

type LoginScreenProps = {
  forcedMode?: "add-account";
};

const MAESTRO_E2E_LOGIN_PARAM = "dev-admin";
const MAESTRO_E2E_CREDENTIALS = {
  email: "admin@test.com",
  password: "111admin@test.com",
} as const;

class SignInConfigurationError extends Error {}

function isCredentialLoginError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  return /invalid (?:email or password|credentials)|incorrect (?:email or password|credentials)|unauthorized/i.test(
    error.message,
  );
}

function isDevRuntime(): boolean {
  return Boolean((globalThis as { __DEV__?: boolean }).__DEV__);
}

function getSingleParamValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function shouldPrefillMaestroE2eLogin(
  value: string | string[] | undefined,
): boolean {
  return (
    isDevRuntime() && getSingleParamValue(value) === MAESTRO_E2E_LOGIN_PARAM
  );
}

export function LoginScreen({ forcedMode }: LoginScreenProps = {}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [reviewOptionsForError, setReviewOptionsForError] = useState(false);
  const [savedAccountRegistry, setSavedAccountRegistry] =
    useState<AccountRegistry | null>(null);
  const [switchingAccountId, setSwitchingAccountId] = useState<string | null>(
    null,
  );
  const [savedAccountError, setSavedAccountError] = useState<string | null>(
    null,
  );
  const [advancedOptionsOpen, setAdvancedOptionsOpen] = useState(false);

  const params = useLocalSearchParams<{
    mode?: string;
    maestroLogin?: string | string[];
  }>();
  const routeMode = forcedMode ?? params.mode;
  const isAddAccountMode = routeMode === "add-account";

  const login = useAuthStore((state) => state.login);
  const refreshUser = useAuthStore((state) => state.refreshUser);
  const backendOverrideEnabled = useSettingsStore(
    (state) => state.backendOverrideEnabled,
  );
  const backendBaseUrl = useSettingsStore((state) => state.backendBaseUrl);
  const setBackendOverrideEnabled = useSettingsStore(
    (state) => state.setBackendOverrideEnabled,
  );
  const setBackendBaseUrl = useSettingsStore(
    (state) => state.setBackendBaseUrl,
  );
  const router = useRouter();

  const refreshSavedAccounts = async () => {
    const registry = await readMobileAccountRegistry();
    setSavedAccountRegistry(registry);
  };

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const registry = await readMobileAccountRegistry();
        if (!cancelled) {
          setSavedAccountRegistry(registry);
        }
      } catch {
        if (!cancelled) {
          setSavedAccountRegistry(null);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!shouldPrefillMaestroE2eLogin(params.maestroLogin)) {
      return;
    }

    setEmail(MAESTRO_E2E_CREDENTIALS.email);
    setPassword(MAESTRO_E2E_CREDENTIALS.password);
  }, [params.maestroLogin]);

  const resolveTargetBackendOrigin = async () => {
    if (backendOverrideEnabled) {
      const validation = validateBackendOriginInput(backendBaseUrl);
      if ("reason" in validation) {
        throw new SignInConfigurationError(
          validation.reason === "empty"
            ? "Enter the URL for your self-hosted server."
            : "Enter an origin such as https://learn.example.com — without /api.",
        );
      }
      return validation.origin;
    }

    if (!getApiBaseUrl()) {
      await initializeAuthRuntimeFromStorage();
    }

    const resolved = getApiBaseUrl().trim();
    if (!resolved) {
      throw new SignInConfigurationError(
        "The default sign-in service is unavailable.",
      );
    }
    return resolved;
  };

  const handleLogin = async () => {
    if (!email || !password) return;

    setLoading(true);
    setError(null);
    setReviewOptionsForError(false);
    setConnectionError(null);
    setSavedAccountError(null);

    let loginAttempt: LoginAccountAttempt | null = null;
    try {
      const targetBackendOrigin = await resolveTargetBackendOrigin();
      loginAttempt = await beginMobileLoginAccountAttempt({
        email: email.trim(),
        backendBaseUrl: targetBackendOrigin,
      });

      setBackendOverrideEnabled(backendOverrideEnabled);
      setBackendBaseUrl(backendBaseUrl.trim());

      await login(email, password);
      await syncMobilePreferencesOnce();
      invalidateAuthenticatedSseHeader();
      void warmAuthenticatedSseHeader();
      const successRedirect = getMobileLoginSuccessRedirect({
        mode: routeMode,
      });
      if (successRedirect) {
        router.replace(successRedirect as never);
      }
    } catch (caughtError: unknown) {
      if (loginAttempt) {
        await rollbackMobileLoginAccountAttempt(loginAttempt);
      }
      if (caughtError instanceof SignInConfigurationError) {
        setConnectionError(caughtError.message);
        setAdvancedOptionsOpen(true);
      } else if (isCredentialLoginError(caughtError)) {
        setError("Email or password is incorrect.");
      } else {
        setError("Unable to sign in. Check your connection and try again.");
        setReviewOptionsForError(true);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleUseSavedAccount = async (accountId: string) => {
    if (loading || switchingAccountId) {
      return;
    }

    setError(null);
    setConnectionError(null);
    setSavedAccountError(null);
    setSwitchingAccountId(accountId);
    try {
      await activateMobileAccountById(accountId);
      await refreshUser();
      router.replace(mobileRoutes.tabHome() as never);
    } catch {
      await refreshSavedAccounts();
      setSavedAccountError(
        "This saved session could not be used. Sign in again to continue.",
      );
    } finally {
      setSwitchingAccountId(null);
    }
  };

  const savedAccounts =
    savedAccountRegistry?.accounts.filter((account) =>
      Boolean(savedAccountRegistry.tokensByAccountId[account.id]?.accessToken),
    ) ?? [];

  return (
    <LoginSurface
      state={{
        activeSavedAccountId: savedAccountRegistry?.activeAccountId ?? null,
        advancedOpen: advancedOptionsOpen,
        backendBaseUrl,
        backendOverrideEnabled,
        connectionError,
        email,
        error,
        loading,
        mode: isAddAccountMode ? "add-account" : "normal",
        password,
        reviewOptionsForError,
        savedAccounts,
        savedAccountError,
        switchingAccountId,
      }}
      actions={{
        changeBackendBaseUrl: (value) => {
          setConnectionError(null);
          setBackendBaseUrl(value);
        },
        changeEmail: (value) => {
          setEmail(value);
          setError(null);
          setReviewOptionsForError(false);
        },
        changePassword: (value) => {
          setPassword(value);
          setError(null);
          setReviewOptionsForError(false);
        },
        closeAdvanced: () => {
          setAdvancedOptionsOpen(false);
          setSavedAccountError(null);
        },
        openAccountManager: () =>
          router.replace(mobileRoutes.tabSettings() as never),
        openAdvanced: () => setAdvancedOptionsOpen(true),
        openRegistration: () =>
          router.push(mobileRoutes.authRegister() as never),
        selectBackendMode: (custom) => {
          setConnectionError(null);
          setBackendOverrideEnabled(custom);
        },
        submit: () => void handleLogin(),
        useSavedAccount: (accountId) => void handleUseSavedAccount(accountId),
      }}
    />
  );
}

export default LoginScreen;
