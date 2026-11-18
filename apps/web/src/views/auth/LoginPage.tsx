import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  getSignInErrorFeedback,
  validateBackendOriginInput,
} from "@lumoralingo/shared";

import { AuthTopBar } from "../../components/layout/AuthTopBar";
import { getDesktopWindowControls } from "../../components/layout/desktopTitlebar";
import { useAuth } from "../../context/AuthContext";
import { useGlobalState } from "../../context/GlobalContext";
import {
  type BackendOverrideSettingsLike,
  activateAccountById,
  checkRegistrationStatus,
  getCurrentUser,
  initializeAuthBaseUrlFromSettings,
  initializeAuthBaseUrlFromStorage,
  persistStoredBackendOverrideSettings,
  readStoredBackendOverrideSettings,
} from "../../api/auth";
import { readAccountRegistry } from "../../auth/accountProfiles";
import { getRuntimeOrigin } from "../../utils/runtimeOrigin";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import {
  beginLoginAccountAttempt,
  rollbackLoginAccountAttempt,
  type LoginAccountAttempt,
} from "./loginAccountPersistence";
import { getLoginReturnPath, isAddAccountLoginMode } from "./loginRouteMode";
import {
  extensionContinuation,
  extensionRegistrationStatus,
  extensionSignInPath,
  isExtensionWebsiteBackend,
  readExtensionTransaction,
} from "./extensionAuthorization";
import { LoginSurface, type LoginServerSettings } from "./LoginSurface";

interface AuthContextValue {
  login: (email: string, password: string) => Promise<void>;
  setUser?: (nextUser: unknown | null) => void;
  restoreRetainedLocalAccess: () => Promise<boolean>;
}

class SignInConfigurationError extends Error {
  constructor(readonly messageId: MessageKey) {
    super(messageId);
  }
}

export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { formatMessage, t } = useI18n();
  const { login, setUser, restoreRetainedLocalAccess } =
    useAuth() as AuthContextValue;
  const isAddAccountMode = isAddAccountLoginMode(location.search);
  const continuation = extensionContinuation(location.search);
  const extensionHandle = continuation?.handle;
  const isReauthenticationMode =
    !continuation && location.state?.reauthenticate === true;
  const afterSignIn =
    continuation?.path ?? getLoginReturnPath(location.state?.returnTo);
  const {
    actions: { updateSetting },
  } = useGlobalState();
  const [savedAccountRegistry, setSavedAccountRegistry] = useState(() =>
    readAccountRegistry(),
  );
  const [appliedConnectionSettings, setAppliedConnectionSettings] = useState(
    () => readStoredBackendOverrideSettings(),
  );
  const [email, setEmail] = useState(() =>
    isReauthenticationMode
      ? (savedAccountRegistry.accounts.find(
          (account) => account.id === savedAccountRegistry.activeAccountId,
        )?.email ?? "")
      : "",
  );
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [registrationAllowed, setRegistrationAllowed] = useState(true);
  const [advancedOptionsOpen, setAdvancedOptionsOpen] = useState(false);
  const [backendOverrideEnabled, setBackendOverrideEnabled] = useState(
    () => appliedConnectionSettings.backendOverrideEnabled,
  );
  const [backendBaseUrl, setBackendBaseUrl] = useState(
    () => appliedConnectionSettings.backendBaseUrl,
  );
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [reviewOptionsForError, setReviewOptionsForError] = useState(false);
  const [switchingAccountId, setSwitchingAccountId] = useState<string | null>(
    null,
  );
  const [savedAccountError, setSavedAccountError] = useState<string | null>(
    null,
  );

  useEffect(() => {
    initializeAuthBaseUrlFromStorage();
    setSavedAccountRegistry(readAccountRegistry());
  }, []);

  useEffect(() => {
    let cancelled = false;

    void (
      extensionHandle
        ? extensionRegistrationStatus()
        : checkRegistrationStatus()
    )
      .then((status) => {
        if (!cancelled) {
          setRegistrationAllowed(status.registration_allowed);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRegistrationAllowed(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [extensionHandle]);

  const applyConnectionSettings = (
    nextSettings: Required<BackendOverrideSettingsLike>,
  ) => {
    persistStoredBackendOverrideSettings(nextSettings);
    initializeAuthBaseUrlFromSettings(nextSettings);
    updateSetting(
      "backendOverrideEnabled",
      nextSettings.backendOverrideEnabled,
    );
    updateSetting("backendBaseUrl", nextSettings.backendBaseUrl);
    setAppliedConnectionSettings(nextSettings);
    setBackendOverrideEnabled(nextSettings.backendOverrideEnabled);
    setBackendBaseUrl(nextSettings.backendBaseUrl);
    setConnectionError(null);
  };

  const resolveTargetBackendOrigin = (): string => {
    if (extensionHandle) {
      const transaction = readExtensionTransaction(extensionHandle);
      if (!transaction)
        throw new SignInConfigurationError("auth:extension.invalid");
      return transaction.webOrigin;
    }
    if (!backendOverrideEnabled) {
      return getRuntimeOrigin();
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

  const handleSaveServerSettings = (settings: LoginServerSettings) => {
    const nextSettings = {
      backendOverrideEnabled: settings.backendOverrideEnabled,
      backendBaseUrl: settings.backendBaseUrl.trim(),
    };

    if (nextSettings.backendOverrideEnabled) {
      const validation = validateBackendOriginInput(
        nextSettings.backendBaseUrl,
      );
      if ("reason" in validation) {
        setConnectionError(
          t(
            validation.reason === "empty"
              ? "auth:login.errors.serverAddressMissing"
              : "auth:login.errors.serverAddressInvalid",
          ),
        );
        return;
      }
      nextSettings.backendBaseUrl = validation.origin;
    }

    applyConnectionSettings(nextSettings);
    setError(null);
    setReviewOptionsForError(false);
    setAdvancedOptionsOpen(false);
  };

  const handleUseSavedAccount = async (accountId: string) => {
    if (loading || switchingAccountId) return;

    setError(null);
    setConnectionError(null);
    setSavedAccountError(null);
    setSwitchingAccountId(accountId);
    try {
      if (extensionHandle) {
        const account = savedAccountRegistry.accounts.find(
          (item) => item.id === accountId,
        );
        if (
          !readExtensionTransaction(extensionHandle) ||
          !account ||
          !isExtensionWebsiteBackend(account.backendBaseUrl)
        )
          throw new Error("Authorization account mismatch");
      }
      activateAccountById(accountId);
      if (!extensionHandle && (await restoreRetainedLocalAccess())) {
        navigate(afterSignIn);
        return;
      }
      const nextUser = await getCurrentUser();
      if (!nextUser) {
        throw new Error("Saved session unavailable");
      }

      setUser?.(nextUser);
      navigate(afterSignIn);
    } catch {
      initializeAuthBaseUrlFromStorage();
      setSavedAccountRegistry(readAccountRegistry());
      setSavedAccountError(t("auth:login.errors.savedSessionUnavailable"));
    } finally {
      setSwitchingAccountId(null);
    }
  };

  const handleSubmit = async () => {
    if (loading) return;
    if (extensionHandle && !readExtensionTransaction(extensionHandle)) {
      navigate(afterSignIn);
      return;
    }

    setLoading(true);
    setError(null);
    setReviewOptionsForError(false);
    setConnectionError(null);
    setSavedAccountError(null);

    let loginAttempt: LoginAccountAttempt | null = null;
    try {
      const targetBackendOrigin = resolveTargetBackendOrigin();
      loginAttempt = beginLoginAccountAttempt({
        email: email.trim(),
        backendBaseUrl: targetBackendOrigin,
      });
      activateAccountById(loginAttempt.accountId);

      await login(email.trim(), password);
      navigate(afterSignIn, { replace: true });
    } catch (caughtError: unknown) {
      if (loginAttempt) {
        rollbackLoginAccountAttempt(loginAttempt);
        initializeAuthBaseUrlFromStorage();
      }

      if (caughtError instanceof SignInConfigurationError) {
        setConnectionError(t(caughtError.messageId));
        setAdvancedOptionsOpen(true);
      } else {
        const feedback = getSignInErrorFeedback(caughtError);
        setError(formatMessage(feedback.messageDescriptor));
        setReviewOptionsForError(feedback.reviewOptions);
      }
    } finally {
      setLoading(false);
    }
  };

  const savedAccounts = savedAccountRegistry.accounts.filter(
    (account) =>
      (!extensionHandle || isExtensionWebsiteBackend(account.backendBaseUrl)) &&
      (isDesktopRuntime() ||
        Boolean(
          savedAccountRegistry.tokensByAccountId[account.id]?.accessToken,
        )),
  );
  const hasDesktopTitlebar = Boolean(getDesktopWindowControls());

  return (
    <div
      className={`custom-scrollbar relative flex h-screen items-start justify-center overflow-x-hidden overflow-y-auto bg-surface-canvas font-sans ${
        extensionHandle
          ? "px-4 py-3"
          : hasDesktopTitlebar
            ? "px-6 pb-8 pt-20"
            : "px-6 py-8"
      }`}
      style={{ scrollbarGutter: "stable" }}
    >
      <AuthTopBar />
      <div
        className={`relative z-10 flex w-full max-w-[400px] shrink-0 justify-center ${
          isAddAccountMode && !extensionHandle ? "my-8 sm:my-auto" : "my-auto"
        }`}
      >
        <LoginSurface
          state={{
            activeSavedAccountId: savedAccountRegistry.activeAccountId,
            advancedOpen: advancedOptionsOpen,
            backendBaseUrl: extensionHandle
              ? getRuntimeOrigin()
              : backendBaseUrl,
            backendOverrideEnabled: extensionHandle
              ? false
              : backendOverrideEnabled,
            extensionAuthorization: Boolean(extensionHandle),
            connectionError,
            email,
            error,
            loading,
            mode: isAddAccountMode
              ? "add-account"
              : isReauthenticationMode
                ? "reauthenticate"
                : "normal",
            password,
            registrationAllowed,
            reviewOptionsForError,
            savedAccounts,
            savedAccountError,
            switchingAccountId,
          }}
          actions={{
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
            openAccountManager: () => navigate(afterSignIn, { replace: true }),
            openAdvanced: () => setAdvancedOptionsOpen(true),
            openRegistration: () =>
              navigate(
                extensionHandle
                  ? extensionSignInPath(extensionHandle, "/register")
                  : "/register",
              ),
            saveServerSettings: handleSaveServerSettings,
            submit: () => void handleSubmit(),
            useSavedAccount: (accountId) =>
              void handleUseSavedAccount(accountId),
          }}
        />
      </div>
    </div>
  );
}
