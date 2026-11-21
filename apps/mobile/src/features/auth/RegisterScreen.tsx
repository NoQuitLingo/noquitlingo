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
import { useState, useEffect, useRef } from "react";
import {
  AuthSessionExpiredError,
  authService,
  type RegistrationStatus,
} from "@lumoralingo/api";
import { useNavigation, useRouter } from "expo-router";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useAuthStore } from "@lumoralingo/store";
import {
  useRetryCountdown,
  type LoginAccountAttempt,
} from "@lumoralingo/shared";
import { SafeAreaView } from "react-native-safe-area-context";
import { RegistrationChallenge } from "../../components/auth/RegistrationChallenge";
import { NativeNoticeCard } from "../../components/ui/NativeNoticeHost";
import {
  beginMobileLoginAccountAttempt,
  getApiBaseUrl,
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

const INITIAL_STATUS_RETRY_DELAY = 4_000;
const MAX_STATUS_RETRY_DELAY = 30_000;

export function RegisterScreen({
  addAccount = false,
}: {
  addAccount?: boolean;
}) {
  const { t } = useI18n();
  const { surfaces, nativeWindFallbacks, colors } = useMobileTheme();
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [usernameInvalid, setUsernameInvalid] = useState(false);
  const usernameField = useRef<TextInput>(null);
  const passwordField = useRef<TextInput>(null);
  const confirmPasswordField = useRef<TextInput>(null);

  const sessionScope = useAuthStore((state) => state.sessionScope);
  const router = useRouter();
  const navigation = useNavigation();
  const [settings, setSettings] = useState<RegistrationStatus | null>(null);
  const retry = useRetryCountdown(
    sessionScope ?? "signup",
    settings?.retry_after_seconds ?? 0,
  );
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [statusFailed, setStatusFailed] = useState(false);
  const [statusReload, setStatusReload] = useState(0);
  const statusCheckPending = useRef(true);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [challengeAttempt, setChallengeAttempt] = useState(0);
  const statusIsCurrent = useRef<() => boolean>(() => false);
  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = INITIAL_STATUS_RETRY_DELAY;
    setSettings(null);
    setTurnstileToken(null);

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
      setCheckingStatus(true);
      const isCurrent = authService.captureRuntimeGuard();
      statusIsCurrent.current = () => !cancelled && isCurrent();
      try {
        const status = await authService.checkRegistrationStatus();
        if (cancelled) return;
        setSettings(status);
        setStatusFailed(false);
      } catch {
        if (cancelled) return;
        setStatusFailed(true);
        scheduleStatusCheck();
      } finally {
        if (!cancelled) {
          statusCheckPending.current = false;
          setCheckingStatus(false);
        }
      }
    }

    void checkStatus();
    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
    };
  }, [navigation, sessionScope, statusReload]);

  const handleRegister = async () => {
    if (
      !settings ||
      statusCheckPending.current ||
      loading ||
      retry.retrySeconds > 0
    )
      return;
    const isStatusCurrent = statusIsCurrent.current;
    if (!isStatusCurrent()) {
      statusCheckPending.current = true;
      setCheckingStatus(true);
      setStatusReload((value) => value + 1);
      return;
    }
    if (!settings.registration_allowed) return;
    if (settings.turnstile_required && !turnstileToken) {
      setError(t("auth:register.botCheck.required"));
      return;
    }
    const accountEmail = email.trim();
    const accountUsername = username.trim();
    if (!accountEmail || !password || !confirmPassword) {
      setError(t("auth:register.errors.requiredFields"));
      return;
    }

    if (accountUsername && !/^[A-Za-z0-9_-]{3,50}$/.test(accountUsername)) {
      setError(null);
      setUsernameInvalid(true);
      return;
    }

    if (password !== confirmPassword) {
      setError(t("auth:register.errors.passwordMismatch"));
      return;
    }

    if (password.length < 8) {
      setError(t("auth:register.errors.passwordTooShort"));
      return;
    }

    Keyboard.dismiss();
    setLoading(true);
    setError(null);
    let loginAttempt: LoginAccountAttempt | null = null;
    let requiresVerification = false;
    try {
      const backendBaseUrl = getApiBaseUrl();
      // Keep public signup separate from the automatic sign-in. The sign-in
      // must have a saved account scope before it can admit protected tabs.
      await authService.register(
        accountEmail,
        password,
        accountUsername || null,
        turnstileToken,
      );
      if (!isStatusCurrent() || !navigation.isFocused()) return;
      loginAttempt = await beginMobileLoginAccountAttempt({
        email: accountEmail,
        backendBaseUrl,
      });
      await useAuthStore.getState().login(accountEmail, password);
      const { user, sessionScope: verifiedScope } = useAuthStore.getState();
      if (!user || !verifiedScope) throw new AuthSessionExpiredError();
      startHomeSetup(verifiedScope);
      requiresVerification = Boolean(
        user.email_verification_required && user.is_verified !== true,
      );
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
      retry.fail(error);
      setError(
        getMobileActionFailureFeedback(
          error,
          {
            title: t("auth:register.errors.accountTitle"),
            message: t("auth:register.errors.accountMessage"),
            titleDescriptor: message("auth:register.errors.accountTitle"),
            messageDescriptor: message("auth:register.errors.accountMessage"),
          },
          { operation: "auth.register" },
        ).message,
      );
      return;
    } finally {
      setTurnstileToken(null);
      setChallengeAttempt((value) => value + 1);
      if (!statusIsCurrent.current()) setStatusReload((value) => value + 1);
      setLoading(false);
    }

    void syncMobilePreferencesOnce().catch((error) => {
      reportMobileActionFailure(error, {
        operation: "auth.register.preferences",
        severity: "warning",
      });
    });
    void warmAuthenticatedSseHeader();
    // The root auth guard routes signed-out signup once the user is published.
    if (!addAccount || !navigation.isFocused()) return;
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

  const createDisabled =
    loading ||
    retry.retrySeconds > 0 ||
    checkingStatus ||
    !settings?.registration_allowed ||
    (settings.turnstile_required && !turnstileToken);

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
          <View className="mb-10">
            <Text className="text-3xl font-serif text-text-primary mb-2">
              {t("auth:register.title")}
            </Text>
            <Text className="text-text-secondary">
              {t("auth:register.mobileSubtitle")}
            </Text>
            {checkingStatus && !statusFailed ? (
              <ActivityIndicator
                color={colors.text.secondary}
                style={{ marginTop: 16 }}
              />
            ) : null}
          </View>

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
                {t("auth:register.passwordLabel")}
              </Text>
              <TextInput
                className="bg-surface-card border border-border-default rounded-lg p-4 text-text-primary font-mono"
                style={nativeWindFallbacks.borderDefault}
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

            {error && (
              <Text
                accessibilityLiveRegion="polite"
                accessibilityRole="alert"
                className="text-action-destructive-bg text-sm mt-2"
              >
                {error}
              </Text>
            )}

            {settings && !settings.registration_allowed ? (
              <Text
                accessibilityRole="alert"
                className="text-action-destructive-bg"
              >
                {t("auth:registrationClosed.message")}
              </Text>
            ) : null}
            {settings?.registration_allowed && settings.turnstile_required ? (
              <RegistrationChallenge
                key={sessionScope}
                settings={settings}
                attempt={challengeAttempt}
                pauseSeconds={retry.retrySeconds}
                onToken={setTurnstileToken}
              />
            ) : null}

            {retry.retrySeconds > 0 ? (
              <Text className="mt-3 text-text-muted">
                {t("auth:verification.wait", { seconds: retry.retrySeconds })}
              </Text>
            ) : null}
            <TouchableOpacity
              className="p-4 rounded-lg mt-6 items-center"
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

            <TouchableOpacity
              className="mt-6 items-center py-2"
              disabled={loading}
              onPress={handleLoginLink}
            >
              <Text className="text-text-secondary">
                {t("auth:register.existingAccount")}{" "}
                <Text className="text-action-primary-bg">
                  {t("auth:register.actions.signIn")}
                </Text>
              </Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
