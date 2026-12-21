import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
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
  getReturningLoginBackend,
  getSignInErrorFeedback,
  readAccountOwnerSubject,
  socialSignInErrorKey,
  validateBackendOriginInput,
} from "@lumoralingo/shared";

import { AuthTopBar } from "../../components/layout/AuthTopBar";
import { getDesktopWindowControls } from "../../components/layout/desktopTitlebar";
import { useAuth } from "../../context/AuthContext";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { useOptionalGlobalState } from "../../context/GlobalContext";
import {
  type BackendOverrideSettingsLike,
  activateAccountById,
  checkRegistrationStatus,
  getAuthBaseUrl,
  getCurrentUser,
  initializeAuthBaseUrlFromSettings,
  initializeAuthBaseUrlFromStorage,
  persistStoredBackendOverrideSettings,
  readStoredBackendOverrideSettings,
} from "../../api/auth";
import { readAccountRegistry } from "../../auth/accountProfiles";
import {
  getRuntimeOrigin,
  isWebsiteAuthBackend,
} from "../../utils/runtimeOrigin";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import {
  beginLoginAccountAttempt,
  rollbackLoginAccountAttempt,
  type LoginAccountAttempt,
} from "./loginAccountPersistence";
import {
  buildAddAccountRegistrationPath,
  getLoginReturnPath,
  isAddAccountLoginMode,
} from "./loginRouteMode";
import {
  resolveSignInBackendOrigin,
  resolveSignupBackendOrigin,
  SignInConfigurationError,
} from "./signInServer";
import {
  extensionAuthorizationPath,
  extensionContinuation,
  extensionRegistrationStatus,
  extensionSignInPath,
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
import { useDesktopSessionRecovery } from "../../hooks/useDesktopSessionRecovery";
import { signInWithDesktopProvider } from "./desktopProviderSignIn";

interface AuthContextValue {
  login: (email: string, password: string) => Promise<void>;
  reauthenticate: (
    credential: string | ProviderSession,
    scope: string,
    episode: number,
  ) => Promise<void>;
  setUser?: (nextUser: unknown | null) => void;
  loginWithProvider?: (session: ProviderSession) => Promise<void>;
  restoreRetainedLocalAccess: () => Promise<boolean>;
}

export default function LoginPage({
  signInOnly = false,
}: {
  signInOnly?: boolean;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { formatMessage, t } = useI18n();
  const {
    login,
    reauthenticate,
    loginWithProvider,
    setUser,
    restoreRetainedLocalAccess,
  } = useAuth() as AuthContextValue;
  const { target: recovery } = useDesktopSessionRecovery();
  const toast = useOptionalToast();
  const dismissToast = toast?.dismissToast;
  const signInNotice = useRef<number | null>(null);
  const dismissSignInNotice = useCallback(() => {
    if (signInNotice.current === null) return;
    dismissToast?.(signInNotice.current);
    signInNotice.current = null;
  }, [dismissToast]);
  useEffect(() => dismissSignInNotice, [dismissSignInNotice]);
  const [providerDiscovery, setProviderDiscovery] = useState<{
    origin: string;
    options: Awaited<ReturnType<typeof getSocialSignInOptions>>;
  } | null>(null);
  const [providerPending, setProviderPending] = useState(false);
  const [waitingForDesktopProvider, setWaitingForDesktopProvider] =
    useState(false);
  const routeActive = useRef(false);
  const providerFinish = useRef<AbortController | null>(null);
  const providerBusy = useRef(false);
  const providerStart = useRef<AbortController | null>(null);
  const returnHandled = useRef(false);
  const isAddAccountMode = isAddAccountLoginMode(location.search);
  const continuation = extensionContinuation(location.search);
  const extensionHandle = continuation?.handle;
  const isExtensionLogin = signInOnly || continuation !== null;
  const isReauthenticationMode =
    !isExtensionLogin &&
    (recovery !== null || location.state?.reauthenticate === true);
  const afterSignIn =
    continuation?.path ??
    (signInOnly
      ? extensionAuthorizationPath("")
      : getLoginReturnPath(location.state?.returnTo));
  const updateSetting = useOptionalGlobalState()?.actions.updateSetting;
  const [savedAccountRegistry, setSavedAccountRegistry] = useState(() =>
    readAccountRegistry(),
  );
  const [appliedConnectionSettings, setAppliedConnectionSettings] = useState(
    () => readStoredBackendOverrideSettings(),
  );
  const serverChanged = useRef(false);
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
  const [registrationAvailability, setRegistrationAvailability] = useState<{
    key: string;
    allowed: boolean;
  } | null>(null);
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

  const localOnly =
    useOptionalDesktopRuntime()?.desktopRuntimeMode === "local-only";
  const registrationOrigin =
    signInOnly || isReauthenticationMode || localOnly
      ? null
      : isExtensionLogin
        ? (continuation?.transaction?.webOrigin ?? null)
        : resolveSignupBackendOrigin(appliedConnectionSettings);
  const registrationKey = registrationOrigin
    ? JSON.stringify([extensionHandle, registrationOrigin])
    : null;
  const registrationAllowed =
    registrationAvailability?.key === registrationKey &&
    registrationAvailability.allowed;
  const allowInviteSignup = isDesktopRuntime() && !isExtensionLogin;

  useEffect(() => {
    if (!registrationOrigin || !registrationKey) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (
      extensionHandle !== undefined
        ? extensionRegistrationStatus()
        : checkRegistrationStatus({ origin: registrationOrigin, signal })
    ).then(
      (status) => {
        if (!signal.aborted) {
          setRegistrationAvailability({
            key: registrationKey,
            allowed:
              status.registration_allowed ||
              (allowInviteSignup && status.invite_signup_available === true),
          });
        }
      },
      () => {
        if (!signal.aborted) setRegistrationAvailability(null);
      },
    );
    return () => controller.abort();
  }, [allowInviteSignup, extensionHandle, registrationKey, registrationOrigin]);

  const desktop = isDesktopRuntime();
  const savedActiveAccount = savedAccountRegistry.accounts.find(
    (account) => account.id === savedAccountRegistry.activeAccountId,
  );
  const websiteOrigin = getRuntimeOrigin();
  const providerOrigin =
    !loginWithProvider || localOnly
      ? null
      : desktop
        ? isExtensionLogin
          ? null
          : isReauthenticationMode
            ? (savedActiveAccount?.backendBaseUrl ?? null)
            : resolveSignupBackendOrigin(appliedConnectionSettings)
        : (
              isExtensionLogin
                ? continuation?.transaction
                : (!backendOverrideEnabled ||
                    backendBaseUrl === websiteOrigin) &&
                  (!isReauthenticationMode ||
                    savedActiveAccount?.backendBaseUrl === websiteOrigin)
            )
          ? websiteOrigin
          : null;
  const providerOptions =
    providerDiscovery && providerDiscovery.origin === providerOrigin
      ? providerDiscovery.options
      : null;
  const providers = (providerOptions?.providers ?? []).filter(
    (provider) => !recovery?.provider || recovery.provider === provider,
  );
  const providerMayCreateAccount =
    !desktop &&
    !isExtensionLogin &&
    !isReauthenticationMode &&
    providers.length > 0 &&
    providerOptions?.providerRegistrationAllowed !== false;
  useEffect(() => {
    setProviderDiscovery(null);
    if (!providerOrigin) return;
    const controller = new AbortController();
    void getSocialSignInOptions(
      providerOrigin,
      desktop ? "desktop" : "web",
      controller.signal,
    )
      .then((options) => {
        if (!controller.signal.aborted)
          setProviderDiscovery({ origin: providerOrigin, options });
      })
      .catch(() => {
        /* An older/offline backend keeps password sign-in. */
      });
    return () => controller.abort();
  }, [desktop, providerOrigin]);
  useEffect(() => {
    routeActive.current = true;
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted || !providerStart.current) return;
      providerStart.current.abort();
      providerStart.current = null;
      forgetBrowserProviderSignIn();
      providerBusy.current = false;
      setProviderPending(false);
      setWaitingForDesktopProvider(false);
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
      !providerOrigin ||
      !loginWithProvider ||
      !providers.includes(provider) ||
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
    let attempt: LoginAccountAttempt | undefined;
    let browserNavigating = false;
    try {
      const scope = isReauthenticationMode
        ? authService.getSessionScope()
        : null;
      const subject =
        recovery?.subject ??
        (scope && readAccountOwnerSubject(scope, window.localStorage));
      if (isReauthenticationMode && (!scope || !subject))
        throw new Error("No verified account to reauthenticate.");
      const ownsIntent = () =>
        routeActive.current &&
        !controller.signal.aborted &&
        current() &&
        readAccountRegistry().activeAccountId === previousAccount &&
        (!scope || authService.getSessionScope() === scope) &&
        (!recovery ||
          authService.getReauthenticationEpisode() === recovery.episode) &&
        (!continuation ||
          Boolean(readExtensionTransaction(continuation.handle)));
      if (desktop) {
        setWaitingForDesktopProvider(true);
        const session = await signInWithDesktopProvider({
          provider,
          origin: providerOrigin,
          expectedUserId: subject ? Number(subject) : undefined,
          isCurrent: ownsIntent,
          signal: controller.signal,
        });
        if (!ownsIntent()) throw new AuthRuntimeChangedError();
        setWaitingForDesktopProvider(false);
        if (recovery) {
          await reauthenticate(session, recovery.scope, recovery.episode);
        } else {
          if (!isReauthenticationMode) {
            attempt = beginLoginAccountAttempt({
              email: session.email,
              backendBaseUrl: providerOrigin,
            });
            activateAccountById(attempt.accountId);
          }
          await loginWithProvider(session);
        }
        if (routeActive.current && !controller.signal.aborted)
          navigate(afterSignIn, { replace: true });
        return;
      }
      await startBrowserProviderSignIn(
        provider,
        continuation
          ? { kind: "extension", handle: continuation.handle, previousAccount }
          : scope && subject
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
        ownsIntent,
        controller.signal,
      );
      browserNavigating = true;
    } catch (failure) {
      if (
        attempt &&
        readAccountRegistry().activeAccountId === attempt.accountId
      ) {
        rollbackLoginAccountAttempt(attempt);
        initializeAuthBaseUrlFromStorage();
      }
      if (routeActive.current && !controller.signal.aborted)
        showProviderError(failure);
    } finally {
      if (!browserNavigating && providerStart.current === controller) {
        providerStart.current = null;
        providerBusy.current = false;
        if (routeActive.current) {
          setLoading(false);
          setProviderPending(false);
          setWaitingForDesktopProvider(false);
        }
      }
    }
  };

  const completeProviderLogin = useEffectEvent(async (receipt: string) => {
    if (
      !loginWithProvider ||
      continuation ||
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
    let fallback = signInOnly ? extensionAuthorizationPath("") : "/login";
    let fallbackState:
      { reauthenticate: boolean; returnTo: string } | undefined;
    let resumeHandle: string | undefined;
    let attempt: LoginAccountAttempt | undefined;
    try {
      const pending = takeBrowserProviderSignIn();
      if (!pending) throw new Error("Sign-in expired.");
      const intent = pending.intent;
      if (intent.kind === "extension") {
        resumeHandle = intent.handle;
        fallback = extensionSignInPath(resumeHandle);
      } else if (signInOnly) {
        throw new Error("No pending extension sign-in.");
      } else if (intent.kind === "delete") fallback = "/settings";
      else if (intent.kind === "reauthenticate")
        fallbackState = { reauthenticate: true, returnTo: intent.returnTo };
      else if (intent.addAccount) fallback = "/login?mode=add-account";
      const current = authService.captureLocalAdmissionGuard();
      const ownsIntent = () =>
        onCallback() &&
        current() &&
        readAccountRegistry().activeAccountId === intent.previousAccount &&
        (intent.kind === "login" ||
          intent.kind === "extension" ||
          authService.getSessionScope() === intent.scope);
      const requireExtensionTransaction = () => {
        if (
          intent.kind === "extension" &&
          !readExtensionTransaction(intent.handle)
        )
          throw new Error("Extension sign-in expired.");
      };
      if (!ownsIntent()) throw new AuthRuntimeChangedError();
      requireExtensionTransaction();
      const session = await finishSocialLogin(
        origin,
        {
          attempt_id: pending.attemptId,
          verifier: pending.verifier,
          callback_receipt: receipt,
          expected_user_id:
            intent.kind === "delete" || intent.kind === "reauthenticate"
              ? Number(intent.subject)
              : undefined,
        },
        controller.signal,
      );
      if (!ownsIntent()) throw new AuthRuntimeChangedError();
      requireExtensionTransaction();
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
        if (intent.kind === "login" || intent.kind === "extension") {
          attempt = beginLoginAccountAttempt({
            email: session.email,
            backendBaseUrl: origin,
          });
          activateAccountById(attempt.accountId);
        }
        await loginWithProvider(session);
        if (onCallback())
          navigate(
            intent.kind === "extension"
              ? extensionAuthorizationPath(intent.handle)
              : getLoginReturnPath(intent.returnTo),
            { replace: true },
          );
      }
    } catch (failure) {
      if (attempt) {
        rollbackLoginAccountAttempt(attempt);
        initializeAuthBaseUrlFromStorage();
      }
      if (
        onCallback() &&
        (resumeHandle !== undefined ||
          !(failure instanceof AuthRuntimeChangedError))
      ) {
        showProviderError(failure);
        navigate(
          resumeHandle !== undefined && !readExtensionTransaction(resumeHandle)
            ? extensionAuthorizationPath(resumeHandle)
            : fallback,
          { replace: true, state: fallbackState },
        );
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
    updateSetting?.(
      "backendOverrideEnabled",
      nextSettings.backendOverrideEnabled,
    );
    updateSetting?.("backendBaseUrl", nextSettings.backendBaseUrl);
    if (resolveSignupBackendOrigin(nextSettings) !== registrationOrigin)
      setRegistrationAvailability(null);
    setAppliedConnectionSettings(nextSettings);
    setBackendOverrideEnabled(nextSettings.backendOverrideEnabled);
    setBackendBaseUrl(nextSettings.backendBaseUrl);
    setConnectionError(null);
  };

  const resolveTargetBackendOrigin = (): string => {
    if (isExtensionLogin) {
      const transaction =
        extensionHandle && readExtensionTransaction(extensionHandle);
      if (!transaction)
        throw new SignInConfigurationError("auth:extension.invalid");
      return transaction.webOrigin;
    }
    if (
      isDesktopRuntime() &&
      !localOnly &&
      !isAddAccountMode &&
      !serverChanged.current
    ) {
      const saved = getReturningLoginBackend(readAccountRegistry(), email);
      if (saved) return saved;
    }
    return resolveSignInBackendOrigin(appliedConnectionSettings);
  };

  const handleSaveServerSettings = (settings: LoginServerSettings) => {
    if (isExtensionLogin || recovery || providerBusy.current) return;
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

    serverChanged.current = true;
    applyConnectionSettings(nextSettings);
    dismissSignInNotice();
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
      if (isExtensionLogin) {
        const account = savedAccountRegistry.accounts.find(
          (item) => item.id === accountId,
        );
        if (
          !extensionHandle ||
          !readExtensionTransaction(extensionHandle) ||
          !account ||
          !isWebsiteAuthBackend(account.backendBaseUrl)
        )
          throw new Error("Authorization account mismatch");
      }
      activateAccountById(accountId);
      if (!isExtensionLogin && (await restoreRetainedLocalAccess())) {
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
    if (
      isExtensionLogin &&
      (!extensionHandle || !readExtensionTransaction(extensionHandle))
    ) {
      navigate(afterSignIn);
      return;
    }

    setLoading(true);
    setError(null);
    setReviewOptionsForError(false);
    setConnectionError(null);
    setSavedAccountError(null);

    dismissSignInNotice();
    let loginAttempt: LoginAccountAttempt | null = null;
    try {
      if (recovery) {
        await reauthenticate(password, recovery.scope, recovery.episode);
        navigate(afterSignIn, { replace: true });
        return;
      }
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
        const message = formatMessage(feedback.messageDescriptor);
        if (!routeActive.current) return;
        if (
          feedback.kind === "connection" &&
          isDesktopRuntime() &&
          !isExtensionLogin &&
          toast
        ) {
          signInNotice.current = toast.addToast(
            message,
            "warning",
            undefined,
            recovery
              ? undefined
              : {
                  label: t("auth:login.actions.reviewOptions"),
                  onClick: () => setAdvancedOptionsOpen(true),
                  autoDismiss: true,
                },
          );
        } else {
          setError(message);
          setReviewOptionsForError(!recovery && feedback.reviewOptions);
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const savedAccounts = savedAccountRegistry.accounts.filter(
    (account) =>
      (!isExtensionLogin || isWebsiteAuthBackend(account.backendBaseUrl)) &&
      (isDesktopRuntime() ||
        Boolean(
          savedAccountRegistry.tokensByAccountId[account.id]?.accessToken,
        )),
  );
  const hasDesktopTitlebar = Boolean(getDesktopWindowControls());

  return (
    <div
      className={`custom-scrollbar relative flex h-screen items-start justify-center overflow-x-hidden overflow-y-auto bg-surface-canvas font-sans ${
        isExtensionLogin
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
          isAddAccountMode && !isExtensionLogin ? "my-8 sm:my-auto" : "my-auto"
        }`}
      >
        <LoginSurface
          providerPending={providerPending}
          providerButtons={
            providerOrigin && providers.length ? (
              <>
                {providerMayCreateAccount ? <SignupLegalNotice /> : null}
                <ProviderSignInButtons
                  providers={providers}
                  disabled={loading || Boolean(switchingAccountId)}
                  pending={providerPending}
                  onPress={(provider) => void handleProviderLogin(provider)}
                />
                {waitingForDesktopProvider ? (
                  <button
                    type="button"
                    className="self-center rounded-lg px-3 py-2 text-sm text-text-secondary hover:text-text-primary"
                    onClick={() => providerStart.current?.abort()}
                  >
                    {t("common:actions.cancel")}
                  </button>
                ) : null}
              </>
            ) : null
          }
          state={{
            activeSavedAccountId: savedAccountRegistry.activeAccountId,
            advancedOpen: advancedOptionsOpen,
            backendBaseUrl: recovery
              ? getAuthBaseUrl()
              : isExtensionLogin
                ? getRuntimeOrigin()
                : backendBaseUrl,
            backendOverrideEnabled:
              !isExtensionLogin &&
              (Boolean(recovery) || backendOverrideEnabled),
            extensionAuthorization: isExtensionLogin,
            connectionError,
            providerOnlyRecovery: Boolean(recovery?.provider),
            desktopRecovery: recovery !== null,
            email: recovery?.email ?? email,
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
            openRegistration: () => {
              if (!registrationAllowed || loading || switchingAccountId) return;
              if (extensionHandle) {
                navigate(extensionSignInPath(extensionHandle, "/register"));
              } else if (isAddAccountMode || afterSignIn !== "/nav") {
                navigate(
                  isAddAccountMode
                    ? buildAddAccountRegistrationPath()
                    : "/register",
                  {
                    state: { returnTo: afterSignIn },
                  },
                );
              } else {
                navigate("/register");
              }
            },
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
