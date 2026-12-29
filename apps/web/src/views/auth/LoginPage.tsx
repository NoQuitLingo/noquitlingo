import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ApiError,
  authService,
  AuthRuntimeChangedError,
  continueSocialSignup,
  getSocialSignInOptions,
  RequestTimeoutError,
  SIGNUP_TERMS_VERSION,
  finishSocialLogin,
  finishSocialLoginWithInvitation,
  isSocialCancellation,
  type ProviderSession,
  type SocialProvider,
} from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  getReturningLoginBackend,
  getServerHostLabel,
  getSignInErrorFeedback,
  readAccountOwnerSubject,
  signupInviteErrorKey,
  socialSignInErrorKey,
  validateBackendOriginInput,
} from "@noquitlingo/shared";

import { AuthEntryFrame } from "./AuthEntry";
import {
  SignupInvitationEntry,
  type SignupInvitationProps,
} from "./SignupInvitationEntry";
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
import { getRuntimeOrigin } from "../../utils/runtimeOrigin";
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
import { LoginSurface, type LoginServerSettings } from "./LoginSurface";
import {
  browserInviteProviders,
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

export default function LoginPage() {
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
  const [invitation, setInvitation] = useState<SignupInvitationProps | null>(
    null,
  );
  useEffect(() => setInvitation(null), [location.key]);
  const [waitingForDesktopProvider, setWaitingForDesktopProvider] =
    useState(false);
  const routeActive = useRef(false);
  const providerFinish = useRef<AbortController | null>(null);
  const providerBusy = useRef(false);
  const providerStart = useRef<AbortController | null>(null);
  const returnHandled = useRef(false);
  const isAddAccountMode = isAddAccountLoginMode(location.search);
  const isReauthenticationMode =
    recovery !== null || location.state?.reauthenticate === true;
  // Only the step goes in history. Browser Back and Forward keep the original
  // return target and add-account mode, never the user's credentials.
  const emailSelected =
    !isReauthenticationMode && location.state?.emailSignIn === true;
  const afterSignIn = getLoginReturnPath(location.state?.returnTo);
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
    origin: string;
    allowed: boolean;
    requiresInvite: boolean;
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

  useEffect(() => {
    if (emailSelected || isReauthenticationMode) return;
    setPassword("");
    setError(null);
    setReviewOptionsForError(false);
    dismissSignInNotice();
  }, [emailSelected, isReauthenticationMode, dismissSignInNotice]);

  const runtime = useOptionalDesktopRuntime();
  const localOnly = runtime?.desktopRuntimeMode === "local-only";
  const desktop = isDesktopRuntime();
  // Desktop saves Cloud as an explicit URL. Only change the displayed choice,
  // never the sign-in destination or a pin from a different build.
  const pinnedCloud =
    desktop &&
    runtime?.desktopRuntimeMode === "cloud" &&
    runtime.cloudChoiceAvailable &&
    runtime.officialCloudApiOrigin === backendBaseUrl;
  const registrationOrigin =
    isReauthenticationMode || localOnly
      ? null
      : resolveSignupBackendOrigin(appliedConnectionSettings);
  const emailSignup =
    registrationAvailability?.origin === registrationOrigin &&
    registrationAvailability.allowed;

  useEffect(() => {
    if (!registrationOrigin) return;
    const controller = new AbortController();
    const { signal } = controller;
    void checkRegistrationStatus({ origin: registrationOrigin, signal }).then(
      (status) => {
        if (!signal.aborted) {
          setRegistrationAvailability({
            origin: registrationOrigin,
            allowed:
              status.registration_allowed ||
              status.invite_signup_available === true,
            requiresInvite: status.invite_signup_available === true,
          });
        }
      },
      () => {
        if (!signal.aborted) setRegistrationAvailability(null);
      },
    );
    return () => controller.abort();
  }, [registrationOrigin]);

  const savedActiveAccount = savedAccountRegistry.accounts.find(
    (account) => account.id === savedAccountRegistry.activeAccountId,
  );
  const websiteOrigin = getRuntimeOrigin();
  // A self-hosted website's default is its own server, not the Cloud service.
  const defaultServerHost =
    desktop || websiteOrigin === "https://app.noquitlingo.com"
      ? null
      : getServerHostLabel(websiteOrigin);
  const providerOrigin =
    !loginWithProvider || localOnly
      ? null
      : desktop
        ? isReauthenticationMode
          ? (savedActiveAccount?.backendBaseUrl ?? null)
          : registrationOrigin
        : (!backendOverrideEnabled || backendBaseUrl === websiteOrigin) &&
            (!isReauthenticationMode ||
              savedActiveAccount?.backendBaseUrl === websiteOrigin)
          ? websiteOrigin
          : null;
  const providerOptions =
    providerDiscovery && providerDiscovery.origin === providerOrigin
      ? providerDiscovery.options
      : null;
  const providers = (providerOptions?.providers ?? []).filter(
    (provider) => !recovery?.provider || recovery.provider === provider,
  );
  const providerInvites =
    !desktop &&
    !isReauthenticationMode &&
    browserInviteProviders(providerOptions).length > 0;
  const registrationAllowed = emailSignup || providerInvites;
  const providerMayCreateAccount =
    !desktop &&
    !isReauthenticationMode &&
    providers.length > 0 &&
    !providerInvites &&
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
          authService.getReauthenticationEpisode() === recovery.episode);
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
              allowInvitationContinuation: providerInvites,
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
    if (!loginWithProvider || isDesktopRuntime() || returnHandled.current)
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
      { reauthenticate?: boolean; returnTo: string } | undefined;
    let attempt: LoginAccountAttempt | undefined;
    const leave = () => {
      setInvitation(null);
      navigate(fallback, { replace: true, state: fallbackState });
    };
    const fail = (failure: unknown) => {
      if (
        attempt &&
        readAccountRegistry().activeAccountId === attempt.accountId
      ) {
        rollbackLoginAccountAttempt(attempt);
        initializeAuthBaseUrlFromStorage();
      }
      if (onCallback()) {
        showProviderError(failure);
        leave();
      }
    };
    try {
      const pending = takeBrowserProviderSignIn();
      if (!pending) throw new Error("Sign-in expired.");
      const intent = pending.intent;
      if (intent.kind === "delete") fallback = "/settings";
      else if (intent.kind === "reauthenticate")
        fallbackState = { reauthenticate: true, returnTo: intent.returnTo };
      else {
        if (intent.addAccount) fallback = "/login?mode=add-account";
        fallbackState = { returnTo: getLoginReturnPath(intent.returnTo) };
      }
      const current = authService.captureLocalAdmissionGuard();
      const ownsIntent = () =>
        onCallback() &&
        current() &&
        readAccountRegistry().activeAccountId === intent.previousAccount &&
        (intent.kind === "login"
          ? resolveSignupBackendOrigin() === origin
          : authService.getSessionScope() === intent.scope);
      if (!ownsIntent()) throw new AuthRuntimeChangedError();
      const payload = {
        attempt_id: pending.attemptId,
        verifier: pending.verifier,
        callback_receipt: receipt,
        expected_user_id:
          intent.kind !== "login" ? Number(intent.subject) : undefined,
      };
      const result =
        intent.kind === "login" && pending.inviteProvider
          ? await finishSocialLoginWithInvitation(
              origin,
              pending.inviteProvider,
              payload,
              controller.signal,
            )
          : await finishSocialLogin(origin, payload, controller.signal);
      if (!ownsIntent()) throw new AuthRuntimeChangedError();

      const admit = async (session: ProviderSession) => {
        if (intent.kind === "delete") {
          await loginWithProvider(session);
          if (!ownsIntent()) throw new AuthRuntimeChangedError();
          await authService.deleteAccount(null, intent.scope, ownsIntent);
          if (onCallback()) {
            const nextAccount = readAccountRegistry().activeAccountId;
            if (!nextAccount) setUser?.(null);
            navigate(nextAccount ? "/settings" : "/login", { replace: true });
          }
          return;
        }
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
      };

      if ("continuation_id" in result) {
        // The redirect is already spent. Only this mounted callback retains the
        // verified handoff; neither history nor sessionStorage gets the grant.
        setInvitation({
          origin,
          provider: result.provider,
          rejected: pending.submittedInvitation,
          onCancel: leave,
          onSubmit: async (code, signal) => {
            try {
              if (!ownsIntent()) throw new AuthRuntimeChangedError();
              const session = await continueSocialSignup(
                origin,
                {
                  continuation_id: result.continuation_id,
                  verifier: pending.verifier,
                  terms_version: SIGNUP_TERMS_VERSION,
                  invitation_code: code,
                },
                signal,
              );
              if (signal.aborted || !ownsIntent())
                throw new AuthRuntimeChangedError();
              await admit(session);
            } catch (failure) {
              if (
                !attempt &&
                ownsIntent() &&
                (signupInviteErrorKey(failure) ||
                  failure instanceof TypeError ||
                  failure instanceof RequestTimeoutError ||
                  (failure instanceof ApiError &&
                    (failure.status === 429 || failure.status >= 500)))
              )
                throw failure;
              fail(failure);
            }
          },
        });
        return;
      }
      await admit(result);
    } catch (failure) {
      fail(failure);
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
    if (recovery || providerBusy.current) return;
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
    setPassword("");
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
      activateAccountById(accountId);
      if (await restoreRetainedLocalAccess()) {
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
    if (loading || switchingAccountId || providerBusy.current) return;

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
        if (feedback.kind === "connection" && isDesktopRuntime() && toast) {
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

  if (invitation) return <SignupInvitationEntry {...invitation} />;

  const savedAccounts = savedAccountRegistry.accounts.filter(
    (account) =>
      desktop ||
      Boolean(savedAccountRegistry.tokensByAccountId[account.id]?.accessToken),
  );
  return (
    <AuthEntryFrame>
      <LoginSurface
        provider={
          providerOrigin && providers.length
            ? {
                providers,
                mayCreateAccount: providerMayCreateAccount,
                pending: providerPending,
                onPress: (provider) => void handleProviderLogin(provider),
                onCancel: waitingForDesktopProvider
                  ? () => providerStart.current?.abort()
                  : undefined,
              }
            : undefined
        }
        state={{
          activeSavedAccountId: savedAccountRegistry.activeAccountId,
          advancedOpen: advancedOptionsOpen,
          backendBaseUrl: recovery ? getAuthBaseUrl() : backendBaseUrl,
          backendOverrideEnabled:
            Boolean(recovery) || (backendOverrideEnabled && !pinnedCloud),
          connectionError,
          defaultServerHost,
          emailSelected,
          providerOnlyRecovery: Boolean(recovery?.provider),
          desktopRecovery: recovery !== null,
          email: recovery?.email ?? email,
          error,
          loading,
          mode: isReauthenticationMode
            ? "reauthenticate"
            : isAddAccountMode
              ? "add-account"
              : "normal",
          password,
          registrationAllowed,
          requiresInvite:
            providerInvites ||
            (emailSignup && registrationAvailability?.requiresInvite === true),
          reviewOptionsForError,
          savedAccounts,
          savedAccountError,
          switchingAccountId,
        }}
        actions={{
          selectEmail: () =>
            navigate(
              { pathname: location.pathname, search: location.search },
              { state: { ...location.state, emailSignIn: true } },
            ),
          backToMethods: () => {
            if (location.state?.fromSignup) {
              navigate(
                { pathname: location.pathname, search: location.search },
                { replace: true, state: { returnTo: afterSignIn } },
              );
            } else navigate(-1);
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
          openAccountManager: () => navigate(afterSignIn, { replace: true }),
          openAdvanced: () => setAdvancedOptionsOpen(true),
          openRegistration: () => {
            if (!registrationAllowed || loading || switchingAccountId) return;
            if (isAddAccountMode || afterSignIn !== "/nav") {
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
          useSavedAccount: (accountId) => void handleUseSavedAccount(accountId),
        }}
      />
    </AuthEntryFrame>
  );
}
