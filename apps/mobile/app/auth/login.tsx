import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import {
  ApiError,
  AuthRuntimeChangedError,
  AuthSessionExpiredError,
  authService,
  getSocialSignInOptions,
  SIGNUP_TERMS_VERSION,
  type SocialProvider,
  type SocialSignInOptions,
} from "@lumoralingo/api";
import { message, type MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  getReturningLoginBackend,
  getSignInErrorFeedback,
  signupInviteErrorKey,
  socialSignInErrorKey,
  type AccountRegistry,
  type LoginAccountAttempt,
} from "@lumoralingo/shared";
import { useAuthStore, useSettingsStore } from "@lumoralingo/store";

import {
  dismissNativeNotice,
  showNativeNotice,
} from "../../src/components/ui/nativeNotice";
import { LoginSurface } from "../../src/features/auth/LoginSurface";
import { ProviderSignInButtons } from "../../src/features/auth/ProviderSignInButtons";
import { SignupLegalNotice } from "../../src/features/auth/SignupLegalNotice";
import {
  mobileSocialChannel,
  signInWithMobileProvider,
  supportsMobileProvider,
} from "../../src/features/auth/mobileProviderSignIn";
import { resolveSignInServer } from "../../src/features/auth/signInServer";
import {
  useSignupInvitationDraft,
  useSignupInvitationPrompt,
} from "../../src/features/auth/signup-invitation";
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
  const [providerDiscovery, setProviderDiscovery] = useState<
    (SocialSignInOptions & { origin: string }) | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const signInNoticeId = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      providerAbort.current?.abort();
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
  const [advancedDismissPending, setAdvancedDismissPending] = useState(false);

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
  const signedIn = useAuthStore((state) => Boolean(state.user));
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
  const selectedServer = resolveSignInServer(
    backendOverrideEnabled,
    backendBaseUrl,
  );
  const discoveryOrigin = isReauthenticationMode
    ? authService.getBaseUrl()
    : selectedServer.ok
      ? selectedServer.origin
      : "";
  const requiredProvider = reauthenticationUser?.passwordless_provider;

  useEffect(() => {
    setProviderDiscovery(null);
    if (!discoveryOrigin || isReauthenticationMode) return;
    const controller = new AbortController();
    const { signal } = controller;
    const channel = mobileSocialChannel();

    async function discover() {
      const options = channel
        ? await getSocialSignInOptions(discoveryOrigin, channel, signal).catch(
            () => null,
          )
        : null;
      if (signal.aborted) return;

      const supported = await Promise.all(
        (options?.providers ?? []).map(async (name) =>
          (await supportsMobileProvider(name).catch(() => false)) ? name : null,
        ),
      );
      if (signal.aborted) return;
      setProviderDiscovery({
        origin: discoveryOrigin,
        providers: supported.filter((name) => name !== null),
        providerRegistrationAllowed:
          options?.providerRegistrationAllowed ?? null,
        emailRegistrationAllowed: options?.emailRegistrationAllowed ?? null,
        emailInviteSignupAvailable: options?.emailInviteSignupAvailable,
        providerInviteSignupAvailable: options?.providerInviteSignupAvailable,
      });

      // Older servers may not advertise policies in provider discovery.
      if (options?.emailRegistrationAllowed == null) {
        try {
          const status = await authService.checkRegistrationStatus({
            origin: discoveryOrigin,
            signal,
          });
          if (!signal.aborted)
            setProviderDiscovery((current) =>
              current?.origin === discoveryOrigin
                ? {
                    ...current,
                    emailRegistrationAllowed: status.registration_allowed,
                    emailInviteSignupAvailable:
                      status.invite_signup_available === true,
                  }
                : current,
            );
        } catch {
          // Password sign-in remains available; no sign-up policy was confirmed.
        }
      }
    }

    void discover();
    return () => controller.abort();
  }, [discoveryOrigin, isReauthenticationMode]);
  const signInOptions =
    providerDiscovery?.origin === discoveryOrigin && !isReauthenticationMode
      ? providerDiscovery
      : null;
  const providers = requiredProvider
    ? [requiredProvider]
    : (signInOptions?.providers ?? []);
  const [invitationCode, setInvitation] = useSignupInvitationDraft(
    isReauthenticationMode ? "" : discoveryOrigin,
    isAddAccountMode,
  );
  const providerInvitationCode = signInOptions?.providerInviteSignupAvailable
    ? invitationCode
    : undefined;
  const providerMayCreateAccount =
    !isReauthenticationMode &&
    providers.length > 0 &&
    (signInOptions?.providerRegistrationAllowed !== false ||
      Boolean(providerInvitationCode));
  const inviteSignupAvailable =
    signInOptions?.emailRegistrationAllowed === false &&
    signInOptions.providerRegistrationAllowed !== true &&
    (signInOptions.emailInviteSignupAvailable === true ||
      (signInOptions.providerInviteSignupAvailable === true &&
        providers.length > 0));
  const canPromptForInvitation =
    inviteSignupAvailable &&
    !advancedOptionsOpen &&
    !advancedDismissPending &&
    !loading &&
    !switchingAccountId &&
    (!signedIn || isAddAccountMode);
  const requestInvitation = useSignupInvitationPrompt(
    canPromptForInvitation ? discoveryOrigin : "",
  );
  const promptedServers = useRef(new Set<string>());
  const enterInvitation = useCallback(async () => {
    const code = await requestInvitation({ cancelToSignIn: true });
    if (!code) return;
    setInvitation(code);
    if (signInNoticeId.current !== undefined) {
      dismissNativeNotice(signInNoticeId.current);
      signInNoticeId.current = undefined;
    }
  }, [requestInvitation, setInvitation]);
  useFocusEffect(
    useCallback(() => {
      if (
        !canPromptForInvitation ||
        isAddAccountMode ||
        promptedServers.current.has(discoveryOrigin)
      )
        return;

      promptedServers.current.add(discoveryOrigin);
      if (!invitationCode) void enterInvitation();
    }, [
      canPromptForInvitation,
      discoveryOrigin,
      enterInvitation,
      invitationCode,
      isAddAccountMode,
    ]),
  );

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
    if (!isAddAccountMode && !serverChanged) {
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
    const redirect = getMobileLoginSuccessRedirect({
      mode: routeMode,
      returnTo: params.returnTo,
    });
    if (redirect) {
      if (isReauthenticationMode) router.dismissTo(redirect as never);
      else router.replace(redirect as never);
    }
  };

  const handleProviderLogin = async (provider: SocialProvider) => {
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
    let attempt: LoginAccountAttempt | null = null;
    try {
      const session = await signInWithMobileProvider(
        discoveryOrigin,
        provider,
        controller.signal,
        {
          expectedUserId: reauthenticationUser?.id,
          invitationCode: providerInvitationCode,
          termsVersion: providerMayCreateAccount
            ? SIGNUP_TERMS_VERSION
            : undefined,
        },
      );
      if (
        !session ||
        controller.signal.aborted ||
        !current() ||
        !navigation.isFocused()
      )
        return;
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
        if (providerInvitationCode && signupInviteErrorKey(failure))
          setInvitation();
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
      if (!controller.signal.aborted) {
        setPendingProvider(null);
        setLoading(false);
      }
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
    if (loading || switchingAccountId || providerAbort.current) {
      return;
    }

    setError(null);
    setConnectionError(null);
    setSavedAccountError(null);
    setSwitchingAccountId(accountId);
    try {
      await activateMobileAccountById(accountId);
      await refreshUser();
      setInvitation();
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
      providerOnly={Boolean(requiredProvider)}
      providerPending={pendingProvider !== null}
      showCreateAccount={
        signInOptions?.emailRegistrationAllowed === true ||
        (signInOptions?.emailInviteSignupAvailable === true &&
          Boolean(invitationCode))
      }
      signupNotice={providerMayCreateAccount ? <SignupLegalNotice /> : null}
      providerButtons={
        providers.length ? (
          <ProviderSignInButtons
            providers={providers}
            disabled={loading || Boolean(switchingAccountId)}
            pending={pendingProvider}
            withPassword={!requiredProvider}
            signInOnly={!providerMayCreateAccount}
            onPress={(provider) => void handleProviderLogin(provider)}
          />
        ) : null
      }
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
          // On iOS wait until the server settings modal has left the screen.
          if (Platform.OS === "ios" && advancedOptionsOpen)
            setAdvancedDismissPending(true);
          setAdvancedOptionsOpen(false);
          setSavedAccountError(null);
        },
        afterAdvancedDismiss: () => setAdvancedDismissPending(false),
        enterInvitation:
          inviteSignupAvailable && !invitationCode
            ? () => void enterInvitation()
            : undefined,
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
          setServerChanged(true);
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
