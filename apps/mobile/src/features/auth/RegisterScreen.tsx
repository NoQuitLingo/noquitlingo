import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  ScrollView,
} from "react-native";
import { useCallback, useState, useEffect, useRef } from "react";
import {
  AuthRuntimeChangedError,
  AuthSessionExpiredError,
  authService,
  getSocialSignInOptions,
  SIGNUP_TERMS_VERSION,
  type RegistrationStatus,
  type SocialProvider,
} from "@lumoralingo/api";
import { useFocusEffect, useNavigation, useRouter } from "expo-router";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useAuthStore, useSettingsStore } from "@lumoralingo/store";
import {
  signupInviteErrorKey,
  socialSignInErrorKey,
  useRetryCountdown,
  type LoginAccountAttempt,
} from "@lumoralingo/shared";
import { SafeAreaView } from "react-native-safe-area-context";
import { RegistrationChallenge } from "../../components/auth/RegistrationChallenge";
import { NativeNoticeCard } from "../../components/ui/NativeNoticeHost";
import {
  dismissNativeNotice,
  showNativeNotice,
  type NativeNoticeText,
} from "../../components/ui/nativeNotice";
import {
  beginMobileLoginAccountAttempt,
  rollbackMobileLoginAccountAttempt,
  syncMobilePreferencesOnce,
} from "../../lib/platform-init";
import { warmAuthenticatedSseHeader } from "../../lib/sseAuthCache";
import { mobileRoutes } from "../../navigation/routes";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../utils/mobileActionFailure";
import { startHomeSetup } from "../nav/useHomeSetup";
import {
  mobileSocialChannel,
  signInWithMobileProvider,
  supportsMobileProvider,
} from "./mobileProviderSignIn";
import { ProviderSignInButtons } from "./ProviderSignInButtons";
import { resolveSignInServer } from "./signInServer";
import { SignupLegalNotice } from "./SignupLegalNotice";
import {
  useSignupInvitationDraft,
  useSignupInvitationPrompt,
} from "./signup-invitation";

const INITIAL_STATUS_RETRY_DELAY = 4_000;
const MAX_STATUS_RETRY_DELAY = 30_000;

type SignupHandoff = {
  email: string;
  userId?: string;
  authenticate: () => Promise<unknown>;
};

export function RegisterScreen({
  addAccount = false,
}: {
  addAccount?: boolean;
}) {
  const { t } = useI18n();
  const passwordLabel = t("auth:register.passwordLabel");
  const passwordHint = t("auth:register.passwordHint");
  const { surfaces, nativeWindFallbacks, colors } = useMobileTheme();
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [pendingProvider, setPendingProvider] = useState<SocialProvider | null>(
    null,
  );
  const [validationError, setValidationError] = useState<string | null>(null);
  const [usernameInvalid, setUsernameInvalid] = useState(false);
  const usernameField = useRef<TextInput>(null);
  const passwordField = useRef<TextInput>(null);
  const confirmPasswordField = useRef<TextInput>(null);

  const sessionScope = useAuthStore((state) => state.sessionScope);
  const router = useRouter();
  const navigation = useNavigation();
  const backendOverrideEnabled = useSettingsStore(
    (state) => state.backendOverrideEnabled,
  );
  const backendBaseUrl = useSettingsStore((state) => state.backendBaseUrl);
  const server = resolveSignInServer(backendOverrideEnabled, backendBaseUrl);
  const origin = server.ok ? server.origin : "";
  const [invite, setInvitation] = useSignupInvitationDraft(origin, addAccount);
  const requestInvitation = useSignupInvitationPrompt(origin);
  const noticeId = useRef<number | undefined>(undefined);
  const clearNotice = useCallback(() => {
    if (noticeId.current === undefined) return;
    dismissNativeNotice(noticeId.current);
    noticeId.current = undefined;
  }, []);
  useFocusEffect(useCallback(() => clearNotice, [clearNotice, origin]));
  const showSignupNotice = useCallback(
    (copy: NativeNoticeText) => {
      clearNotice();
      noticeId.current = showNativeNotice({
        message: copy,
        tone: "warning",
        singleLine: true,
      });
    },
    [clearNotice],
  );
  const [availability, setAvailability] = useState<{
    origin: string;
    status: RegistrationStatus | null;
    invitedProviders?: SocialProvider[];
  } | null>(null);
  const result = availability?.origin === origin ? availability : null;
  const settings = result?.status ?? null;
  const statusFailed = !origin || result?.status === null;
  const retry = useRetryCountdown(
    `${origin}:${sessionScope ?? "signup"}`,
    settings?.retry_after_seconds ?? 0,
  );
  const [statusReload, setStatusReload] = useState(0);
  const statusCheckPending = useRef(true);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [challengeAttempt, setChallengeAttempt] = useState(0);
  const statusIsCurrent = useRef<() => boolean>(() => false);
  const submission = useRef<{
    controller: AbortController;
    handoffOrigin?: string;
  } | null>(null);
  useEffect(
    () => () => submission.current?.controller.abort(),
    [addAccount, origin],
  );
  useEffect(() => {
    // The submit's own account binding must not reload the outgoing form.
    if (submission.current?.handoffOrigin === origin) return;
    setAvailability(null);
    setTurnstileToken(null);
    if (!origin) return;
    const controller = new AbortController();
    const { signal } = controller;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = INITIAL_STATUS_RETRY_DELAY;

    function scheduleStatusCheck() {
      retryTimer = setTimeout(() => {
        if (
          !navigation.isFocused() ||
          !focusManager.isFocused() ||
          !onlineManager.isOnline()
        ) {
          scheduleStatusCheck();
          return;
        }
        retryDelay = Math.min(retryDelay * 2, MAX_STATUS_RETRY_DELAY);
        void checkStatus();
      }, retryDelay);
    }

    async function checkStatus() {
      statusCheckPending.current = true;
      const isCurrent = authService.captureRuntimeGuard();
      statusIsCurrent.current = () => !signal.aborted && isCurrent();
      try {
        const status = await authService.checkRegistrationStatus({
          origin,
          signal,
        });
        if (signal.aborted) return;
        const channel = mobileSocialChannel();
        // Invited provider signup is independent of the email challenge.
        const options =
          channel && !status.registration_allowed
            ? await getSocialSignInOptions(origin, channel, signal).catch(
                () => null,
              )
            : null;
        const supported = options?.providerInviteSignupAvailable
          ? await Promise.all(
              options.providers.map(async (provider) =>
                (await supportsMobileProvider(provider).catch(() => false))
                  ? provider
                  : null,
              ),
            )
          : [];
        if (signal.aborted) return;
        setAvailability({
          origin,
          status,
          invitedProviders: supported.filter((provider) => provider !== null),
        });
        if (
          (status.registration_allowed || status.invite_signup_available) &&
          status.retry_after_seconds > 0 &&
          !submission.current &&
          isCurrent() &&
          navigation.isFocused()
        ) {
          showSignupNotice(
            message("auth:verification.wait", {
              seconds: Math.ceil(status.retry_after_seconds),
            }),
          );
        }
      } catch {
        if (signal.aborted) return;
        setAvailability({ origin, status: null });
        scheduleStatusCheck();
      } finally {
        if (!signal.aborted) statusCheckPending.current = false;
      }
    }

    void checkStatus();
    return () => {
      controller.abort();
      clearTimeout(retryTimer);
    };
  }, [navigation, origin, sessionScope, showSignupNotice, statusReload]);

  const submitSignup = async (
    request: (signal: AbortSignal) => Promise<SignupHandoff | null>,
    provider: SocialProvider | null = null,
  ) => {
    if (
      statusCheckPending.current ||
      submission.current ||
      (!provider && retry.retrySeconds > 0)
    )
      return;
    const isStatusCurrent = statusIsCurrent.current;
    if (!isStatusCurrent()) {
      statusCheckPending.current = true;
      setStatusReload((value) => value + 1);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    submission.current = { controller };
    Keyboard.dismiss();
    setLoading(true);
    setPendingProvider(provider);
    setValidationError(null);
    clearNotice();
    // An email signup's bot proof is single-use even if signup fails.
    if (!provider) setTurnstileToken(null);
    let loginAttempt: LoginAccountAttempt | null = null;
    let requiresVerification = false;
    let leavingSignup = false;
    try {
      // Finish signup against the selected server before binding a saved account.
      const account = await request(signal);
      if (
        !account ||
        signal.aborted ||
        !isStatusCurrent() ||
        !navigation.isFocused()
      )
        return;
      submission.current.handoffOrigin = origin;
      loginAttempt = await beginMobileLoginAccountAttempt({
        email: account.email,
        backendBaseUrl: origin,
      });
      if (signal.aborted) throw new AuthRuntimeChangedError();
      await account.authenticate();
      const { user, sessionScope: verifiedScope } = useAuthStore.getState();
      if (
        !user ||
        !verifiedScope ||
        (account.userId && user.id !== account.userId)
      )
        throw new AuthSessionExpiredError();
      startHomeSetup(verifiedScope);
      setInvitation();
      requiresVerification = Boolean(
        user.email_verification_required && user.is_verified !== true,
      );
      leavingSignup = !addAccount || navigation.isFocused();
    } catch (error) {
      if (loginAttempt) {
        await rollbackMobileLoginAccountAttempt(loginAttempt).catch(
          (rollbackError) => {
            reportMobileActionFailure(rollbackError, {
              operation: "auth.register.rollback",
              severity: "warning",
            });
          },
        );
      }
      if (
        !signal.aborted &&
        !(error instanceof AuthRuntimeChangedError) &&
        (loginAttempt || isStatusCurrent()) &&
        navigation.isFocused()
      ) {
        const inviteError = signupInviteErrorKey(error);
        if (inviteError) setInvitation();
        const seconds = !inviteError && !provider ? retry.fail(error) : 0;
        showSignupNotice(
          seconds > 0
            ? message("auth:verification.wait", { seconds })
            : inviteError
              ? message(inviteError)
              : provider
                ? message(socialSignInErrorKey(error))
                : getMobileActionFailureFeedback(
                    error,
                    {
                      titleDescriptor: message(
                        "auth:register.errors.accountTitle",
                      ),
                      messageDescriptor: message(
                        "auth:register.errors.accountMessage",
                      ),
                    },
                    { operation: "auth.register" },
                  ).messageDescriptor,
        );
      }
      return;
    } finally {
      if (!leavingSignup) {
        submission.current = null;
        if (!provider) {
          setTurnstileToken(null);
          setChallengeAttempt((value) => value + 1);
        }
        if (!statusIsCurrent.current()) setStatusReload((value) => value + 1);
        setPendingProvider(null);
        setLoading(false);
      }
    }

    void syncMobilePreferencesOnce().catch((error) => {
      reportMobileActionFailure(error, {
        operation: "auth.register.preferences",
        severity: "warning",
      });
    });
    void warmAuthenticatedSseHeader();
    // The root auth guard routes signed-out signup once the user is published.
    if (!addAccount || !leavingSignup) return;
    if (requiresVerification) {
      router.replace("/auth/verify-email");
    } else {
      router.dismissTo(mobileRoutes.tabHome() as never);
    }
  };

  const handleLoginLink = () => {
    if (addAccount) {
      router.dismissTo(mobileRoutes.authAddAccount() as never);
    } else if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/auth/login");
    }
  };

  const emailInviteSignup = settings?.invite_signup_available === true;
  const emailSignup =
    settings?.registration_allowed === true || emailInviteSignup;
  const invitedProviders = result?.invitedProviders ?? [];
  const inviteRequired = emailInviteSignup || invitedProviders.length > 0;
  const registrationOpen = emailSignup || inviteRequired;
  const signupDisabled = loading || (inviteRequired && !invite);
  const createDisabled =
    signupDisabled ||
    retry.retrySeconds > 0 ||
    (settings?.turnstile_required === true && !turnstileToken);

  const enterInvitation = async () => {
    if (loading || !inviteRequired) return;
    const code = await requestInvitation();
    if (code) {
      clearNotice();
      setInvitation(code);
    }
  };

  const handleRegister = async () => {
    if (!emailSignup || createDisabled) return;
    const accountEmail = email.trim();
    const accountUsername = username.trim();
    if (!accountEmail || !password || !confirmPassword) {
      setValidationError(t("auth:register.errors.requiredFields"));
      return;
    }
    if (accountUsername && !/^[A-Za-z0-9_-]{3,50}$/.test(accountUsername)) {
      setValidationError(null);
      setUsernameInvalid(true);
      return;
    }
    if (password !== confirmPassword) {
      setValidationError(t("auth:register.errors.passwordMismatch"));
      return;
    }
    if (password.length < 8) {
      setValidationError(t("auth:register.errors.passwordTooShort"));
      return;
    }

    await submitSignup(async () => {
      await authService.register(
        {
          email: accountEmail,
          password,
          username: accountUsername || null,
          turnstile_token: turnstileToken,
          terms_version: SIGNUP_TERMS_VERSION,
          ...(emailInviteSignup && { invitation_code: invite }),
        },
        origin,
      );
      return {
        email: accountEmail,
        authenticate: () =>
          useAuthStore.getState().login(accountEmail, password),
      };
    });
  };

  const handleProviderSignup = async (provider: SocialProvider) => {
    if (signupDisabled || !invitedProviders.includes(provider)) return;
    await submitSignup(async (signal) => {
      const session = await signInWithMobileProvider(origin, provider, signal, {
        termsVersion: SIGNUP_TERMS_VERSION,
        invitationCode: invite,
      });
      return (
        session && {
          email: session.email,
          userId: String(session.user_id),
          authenticate: () =>
            useAuthStore.getState().loginWithProvider(session),
        }
      );
    }, provider);
  };

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas px-6"
      style={surfaces.page}
    >
      {statusFailed ? (
        <View
          style={{ alignItems: "center", paddingTop: 8, paddingHorizontal: 16 }}
        >
          <NativeNoticeCard
            notice={{
              message: message("auth:register.errors.statusCheckFailed"),
              tone: "warning",
            }}
          />
        </View>
      ) : null}
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView
          contentInsetAdjustmentBehavior="never"
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: "center",
            paddingVertical: 24,
          }}
        >
          <View className={registrationOpen ? "mb-6" : "mb-10"}>
            <Text className="text-3xl font-serif text-text-primary">
              {t("auth:register.title")}
            </Text>
            {!registrationOpen && !statusFailed ? (
              <Text
                accessibilityLiveRegion="polite"
                className="mt-2 text-text-secondary"
              >
                {t(
                  settings
                    ? "auth:register.errors.closed"
                    : "auth:register.checkingAvailability",
                )}
              </Text>
            ) : null}
          </View>

          {inviteRequired && !invite ? (
            <TouchableOpacity
              accessibilityRole="button"
              className="mb-4 py-3"
              disabled={loading}
              onPress={() => void enterInvitation()}
            >
              <Text className="text-action-primary-bg">
                {t("auth:register.invitationLabel")}
              </Text>
            </TouchableOpacity>
          ) : null}

          {invitedProviders.length > 0 ? (
            <View className="mb-4 gap-3">
              <SignupLegalNotice />
              <ProviderSignInButtons
                providers={invitedProviders}
                disabled={signupDisabled}
                pending={pendingProvider}
                withPassword={emailSignup}
                signInOnly={false}
                onPress={(provider) => void handleProviderSignup(provider)}
              />
            </View>
          ) : null}

          {emailSignup && settings ? (
            <View className="space-y-4">
              <View>
                <Text className="text-text-secondary text-xs mb-1 uppercase tracking-wider">
                  {t("auth:register.emailLabel")}
                </Text>
                <TextInput
                  className="bg-surface-card border border-border-default rounded-lg p-4 text-text-primary font-mono"
                  style={nativeWindFallbacks.borderDefault}
                  placeholder={t("auth:login.email.placeholder")}
                  placeholderTextColor={colors.text.muted}
                  autoCapitalize="none"
                  keyboardType="email-address"
                  returnKeyType="next"
                  submitBehavior="submit"
                  onSubmitEditing={() => usernameField.current?.focus()}
                  value={email}
                  onChangeText={setEmail}
                />
              </View>

              <View className="mt-4">
                <Text className="text-text-secondary text-xs mb-1 uppercase tracking-wider">
                  {t("auth:register.usernameLabel")}
                </Text>
                <TextInput
                  className="bg-surface-card border border-border-default rounded-lg p-4 text-text-primary font-mono"
                  style={nativeWindFallbacks.borderDefault}
                  accessibilityLabel={t("auth:register.usernameLabel")}
                  placeholder="reader_123"
                  placeholderTextColor={colors.text.muted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  ref={usernameField}
                  returnKeyType="next"
                  submitBehavior="submit"
                  onSubmitEditing={() => passwordField.current?.focus()}
                  value={username}
                  onChangeText={(value) => {
                    setUsername(value);
                    setUsernameInvalid(false);
                  }}
                />
                {usernameInvalid ? (
                  <Text
                    accessibilityLiveRegion="polite"
                    accessibilityRole="alert"
                    className="text-action-destructive-bg text-sm mt-2"
                  >
                    {t("auth:register.errors.invalidUsername")}
                  </Text>
                ) : null}
              </View>

              <View className="mt-4">
                <Text className="text-text-secondary text-xs mb-1 uppercase tracking-wider">
                  {passwordLabel}
                </Text>
                <TextInput
                  className="bg-surface-card border border-border-default rounded-lg p-4 text-text-primary font-mono"
                  style={nativeWindFallbacks.borderDefault}
                  accessibilityLabel={passwordLabel}
                  accessibilityHint={passwordHint}
                  placeholder={t("auth:register.passwordPlaceholder")}
                  placeholderTextColor={colors.text.muted}
                  ref={passwordField}
                  secureTextEntry
                  returnKeyType="next"
                  submitBehavior="submit"
                  onSubmitEditing={() => confirmPasswordField.current?.focus()}
                  value={password}
                  onChangeText={setPassword}
                />
                <Text className="mt-2 text-sm text-text-secondary">
                  {passwordHint}
                </Text>
              </View>

              <View className="mt-4">
                <Text className="text-text-secondary text-xs mb-1 uppercase tracking-wider">
                  {t("auth:register.confirmPasswordLabel")}
                </Text>
                <TextInput
                  className="bg-surface-card border border-border-default rounded-lg p-4 text-text-primary font-mono"
                  style={nativeWindFallbacks.borderDefault}
                  placeholder={t("auth:register.confirmPasswordPlaceholder")}
                  placeholderTextColor={colors.text.muted}
                  ref={confirmPasswordField}
                  secureTextEntry
                  returnKeyType="done"
                  onSubmitEditing={() => void handleRegister()}
                  value={confirmPassword}
                  onChangeText={setConfirmPassword}
                />
              </View>

              {validationError && (
                <Text
                  accessibilityLiveRegion="polite"
                  accessibilityRole="alert"
                  className="text-action-destructive-bg text-sm mt-2"
                >
                  {validationError}
                </Text>
              )}

              {settings.turnstile_required ? (
                <RegistrationChallenge
                  key={origin}
                  origin={origin}
                  settings={settings}
                  attempt={challengeAttempt}
                  pauseSeconds={retry.retrySeconds}
                  onToken={setTurnstileToken}
                />
              ) : null}

              <TouchableOpacity
                className="p-4 rounded-lg mt-4 items-center"
                style={{
                  backgroundColor:
                    createDisabled && !loading
                      ? colors.surface.subtle
                      : colors.action.primaryBg,
                }}
                accessibilityLabel={t(
                  loading
                    ? "auth:register.actions.creating"
                    : "auth:register.actions.create",
                )}
                accessibilityRole="button"
                accessibilityState={{ disabled: createDisabled, busy: loading }}
                onPress={handleRegister}
                disabled={createDisabled}
              >
                {loading ? (
                  <ActivityIndicator color={colors.action.primaryFg} />
                ) : (
                  <Text
                    className="font-bold uppercase tracking-wider"
                    style={{
                      color: createDisabled
                        ? colors.text.muted
                        : colors.action.primaryFg,
                    }}
                  >
                    {t("auth:register.actions.create")}
                  </Text>
                )}
              </TouchableOpacity>
              <View className="mt-3">
                <SignupLegalNotice />
              </View>
            </View>
          ) : null}

          <TouchableOpacity
            className="mt-6 items-center py-2"
            accessibilityRole="button"
            disabled={loading}
            onPress={handleLoginLink}
          >
            <Text className="text-text-secondary">
              {registrationOpen
                ? `${t("auth:register.existingAccount")} `
                : null}
              <Text className="text-action-primary-bg">
                {t(
                  registrationOpen
                    ? "auth:register.actions.signIn"
                    : "auth:register.actions.backToSignIn",
                )}
              </Text>
            </Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
