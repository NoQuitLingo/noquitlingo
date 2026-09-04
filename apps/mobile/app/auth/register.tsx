import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
} from "react-native";
import { useState } from "react";
import { useRouter } from "expo-router";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useAuthStore } from "@lumoralingo/store";
import { SafeAreaView } from "react-native-safe-area-context";
import { getMobileActionFailureFeedback } from "../../src/utils/mobileActionFailure";
import { useMobileTheme } from "../../src/theme/mobileThemeContext";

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
  const router = useRouter();

  const handleRegister = async () => {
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
      await register(email, password, username || undefined);
      // Navigation is handled by RootLayout listening to auth state
    } catch (error) {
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
      className="flex-1 bg-surface-canvas justify-center px-6"
      style={surfaces.page}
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
          disabled={loading}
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
    </SafeAreaView>
  );
}
