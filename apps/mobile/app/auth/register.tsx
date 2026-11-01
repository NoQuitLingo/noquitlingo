import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
} from "react-native";
import { useState, useEffect, useRef } from "react";
import { authService, type RegistrationStatus } from "@lumoralingo/api";
import { useRouter } from "expo-router";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useAuthStore } from "@lumoralingo/store";
import { useRetryCountdown } from "@lumoralingo/shared";
import { SafeAreaView } from "react-native-safe-area-context";
import { getMobileActionFailureFeedback } from "../../src/utils/mobileActionFailure";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";
import { RegistrationChallenge } from "../../src/components/auth/RegistrationChallenge";

export default function RegisterScreen() {
  const { t } = useI18n();
  const { surfaces, nativeWindFallbacks, colors } = useMobileTheme();
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const register = useAuthStore((state) => state.register);
  const sessionScope = useAuthStore((state) => state.sessionScope);
  const router = useRouter();
  const [settings, setSettings] = useState<RegistrationStatus | null>(null);
  const retry = useRetryCountdown(
    sessionScope ?? "signup",
    settings?.retry_after_seconds ?? 0,
  );
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [statusFailed, setStatusFailed] = useState(false);
  const [statusReload, setStatusReload] = useState(0);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [challengeAttempt, setChallengeAttempt] = useState(0);
  const statusIsCurrent = useRef<() => boolean>(() => false);
  useEffect(() => {
    let cancelled = false;
    setCheckingStatus(true);
    setStatusFailed(false);
    setSettings(null);
    setTurnstileToken(null);
    const isCurrent = authService.captureRuntimeGuard();
    statusIsCurrent.current = isCurrent;
    void authService
      .checkRegistrationStatus()
      .then((status) => {
        if (!cancelled) setSettings(status);
      })
      .catch(() => {
        if (!cancelled) setStatusFailed(true);
      })
      .finally(() => {
        if (!cancelled) setCheckingStatus(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionScope, statusReload]);

  const handleRegister = async () => {
    if (loading || retry.retrySeconds > 0) return;
    if (!settings || checkingStatus || !statusIsCurrent.current()) {
      setStatusReload((value) => value + 1);
      return;
    }
    if (!settings.registration_allowed) return;
    if (settings.turnstile_required && !turnstileToken) {
      setError(t("auth:register.botCheck.required"));
      return;
    }
    if (!email || !password || !confirmPassword) {
      setError(t("auth:register.errors.requiredFields"));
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

    setLoading(true);
    setError(null);
    try {
      await register(email, password, username || undefined, turnstileToken);
      // Navigation is handled by RootLayout listening to auth state
    } catch (error) {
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
    } finally {
      setTurnstileToken(null);
      setChallengeAttempt((value) => value + 1);
      if (!statusIsCurrent.current()) setStatusReload((value) => value + 1);
      setLoading(false);
    }
  };

  const handleLoginLink = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/auth/login");
    }
  };

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas px-6"
      style={surfaces.page}
    >
      <ScrollView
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
              placeholder={t("auth:register.usernamePlaceholder")}
              placeholderTextColor={colors.text.muted}
              autoCapitalize="none"
              value={username}
              onChangeText={setUsername}
            />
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
              secureTextEntry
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
              secureTextEntry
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

          {checkingStatus ? <ActivityIndicator /> : null}
          {statusFailed ? (
            <View>
              <Text
                accessibilityRole="alert"
                className="text-action-destructive-bg"
              >
                {t("auth:register.errors.statusMessage")}
              </Text>
              <TouchableOpacity
                onPress={() => setStatusReload((value) => value + 1)}
                accessibilityRole="button"
              >
                <Text className="text-action-primary-bg">
                  {t("auth:register.actions.retry")}
                </Text>
              </TouchableOpacity>
            </View>
          ) : null}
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
            className={`bg-action-primary-bg p-4 rounded-lg mt-6 items-center ${
              loading ? "opacity-70" : ""
            }`}
            accessibilityLabel={t(
              loading
                ? "auth:register.actions.creating"
                : "auth:register.actions.create",
            )}
            accessibilityRole="button"
            onPress={handleRegister}
            disabled={
              loading ||
              retry.retrySeconds > 0 ||
              checkingStatus ||
              !settings?.registration_allowed ||
              (settings.turnstile_required && !turnstileToken)
            }
          >
            {loading ? (
              <ActivityIndicator color={colors.text.inverse} />
            ) : (
              <Text className="text-text-inverse font-bold uppercase tracking-wider">
                {t("auth:register.actions.create")}
              </Text>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            className="mt-6 items-center py-2"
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
    </SafeAreaView>
  );
}
