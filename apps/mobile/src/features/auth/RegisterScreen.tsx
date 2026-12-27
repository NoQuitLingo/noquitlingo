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
  SIGNUP_TERMS_VERSION,
  type RegistrationStatus,
} from "@noquitlingo/api";
import { useFocusEffect, useNavigation, useRouter } from "expo-router";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { message } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { useAuthStore, useSettingsStore } from "@noquitlingo/store";
import {
  signupInviteErrorKey,
  useRetryCountdown,
  type LoginAccountAttempt,
} from "@noquitlingo/shared";
import { SafeAreaView } from "react-native-safe-area-context";
import { RegistrationChallenge } from "../../components/auth/RegistrationChallenge";
import { ReadFailureRow } from "../../components/ui/ReadFailureRow";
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
import { resolveSignInServer } from "./signInServer";
import { useRegistrationChecks } from "./use-sign-in-discovery";
import { SignupLegalNotice } from "./SignupLegalNotice";
import {
  useSignupInvitationDraft,
  useSignupInvitationPrompt,
} from "./signup-invitation";

const STATUS_RETRY_DELAY = 4_000;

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
  const [pendingLogin, setPendingLogin] = useState<{
    email: string;
    origin: string;
    current: () => boolean;
  } | null>(null);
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
  const checks = useRegistrationChecks();
  const [availability, setAvailability] = useState<{
    origin: string;
    status: RegistrationStatus | null;
  } | null>(() => {
    const status = checks.peek(origin, addAccount);
    return status ? { origin, status } : null;
  });
  const result = availability?.origin === origin ? availability : null;
  const settings = result?.status ?? null;
  const statusFailed = !origin || result?.status === null;
  const retry = useRetryCountdown(
    `${origin}:${sessionScope ?? "signup"}`,
    settings?.retry_after_seconds ?? 0,
  );
  const [statusReload, setStatusReload] = useState(0);
  const statusCheckPending = useRef(true);
  const retryStatus = useCallback(() => {
    if (statusCheckPending.current || !navigation.isFocused()) return;
    statusCheckPending.current = true;
    setStatusReload((value) => value + 1);
  }, [navigation]);
  const [rechecking, setRechecking] = useState(false);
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
    if (pendingLogin || submission.current?.handoffOrigin === origin) return;
    setTurnstileToken(null);
    if (!origin) {
      setAvailability(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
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
        void checkStatus(false);
      }, STATUS_RETRY_DELAY);
    }

    async function checkStatus(allowRetry = true) {
      statusCheckPending.current = true;
      const cached = checks.peek(origin, addAccount);
      if (!cached) {
        setAvailability((previous) =>
          previous?.origin === origin && !previous.status ? previous : null,
        );
        setRechecking(true);
      }
      const isCurrent = authService.captureRuntimeGuard();
      statusIsCurrent.current = () => !signal.aborted && isCurrent();
      try {
        const status = cached ?? (await checks.read(origin, addAccount));
        if (signal.aborted) return;
        setAvailability({ origin, status });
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
        if (allowRetry) scheduleStatusCheck();
      } finally {
        if (!signal.aborted) {
          statusCheckPending.current = false;
          setRechecking(false);
        }
      }
    }

    void checkStatus();
    return () => {
      controller.abort();
      clearTimeout(retryTimer);
    };
  }, [
    addAccount,
    checks,
    navigation,
    origin,
    pendingLogin,
    sessionScope,
    showSignupNotice,
    statusReload,
  ]);

  const submitSignup = async (
    accountEmail: string,
    accountUsername?: string,
  ) => {
    if (
      (!pendingLogin && statusCheckPending.current) ||
      submission.current ||
      retry.retrySeconds > 0 ||
      !navigation.isFocused()
    )
      return;
    const isStatusCurrent = statusIsCurrent.current;
    if (!pendingLogin && !isStatusCurrent()) {
      statusCheckPending.current = true;
      setStatusReload((value) => value + 1);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    submission.current = { controller };
    Keyboard.dismiss();
    setLoading(true);
    setValidationError(null);
    clearNotice();
    // Submission can change the server wait. Neither a cached policy nor a
    // single-use challenge proof should carry over to a new registration.
    checks.clear();
    setTurnstileToken(null);
    let loginAttempt: LoginAccountAttempt | null = null;
    let requiresVerification = false;
    let leavingSignup = false;
    try {
      if (!pendingLogin) {
        // Finish signup against the selected server before binding a saved account.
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
        if (signal.aborted || !isStatusCurrent() || !navigation.isFocused())
          return;
      }
      submission.current.handoffOrigin = origin;
      loginAttempt = await beginMobileLoginAccountAttempt({
        email: accountEmail,
        backendBaseUrl: origin,
      });
      if (signal.aborted) throw new AuthRuntimeChangedError();
      await useAuthStore.getState().login(accountEmail, password);
      const { user, sessionScope: verifiedScope } = useAuthStore.getState();
      if (!user || !verifiedScope) throw new AuthSessionExpiredError();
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
        navigation.isFocused()
      ) {
        if (submission.current.handoffOrigin === origin) {
          // Rolling back the local login does not undo creation or restore the invite.
          setInvitation();
          setPendingLogin({
            email: accountEmail,
            origin,
            current: authService.captureRuntimeGuard(),
          });
          const seconds = retry.fail(error);
          showSignupNotice(
            seconds > 0
              ? message("auth:verification.wait", { seconds })
              : message("auth:session.signInFailed"),
          );
          return;
        }
        if (!isStatusCurrent()) return;
        const inviteError = signupInviteErrorKey(error);
        if (inviteError) setInvitation();
        const seconds = inviteError ? 0 : retry.fail(error);
        showSignupNotice(
          seconds > 0
            ? message("auth:verification.wait", { seconds })
            : inviteError
              ? message(inviteError)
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
        setTurnstileToken(null);
        setChallengeAttempt((value) => value + 1);
        if (!statusIsCurrent.current()) setStatusReload((value) => value + 1);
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

  const handleLoginLink = useCallback(() => {
    const target = addAccount
      ? mobileRoutes.authAddAccount()
      : mobileRoutes.authLogin();
    router.dismissTo(target as never);
  }, [addAccount, router]);

  const emailInviteSignup = settings?.invite_signup_available === true;
  const needsInvitation = !pendingLogin && emailInviteSignup && !invite;
  const registrationOpen =
    settings?.registration_allowed === true || emailInviteSignup;
  // Sign-in discovers eligibility, but direct links can arrive before it does.
  // The draft stays local; only a confirmed policy can enable submission.
  const showForm =
    !!pendingLogin || (Boolean(origin) && (!settings || registrationOpen));
  const checkingStatus = !pendingLogin && !settings && !statusFailed;
  const submitDisabled =
    loading ||
    retry.retrySeconds > 0 ||
    (!pendingLogin &&
      (!registrationOpen ||
        needsInvitation ||
        (settings?.turnstile_required === true && !turnstileToken)));
  const submitLabel = pendingLogin
    ? t(loading ? "auth:login.actions.signingIn" : "auth:login.actions.signIn")
    : t(
        checkingStatus
          ? "auth:register.checkingAvailability"
          : loading
            ? "auth:register.actions.creating"
            : "auth:register.actions.create",
      );

  const requestInvitation = useSignupInvitationPrompt(
    needsInvitation && !loading ? origin : "",
  );
  useFocusEffect(
    useCallback(() => {
      if (!needsInvitation || loading) return;
      void requestInvitation({ onCancel: handleLoginLink }).then((code) => {
        if (!code) return;
        clearNotice();
        setInvitation(code);
      });
    }, [
      clearNotice,
      handleLoginLink,
      loading,
      needsInvitation,
      requestInvitation,
      setInvitation,
    ]),
  );

  const handleRegister = async () => {
    if (submitDisabled) return;
    if (pendingLogin) {
      if (pendingLogin.origin !== origin || !pendingLogin.current()) {
        handleLoginLink();
        return;
      }
      await submitSignup(pendingLogin.email);
      return;
    }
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

    await submitSignup(accountEmail, accountUsername);
  };

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas px-6"
      style={surfaces.page}
    >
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
          <View className={showForm ? "mb-6" : "mb-10"}>
            <Text className="text-3xl font-serif text-text-primary">
              {t(
                pendingLogin
                  ? "auth:register.accountCreated"
                  : "auth:register.title",
              )}
            </Text>
            {!showForm ? (
              <Text
                accessibilityLiveRegion="polite"
                className="mt-2 text-text-secondary"
              >
                {t(
                  origin
                    ? "auth:register.errors.closed"
                    : "auth:register.errors.statusCheckFailed",
                )}
              </Text>
            ) : null}
          </View>

          {showForm ? (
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
                  editable={!pendingLogin && !loading}
                  value={pendingLogin?.email ?? email}
                  onChangeText={setEmail}
                />
              </View>

              {!pendingLogin && (
                <>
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
                      editable={!loading}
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
                      onSubmitEditing={() =>
                        confirmPasswordField.current?.focus()
                      }
                      editable={!loading}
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
                      placeholder={t(
                        "auth:register.confirmPasswordPlaceholder",
                      )}
                      placeholderTextColor={colors.text.muted}
                      ref={confirmPasswordField}
                      secureTextEntry
                      returnKeyType="done"
                      onSubmitEditing={() => void handleRegister()}
                      editable={!loading}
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

                  {/* A direct link or rejected invitation cannot start signup yet. */}
                  {settings?.turnstile_required && !needsInvitation ? (
                    <RegistrationChallenge
                      key={origin}
                      origin={origin}
                      settings={settings}
                      attempt={challengeAttempt}
                      pauseSeconds={retry.retrySeconds}
                      onToken={setTurnstileToken}
                    />
                  ) : null}
                </>
              )}

              {!pendingLogin && statusFailed ? (
                <View className="mt-4">
                  <ReadFailureRow
                    variant="footer"
                    message={t(
                      rechecking
                        ? "auth:register.checkingAvailability"
                        : "auth:register.errors.statusCheckFailed",
                    )}
                    retryAccessibilityLabel={t("auth:register.actions.retry")}
                    onRetry={retryStatus}
                    retrying={rechecking}
                  />
                </View>
              ) : (
                <TouchableOpacity
                  className="p-4 rounded-lg mt-4 items-center"
                  style={{
                    backgroundColor:
                      submitDisabled && !loading
                        ? colors.surface.subtle
                        : colors.action.primaryBg,
                  }}
                  accessibilityLabel={submitLabel}
                  accessibilityRole="button"
                  accessibilityState={{
                    disabled: submitDisabled,
                    busy: loading || checkingStatus,
                  }}
                  onPress={handleRegister}
                  disabled={submitDisabled}
                >
                  {checkingStatus ? (
                    <View className="flex-row items-center gap-2">
                      <ActivityIndicator color={colors.text.muted} />
                      <Text className="shrink text-text-secondary">
                        {t("auth:register.checkingAvailability")}
                      </Text>
                    </View>
                  ) : loading ? (
                    <ActivityIndicator color={colors.action.primaryFg} />
                  ) : (
                    <Text
                      className="font-bold uppercase tracking-wider"
                      style={{
                        color: submitDisabled
                          ? colors.text.muted
                          : colors.action.primaryFg,
                      }}
                    >
                      {submitLabel}
                    </Text>
                  )}
                </TouchableOpacity>
              )}
              {!pendingLogin && (
                <View className="mt-3">
                  <SignupLegalNotice />
                </View>
              )}
            </View>
          ) : null}

          <TouchableOpacity
            className="mt-6 items-center py-2"
            accessibilityRole="button"
            disabled={loading}
            onPress={handleLoginLink}
          >
            <Text className="text-text-secondary">
              {showForm && !pendingLogin
                ? `${t("auth:register.existingAccount")} `
                : null}
              <Text className="text-action-primary-bg">
                {t(
                  showForm && !pendingLogin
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
