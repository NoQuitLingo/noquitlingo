import { useEffect, useRef, useState } from "react";
import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import {
  ApiError,
  AuthRuntimeChangedError,
  AuthSessionExpiredError,
  RequestTimeoutError,
  authService,
  SIGNUP_TERMS_VERSION,
  type SocialProvider,
} from "@noquitlingo/api";
import { message, type MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  getReturningLoginBackend,
  getSignInErrorFeedback,
  normalizeBackendOrigin,
  signupInviteErrorKey,
  socialSignInErrorKey,
  type AccountRegistry,
  type LoginAccountAttempt,
} from "@noquitlingo/shared";
import { useAuthStore, useSettingsStore } from "@noquitlingo/store";

import {
  dismissNativeNotice,
  showNativeNotice,
} from "../../src/components/ui/nativeNotice";
import { LoginSurface } from "../../src/features/auth/LoginSurface";
import { ProviderSignInButtons } from "../../src/features/auth/ProviderSignInButtons";
import { SignupLegalNotice } from "../../src/features/auth/SignupLegalNotice";
import { WelcomeArtwork } from "../../src/features/auth/WelcomeArtwork";
import {
  signInWithMobileProvider,
  type ProviderInvitation,
} from "../../src/features/auth/mobileProviderSignIn";
import { resolveSignInServer } from "../../src/features/auth/signInServer";
import {
  useSignupInvitationDraft,
  SignupInvitationEntry,
} from "../../src/features/auth/signup-invitation";
import { useSignInDiscovery } from "../../src/features/auth/use-sign-in-discovery";
import { startHomeSetup } from "../../src/features/nav/useHomeSetup";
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
  const [pendingProvider, setPendingProvider] = useState<SocialProvider | null>(
    null,
  );
  const providerAbort = useRef<AbortController | null>(null);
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
  const [serverChanged, setServerChanged] = useState(false);
  const [savedSignInOrigin, setSavedSignInOrigin] = useState<string | null>(
    null,
  );
  const [signupStep, setSignupStep] = useState<
    "welcome" | "invitation" | "methods" | ProviderInvitation
  >("welcome");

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
  const [reauthenticationUser] = useState(() =>
    isReauthenticationMode ? useAuthStore.getState().user : null,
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
  const navigation = useNavigation();
  // A saved profile targets its own deployment without rewriting the manual server preference.
  const selectedServer = savedSignInOrigin
    ? { ok: true as const, origin: savedSignInOrigin }
    : resolveSignInServer(backendOverrideEnabled, backendBaseUrl);
  const discoveryOrigin =
    !isReauthenticationMode && selectedServer.ok ? selectedServer.origin : "";
  const providerOrigin = isReauthenticationMode
    ? authService.getBaseUrl()
    : discoveryOrigin;
  const requiredProvider = reauthenticationUser?.passwordless_provider;
  const signInOptions = useSignInDiscovery(discoveryOrigin, isAddAccountMode);
  const providers = requiredProvider
    ? [requiredProvider]
    : (signInOptions?.providers ?? []);
  const [invitationCode, setInvitation] = useSignupInvitationDraft(
    discoveryOrigin,
    isAddAccountMode,
  );
  const emailSignup =
    signInOptions?.emailRegistrationAllowed === true ||
    signInOptions?.emailInviteSignupAvailable === true;
  const providerSignup =
    providers.length > 0 &&
    (signInOptions?.providerRegistrationAllowed === true ||
      signInOptions?.providerInviteSignupAvailable === true);
  const acceptsInvites =
    signInOptions?.emailInviteSignupAvailable === true ||
    (providerSignup && signInOptions?.providerInviteSignupAvailable === true);
  const choosingSignup =
    signupStep === "methods" &&
    providerSignup &&
    (!acceptsInvites || Boolean(invitationCode));
  const providerInvitationCode =
    choosingSignup && signInOptions?.providerInviteSignupAvailable
      ? invitationCode
      : undefined;
  const providerMayCreateAccount =
    !isReauthenticationMode &&
    providers.length > 0 &&
    (signInOptions?.providerRegistrationAllowed === true ||
      Boolean(providerInvitationCode));
  const continuationAvailable =
    !isReauthenticationMode &&
    signInOptions?.providerInviteSignupAvailable === true &&
    signInOptions.inviteContinuationAvailable === true;
  useEffect(() => {
    setSignupStep("welcome");
    return () => providerAbort.current?.abort();
  }, [discoveryOrigin, routeMode]);

  const cancelSignup = () => {
    setSignupStep("welcome");
    setInvitation();
    setError(null);
  };

  const openEmailRegistration = () => {
    router.push(
      (isAddAccountMode
        ? mobileRoutes.authAddAccountRegister()
        : mobileRoutes.authRegister()) as never,
    );
  };

  const openRegistration = () => {
    if (loading || switchingAccountId || isReauthenticationMode) return;
    setError(null);
    setPassword("");
    if (choosingSignup) {
      if (emailSignup) openEmailRegistration();
    } else if (acceptsInvites) {
      setInvitation();
      setSignupStep("invitation");
    } else if (providerSignup) {
      setSignupStep("methods");
    } else if (emailSignup) {
      openEmailRegistration();
    }
  };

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

  const resolveTargetBackendOrigin = async () => {
    if (!isAddAccountMode && !serverChanged && !savedSignInOrigin) {
      // Do not let a slow initial registry read turn a returning login into a
      // fresh connection on a different build default.
      const current = authService.captureRuntimeGuard();
      const registry =
        savedAccountRegistry ?? (await readMobileAccountRegistry());
      if (!current()) throw new AuthRuntimeChangedError();
      const saved = getReturningLoginBackend(registry, email);
      if (saved) return saved;
    }
    if ("reason" in selectedServer) {
      throw new SignInConfigurationError(
        selectedServer.reason === "empty"
          ? "auth:login.errors.serverAddressMissing"
          : "auth:login.errors.serverAddressInvalid",
      );
    }
    return selectedServer.origin;
  };

  const navigateAfterLogin = () => {
    invalidateAuthenticatedSseHeader();
    void warmAuthenticatedSseHeader();
    const { user } = useAuthStore.getState();
    const redirect = getMobileLoginSuccessRedirect({
      mode: routeMode,
      returnTo: params.returnTo,
      requiresVerification:
        user?.email_verification_required === true && user.is_verified !== true,
    });
    if (redirect) {
      if (isReauthenticationMode) router.dismissTo(redirect as never);
      else router.replace(redirect as never);
    }
  };

  const handleProviderLogin = async (
    provider: SocialProvider,
    resume?: { invitation: ProviderInvitation; code: string },
  ) => {
    if (loading || switchingAccountId || providerAbort.current) return;
    const controller = new AbortController();
    providerAbort.current = controller;
    const current = authService.captureLocalAdmissionGuard();
    setLoading(true);
    setPendingProvider(provider);
    setError(null);
    setSavedAccountError(null);
    if (signInNoticeId.current !== undefined)
      dismissNativeNotice(signInNoticeId.current);
    const canContinue = () =>
      current() && navigation.isFocused() && !controller.signal.aborted;
    const offerSignup = (invitation: ProviderInvitation) => {
      if (!canContinue()) return;
      setInvitation();
      setSignupStep(invitation);
    };
    let attempt: LoginAccountAttempt | null = null;
    try {
      const session = resume
        ? await resume.invitation.complete(resume.code, controller.signal)
        : await signInWithMobileProvider(
            providerOrigin,
            provider,
            controller.signal,
            {
              expectedUserId: reauthenticationUser?.id,
              invitationCode: providerInvitationCode,
              termsVersion: providerMayCreateAccount
                ? SIGNUP_TERMS_VERSION
                : undefined,
              onInvitationRequired: continuationAvailable
                ? offerSignup
                : undefined,
            },
          );
      if (!session || !canContinue()) return;
      if (isReauthenticationMode && !reauthenticationScope)
        throw new AuthRuntimeChangedError();
      if (!isReauthenticationMode) {
        attempt = await beginMobileLoginAccountAttempt({
          email: session.email,
          backendBaseUrl: session.origin,
        });
        if (controller.signal.aborted) throw new AuthRuntimeChangedError();
        setBackendOverrideEnabled(backendOverrideEnabled);
        setBackendBaseUrl(backendBaseUrl.trim());
      }
      await useAuthStore
        .getState()
        .loginWithProvider(
          session,
          reauthenticationScope ?? undefined,
          session.account_created && !isReauthenticationMode
            ? startHomeSetup
            : undefined,
        );
      const { user, sessionScope } = useAuthStore.getState();
      if (!user || !sessionScope || user.id !== String(session.user_id))
        throw new AuthSessionExpiredError();
      setInvitation();
      // The account is already admitted. A preference sync failure is not a login failure.
      void syncMobilePreferencesOnce().catch((error) =>
        reportMobileActionFailure(error, {
          operation: "auth.social.preferences",
          severity: "warning",
        }),
      );
      if (!controller.signal.aborted) navigateAfterLogin();
    } catch (failure) {
      if (attempt)
        await rollbackMobileLoginAccountAttempt(attempt).catch((error) =>
          reportMobileActionFailure(error, {
            operation: "auth.social.rollback",
            severity: "warning",
          }),
        );
      if (
        !controller.signal.aborted &&
        !(failure instanceof AuthRuntimeChangedError)
      ) {
        if (resume && !attempt) {
          if (
            signupInviteErrorKey(failure) ||
            (failure instanceof ApiError && failure.status === 429)
          )
            throw failure;
          cancelSignup();
        }
        if (providerInvitationCode && signupInviteErrorKey(failure)) {
          setInvitation();
          setSignupStep("invitation");
        }
        const key = socialSignInErrorKey(failure);
        signInNoticeId.current = showNativeNotice({
          message: message(
            key === "auth:social.registrationClosed" &&
              signInOptions?.emailRegistrationAllowed === false
              ? "auth:register.errors.closed"
              : key,
          ),
          tone: "warning",
          placement: "top",
          dedupeKey: "auth.social.failed",
        });
      }
    } finally {
      providerAbort.current = null;
      setPendingProvider(null);
      setLoading(false);
    }
  };

  const handleLogin = async () => {
    if (
      !email ||
      !password ||
      loading ||
      switchingAccountId ||
      providerAbort.current
    )
      return;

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
        const targetBackendOrigin = await resolveTargetBackendOrigin();
        loginAttempt = await beginMobileLoginAccountAttempt({
          email: email.trim(),
          backendBaseUrl: targetBackendOrigin,
        });

        setBackendOverrideEnabled(backendOverrideEnabled);
        setBackendBaseUrl(backendBaseUrl.trim());

        await login(email, password);
        setInvitation();
        await syncMobilePreferencesOnce();
      }
      navigateAfterLogin();
    } catch (caughtError: unknown) {
      if (caughtError instanceof AuthRuntimeChangedError) return;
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
            message:
              caughtError instanceof RequestTimeoutError
                ? message("auth:login.errors.timeout")
                : serverUnavailable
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

  const savedAccounts =
    savedAccountRegistry?.accounts.map((account) => ({
      ...account,
      signedOut:
        !savedAccountRegistry.tokensByAccountId[account.id]?.accessToken,
    })) ?? [];

  const handleUseSavedAccount = async (accountId: string) => {
    if (loading || switchingAccountId || providerAbort.current) {
      return;
    }

    const account = savedAccounts.find((item) => item.id === accountId);
    if (!account) return;
    setError(null);
    setConnectionError(null);
    setSavedAccountError(null);
    setSwitchingAccountId(accountId);
    try {
      // Don't retire a live account just to prefill another account's form.
      if (!account.signedOut) {
        const registry = await activateMobileAccountById(accountId);
        if (registry.activeAccountId !== accountId) {
          setSavedAccountRegistry(registry);
          setSavedAccountError(t("auth:login.errors.savedSessionUnavailable"));
          return;
        }
        const current = authService.captureLocalAdmissionGuard();
        await refreshUser();
        if (!current() || !navigation.isFocused()) return;
        const { user, sessionScope } = useAuthStore.getState();
        if (user && sessionScope) {
          setInvitation();
          const target =
            authService.getReauthenticationEpisode() !== null
              ? mobileRoutes.authReauthenticate()
              : mobileRoutes.tabHome();
          router.replace(target as never);
          return;
        }
        // Refresh may have cleared expired credentials since activation.
        const refreshed = await readMobileAccountRegistry();
        if (!current() || !navigation.isFocused()) return;
        setSavedAccountRegistry(refreshed);
      }
      const origin = normalizeBackendOrigin(
        account.backendBaseUrl || detectExpoApiBaseUrl(),
      );
      setSavedSignInOrigin(origin);
      setEmail(account.email);
      setPassword("");
      setAdvancedOptionsOpen(false);
      return "sign-in" as const;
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

  if (signupStep === "invitation" || typeof signupStep === "object") {
    const invitation = typeof signupStep === "object" ? signupStep : null;
    return (
      <SignupInvitationEntry
        key={discoveryOrigin}
        origin={discoveryOrigin}
        provider={invitation?.provider}
        rejected={invitation?.rejectedCode}
        onCancel={cancelSignup}
        onSubmit={(code) => {
          if (invitation)
            return handleProviderLogin(invitation.provider, {
              invitation,
              code,
            });
          setInvitation(code);
          if (providerSignup) setSignupStep("methods");
          else {
            setSignupStep("welcome");
            openEmailRegistration();
          }
        }}
      />
    );
  }

  return (
    <LoginSurface
      providerOnly={Boolean(requiredProvider)}
      providerPending={pendingProvider !== null}
      choosingSignup={choosingSignup}
      requiresInvite={acceptsInvites}
      allowEmailSignup={emailSignup}
      onCancelSignup={cancelSignup}
      onBackToMethods={() => {
        if (savedSignInOrigin) {
          setSavedSignInOrigin(null);
          setEmail("");
        }
      }}
      showCreateAccount={
        !choosingSignup &&
        !isReauthenticationMode &&
        (emailSignup || providerSignup)
      }
      welcomeArtwork={
        <WelcomeArtwork
          paused={advancedOptionsOpen || loading || Boolean(switchingAccountId)}
        />
      }
      signupNotice={providerMayCreateAccount ? <SignupLegalNotice /> : null}
      providerButtons={
        providers.length ? (
          <ProviderSignInButtons
            providers={providers}
            disabled={loading || Boolean(switchingAccountId)}
            pending={pendingProvider}
            signInOnly={!providerMayCreateAccount}
            onPress={(provider) => void handleProviderLogin(provider)}
          />
        ) : null
      }
      state={{
        activeSavedAccountId: savedAccountRegistry?.activeAccountId ?? null,
        advancedOpen: advancedOptionsOpen,
        backendBaseUrl: savedSignInOrigin ?? backendBaseUrl,
        backendOverrideEnabled: savedSignInOrigin
          ? savedSignInOrigin !== detectExpoApiBaseUrl()
          : backendOverrideEnabled,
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
        openRegistration,
        selectBackendMode: (custom) => {
          setPassword("");
          setError(null);
          setSavedSignInOrigin(null);
          setServerChanged(true);
          setConnectionError(null);
          setBackendOverrideEnabled(custom);
        },
        submit: () => void handleLogin(),
        useSavedAccount: handleUseSavedAccount,
      }}
    />
  );
}

export default LoginScreen;
