import { useEffect, useRef, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ApiError, AuthRuntimeChangedError } from "@lumoralingo/api";
import { message, type MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  getSignInErrorFeedback,
  type AccountRegistry,
  type LoginAccountAttempt,
  validateBackendOriginInput,
} from "@lumoralingo/shared";
import { useAuthStore, useSettingsStore } from "@lumoralingo/store";

import {
  dismissNativeNotice,
  showNativeNotice,
} from "../../src/components/ui/nativeNotice";
import { LoginSurface } from "../../src/features/auth/LoginSurface";
import {
  activateMobileAccountById,
  beginMobileLoginAccountAttempt,
  detectExpoApiBaseUrl,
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
import { reportMobileActionFailure } from "../../src/utils/mobileActionFailure";

type LoginScreenProps = {
  forcedMode?: "add-account";
};

const OFFICIAL_SERVICE_ORIGIN = "https://app.lumoralingo.com";
const MAESTRO_E2E_LOGIN_PARAM = "dev-admin";
const MAESTRO_E2E_CREDENTIALS = {
  email: "admin@test.com",
  password: "111admin@test.com",
} as const;

class SignInConfigurationError extends Error {
  constructor(readonly messageId: MessageKey) {
    super(messageId);
  }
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
  const { formatMessage, t } = useI18n();
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signInNoticeId = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      if (signInNoticeId.current !== undefined)
        dismissNativeNotice(signInNoticeId.current);
    },
    [],
  );
  const [connectionError, setConnectionError] = useState<string | null>(null);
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
    returnTo?: string | string[];
    maestroLogin?: string | string[];
  }>();
  const routeMode = forcedMode ?? params.mode;
  const isAddAccountMode = routeMode === "add-account";
  const isReauthenticationMode = routeMode === "reauthenticate";
  const [email, setEmail] = useState(() =>
    isReauthenticationMode ? (useAuthStore.getState().user?.email ?? "") : "",
  );
  const [reauthenticationScope] = useState(() =>
    isReauthenticationMode ? useAuthStore.getState().sessionScope : null,
  );

  const login = useAuthStore((state) => state.login);
  const reauthenticate = useAuthStore((state) => state.reauthenticate);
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
    if (isReauthenticationMode) return;
    let cancelled = false;

    void (async () => {
      try {
        const registry = await readMobileAccountRegistry();
        if (!cancelled) {
          setSavedAccountRegistry(registry);
        }
      } catch (registryError) {
        if (!cancelled) {
          reportMobileActionFailure(registryError, {
            operation: "auth.saved_accounts.load",
            severity: "warning",
          });
          setSavedAccountRegistry(null);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isReauthenticationMode]);

  useEffect(() => {
    if (!shouldPrefillMaestroE2eLogin(params.maestroLogin)) {
      return;
    }

    setEmail(MAESTRO_E2E_CREDENTIALS.email);
    setPassword(MAESTRO_E2E_CREDENTIALS.password);
    // Test credentials must use the dev backend, not the official service.
    if (!useSettingsStore.getState().backendOverrideEnabled) {
      setBackendBaseUrl(detectExpoApiBaseUrl());
      setBackendOverrideEnabled(true);
    }
  }, [params.maestroLogin, setBackendBaseUrl, setBackendOverrideEnabled]);

  const resolveTargetBackendOrigin = () => {
    if (!backendOverrideEnabled) {
      // The active runtime may still belong to a saved self-hosted account.
      return OFFICIAL_SERVICE_ORIGIN;
    }

    const validation = validateBackendOriginInput(backendBaseUrl);
    if ("reason" in validation) {
      throw new SignInConfigurationError(
        validation.reason === "empty"
          ? "auth:login.errors.serverAddressMissing"
          : "auth:login.errors.serverAddressInvalid",
      );
    }
    return validation.origin;
  };

  const handleLogin = async () => {
    if (!email || !password || loading) return;

    if (signInNoticeId.current !== undefined) {
      dismissNativeNotice(signInNoticeId.current);
      signInNoticeId.current = undefined;
    }
    setLoading(true);
    setError(null);
    setConnectionError(null);
    setSavedAccountError(null);

    let loginAttempt: LoginAccountAttempt | null = null;
    try {
      if (isReauthenticationMode) {
        if (!reauthenticationScope) throw new AuthRuntimeChangedError();
        await reauthenticate(password, reauthenticationScope);
        void syncMobilePreferencesOnce().catch((preferenceError) => {
          reportMobileActionFailure(preferenceError, {
            operation: "auth.reauthenticate.preferences",
            severity: "warning",
          });
        });
      } else {
        const targetBackendOrigin = resolveTargetBackendOrigin();
        loginAttempt = await beginMobileLoginAccountAttempt({
          email: email.trim(),
          backendBaseUrl: targetBackendOrigin,
        });

        setBackendOverrideEnabled(backendOverrideEnabled);
        setBackendBaseUrl(backendBaseUrl.trim());

        await login(email, password);
        await syncMobilePreferencesOnce();
      }
      invalidateAuthenticatedSseHeader();
      void warmAuthenticatedSseHeader();
      const successRedirect = getMobileLoginSuccessRedirect({
        mode: routeMode,
        returnTo: params.returnTo,
      });
      if (successRedirect) {
        if (isReauthenticationMode) router.dismissTo(successRedirect as never);
        else router.replace(successRedirect as never);
      }
    } catch (caughtError: unknown) {
      if (loginAttempt) {
        try {
          await rollbackMobileLoginAccountAttempt(loginAttempt);
        } catch (rollbackError) {
          reportMobileActionFailure(rollbackError, {
            operation: "auth.login.rollback",
            severity: "warning",
          });
        }
      }
      if (caughtError instanceof AuthRuntimeChangedError) return;
      if (caughtError instanceof SignInConfigurationError) {
        setConnectionError(t(caughtError.messageId));
        setAdvancedOptionsOpen(true);
      } else {
        const serverUnavailable =
          caughtError instanceof ApiError && caughtError.isServerError();
        const feedback = getSignInErrorFeedback(caughtError);
        if (!serverUnavailable && feedback.kind === "credentials") {
          setError(formatMessage(feedback.messageDescriptor));
        } else {
          signInNoticeId.current = showNativeNotice({
            message: serverUnavailable
              ? message("auth:login.errors.serviceUnavailable")
              : feedback.messageDescriptor,
            tone: "warning",
            placement: "top",
            dedupeKey: "auth.sign-in.failed",
          });
        }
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
    } catch (accountError) {
      reportMobileActionFailure(accountError, {
        operation: "auth.saved_account.activate",
      });
      try {
        await refreshSavedAccounts();
      } catch (refreshError) {
        reportMobileActionFailure(refreshError, {
          operation: "auth.saved_accounts.refresh_after_failure",
          severity: "warning",
        });
      }
      setSavedAccountError(t("auth:login.errors.savedSessionUnavailable"));
    } finally {
      setSwitchingAccountId(null);
    }
  };

  const savedAccounts = savedAccountRegistry?.accounts ?? [];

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
        mode: isReauthenticationMode
          ? "reauthenticate"
          : isAddAccountMode
            ? "add-account"
            : "normal",
        password,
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
        },
        changePassword: (value) => {
          setPassword(value);
          setError(null);
        },
        closeAdvanced: () => {
          setAdvancedOptionsOpen(false);
          setSavedAccountError(null);
        },
        openAccountManager: () => {
          if (isReauthenticationMode) {
            router.dismissTo(
              getMobileLoginSuccessRedirect({
                mode: routeMode,
                returnTo: params.returnTo,
              }) as never,
            );
          } else router.replace(mobileRoutes.tabSettings() as never);
        },
        openAdvanced: () => setAdvancedOptionsOpen(true),
        openRegistration: () =>
          router.push(
            (isAddAccountMode
              ? mobileRoutes.authAddAccountRegister()
              : mobileRoutes.authRegister()) as never,
          ),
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
