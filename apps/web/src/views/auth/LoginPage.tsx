import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { MessageKey } from "@lumoralingo/i18n";
import {
  authService,
  AuthRuntimeChangedError,
  getSocialSignInOptions,
  SIGNUP_TERMS_VERSION,
  finishSocialLogin,
  isSocialCancellation,
  type ProviderSession,
  type SocialProvider,
} from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  getSignInErrorFeedback,
  readAccountOwnerSubject,
  socialSignInErrorKey,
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
import { ProviderSignInButtons } from "./ProviderSignInButtons";
import { SignupLegalNotice } from "./SignupLegalNotice";
import {
  forgetBrowserProviderSignIn,
  providerReturnReceipt,
  startBrowserProviderSignIn,
  takeBrowserProviderSignIn,
} from "./browserProviderSignIn";
import { useOptionalToast } from "../../components/ui/Toast";

interface AuthContextValue {
  login: (email: string, password: string) => Promise<void>;
  setUser?: (nextUser: unknown | null) => void;
  loginWithProvider?: (session: ProviderSession) => Promise<void>;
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
  const { login, loginWithProvider, setUser, restoreRetainedLocalAccess } =
    useAuth() as AuthContextValue;
  const toast = useOptionalToast();
  const [providerOptions, setProviderOptions] = useState<Awaited<
    ReturnType<typeof getSocialSignInOptions>
  > | null>(null);
  const providers = providerOptions?.providers ?? [];
  const [providerPending, setProviderPending] = useState(false);
  const routeActive = useRef(false);
  const providerFinish = useRef<AbortController | null>(null);
  const providerBusy = useRef(false);
  const providerStart = useRef<AbortController | null>(null);
  const returnHandled = useRef(false);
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

  const providerEnabled = Boolean(
    loginWithProvider &&
    !extensionHandle &&
    !isDesktopRuntime() &&
    (!backendOverrideEnabled || backendBaseUrl === getRuntimeOrigin()) &&
    (!isReauthenticationMode ||
      savedAccountRegistry.accounts.some(
        (account) =>
          account.id === savedAccountRegistry.activeAccountId &&
          account.backendBaseUrl === getRuntimeOrigin(),
      )),
  );
  const providerMayCreateAccount =
    providerEnabled &&
    !isReauthenticationMode &&
    providers.length > 0 &&
    providerOptions?.providerRegistrationAllowed !== false;
  useEffect(() => {
    setProviderOptions(null);
    if (!providerEnabled) return;
    const controller = new AbortController();
    void getSocialSignInOptions(getRuntimeOrigin(), "web", controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setProviderOptions(result);
      })
      .catch(() => {
        /* An older/offline backend keeps password sign-in. */
      });
    return () => controller.abort();
  }, [providerEnabled]);
  useEffect(() => {
    routeActive.current = true;
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted || !providerStart.current) return;
      providerStart.current.abort();
      providerStart.current = null;
      forgetBrowserProviderSignIn();
      providerBusy.current = false;
      setProviderPending(false);
      setLoading(false);
    };
    window.addEventListener("pageshow", restore);
    return () => {
      routeActive.current = false;
      providerStart.current?.abort();
      window.removeEventListener("pageshow", restore);
      // StrictMode immediately re-runs setup for the same committed route.
      queueMicrotask(() => {
        if (!routeActive.current) providerFinish.current?.abort();
      });
    };
  }, []);

  const showProviderError = (failure: unknown) => {
    if (
      !isSocialCancellation(failure) &&
      !(failure instanceof AuthRuntimeChangedError)
    )
      toast?.addToast(t(socialSignInErrorKey(failure)), "warning");
  };

  const handleProviderLogin = async (provider: SocialProvider) => {
    if (
      !providerEnabled ||
      providerBusy.current ||
      loading ||
      switchingAccountId
    )
      return;
    const previousAccount = readAccountRegistry().activeAccountId;
    const current = authService.captureLocalAdmissionGuard();
    const controller = new AbortController();
    providerStart.current = controller;
    providerBusy.current = true;
    setLoading(true);
    setProviderPending(true);
    setError(null);
    try {
      const scope = isReauthenticationMode
        ? authService.getSessionScope()
        : null;
      const subject =
        scope && readAccountOwnerSubject(scope, window.localStorage);
      if (isReauthenticationMode && (!scope || !subject))
        throw new Error("No verified account to reauthenticate.");
      await startBrowserProviderSignIn(
        provider,
        scope && subject
          ? {
              kind: "reauthenticate",
              returnTo: afterSignIn,
              subject,
              scope,
              previousAccount,
            }
          : {
              kind: "login",
              returnTo: afterSignIn,
              addAccount: isAddAccountMode,
              previousAccount,
              termsVersion: providerMayCreateAccount
                ? SIGNUP_TERMS_VERSION
                : undefined,
            },
        () =>
          current() &&
          readAccountRegistry().activeAccountId === previousAccount,
        controller.signal,
      );
    } catch (failure) {
      providerStart.current = null;
      providerBusy.current = false;
      if (!controller.signal.aborted) {
        setLoading(false);
        setProviderPending(false);
        showProviderError(failure);
      }
    }
  };

  const completeProviderLogin = useEffectEvent(async (receipt: string) => {
    if (
      !loginWithProvider ||
      extensionHandle ||
      isDesktopRuntime() ||
      returnHandled.current
    )
      return;
    returnHandled.current = true;
    providerBusy.current = true;
    setProviderPending(true);
    setLoading(true);
    const origin = getRuntimeOrigin();
    const controller = new AbortController();
    providerFinish.current = controller;
    const callbackPath = window.location.pathname + window.location.search;
    const onCallback = () =>
      routeActive.current &&
      !controller.signal.aborted &&
      callbackPath === window.location.pathname + window.location.search;
    // Strip the one-use fragment before any later navigation or reload.
    window.history.replaceState(window.history.state, "", callbackPath);
    let fallback = "/login";
    let fallbackState:
      { reauthenticate: boolean; returnTo: string } | undefined;
    let attempt: LoginAccountAttempt | undefined;
    try {
      const pending = takeBrowserProviderSignIn();
      if (!pending) throw new Error("Sign-in expired.");
      const intent = pending.intent;
      if (intent.kind === "delete") fallback = "/settings";
      else if (intent.kind === "reauthenticate")
        fallbackState = { reauthenticate: true, returnTo: intent.returnTo };
      else if (intent.addAccount) fallback = "/login?mode=add-account";
      const current = authService.captureLocalAdmissionGuard();
      const ownsIntent = () =>
        onCallback() &&
        current() &&
        readAccountRegistry().activeAccountId === intent.previousAccount &&
        (intent.kind === "login" ||
          authService.getSessionScope() === intent.scope);
      if (!ownsIntent()) throw new AuthRuntimeChangedError();
      const session = await finishSocialLogin(
        origin,
        {
          attempt_id: pending.attemptId,
          verifier: pending.verifier,
          callback_receipt: receipt,
          expected_user_id:
            intent.kind === "login" ? undefined : Number(intent.subject),
        },
        controller.signal,
      );
      if (!ownsIntent()) throw new AuthRuntimeChangedError();
      if (intent.kind === "delete") {
        await loginWithProvider(session);
        if (!ownsIntent()) throw new AuthRuntimeChangedError();
        await authService.deleteAccount(null, intent.scope, ownsIntent);
        if (onCallback()) {
          const nextAccount = readAccountRegistry().activeAccountId;
          if (!nextAccount) setUser?.(null);
          navigate(nextAccount ? "/settings" : "/login", { replace: true });
        }
      } else {
        if (intent.kind === "login") {
          attempt = beginLoginAccountAttempt({
            email: session.email,
            backendBaseUrl: origin,
          });
          activateAccountById(attempt.accountId);
        }
        await loginWithProvider(session);
        if (onCallback())
          navigate(getLoginReturnPath(intent.returnTo), { replace: true });
      }
    } catch (failure) {
      if (attempt) {
        rollbackLoginAccountAttempt(attempt);
        initializeAuthBaseUrlFromStorage();
      }
      if (onCallback() && !(failure instanceof AuthRuntimeChangedError)) {
        showProviderError(failure);
        navigate(fallback, { replace: true, state: fallbackState });
      }
    } finally {
      providerFinish.current = null;
      providerBusy.current = false;
      if (routeActive.current) {
        setProviderPending(false);
        setLoading(false);
      }
    }
  });

  const receipt = providerReturnReceipt(location.hash);
  useEffect(() => {
    if (receipt) void completeProviderLogin(receipt);
  }, [receipt]);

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
    if (providerBusy.current) return;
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
    if (loading || switchingAccountId || providerBusy.current) return;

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
    if (loading || providerBusy.current) return;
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
          providerPending={providerPending}
          providerButtons={
            providerEnabled && providers.length ? (
              <>
                {providerMayCreateAccount ? <SignupLegalNotice /> : null}
                <ProviderSignInButtons
                  providers={providers}
                  disabled={loading || Boolean(switchingAccountId)}
                  pending={providerPending}
                  onPress={(provider) => void handleProviderLogin(provider)}
                />
              </>
            ) : null
          }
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
