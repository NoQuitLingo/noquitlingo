import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  Switch,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
} from "react-native";
import { useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  type LoginAccountAttempt,
  normalizeBackendOrigin,
} from "@lumoralingo/shared";
import { useAuthStore, useSettingsStore } from "@lumoralingo/store";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  beginMobileLoginAccountAttempt,
  getApiBaseUrl,
  initializeAuthRuntimeFromStorage,
  rollbackMobileLoginAccountAttempt,
} from "../../src/lib/platform-init";
import { getMobileLoginSuccessRedirect } from "../../src/navigation/authGuard";
import {
  invalidateAuthenticatedSseHeader,
  warmAuthenticatedSseHeader,
} from "../../src/lib/sseAuthCache";
import { mobileRoutes } from "../../src/navigation/routes";
import { nativeWindFallbacks } from "../../src/styles/nativeWindFallbacks";
import { surfaceStyles } from "../../src/styles/surfaces";

type LoginScreenProps = {
  forcedMode?: "add-account";
};

export function LoginScreen({ forcedMode }: LoginScreenProps = {}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  const params = useLocalSearchParams<{ mode?: string }>();
  const routeMode = forcedMode ?? params.mode;
  const isAddAccountMode = routeMode === "add-account";

  const login = useAuthStore((state) => state.login);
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

  const resolveTargetBackendOrigin = async () => {
    if (backendOverrideEnabled) {
      const trimmed = backendBaseUrl.trim();
      if (!trimmed) {
        throw new Error("Enter a backend base URL first.");
      }
      try {
        return normalizeBackendOrigin(trimmed);
      } catch {
        throw new Error(
          "Invalid backend URL. Use an origin like https://your-domain.com",
        );
      }
    }

    if (!getApiBaseUrl()) {
      await initializeAuthRuntimeFromStorage();
    }

    const resolved = getApiBaseUrl().trim();
    if (!resolved) {
      throw new Error("Unable to resolve the default backend.");
    }
    return resolved;
  };

  const handleLogin = async () => {
    if (!email || !password) return;

    setLoading(true);
    setError(null);
    setConnectionError(null);

    let loginAttempt: LoginAccountAttempt | null = null;
    try {
      const targetBackendOrigin = await resolveTargetBackendOrigin();
      loginAttempt = await beginMobileLoginAccountAttempt({
        email: email.trim(),
        backendBaseUrl: targetBackendOrigin,
      });

      setBackendOverrideEnabled(backendOverrideEnabled);
      setBackendBaseUrl(backendBaseUrl.trim());

      await login(email, password);
      invalidateAuthenticatedSseHeader();
      void warmAuthenticatedSseHeader();
      const successRedirect = getMobileLoginSuccessRedirect({
        mode: routeMode,
      });
      if (successRedirect) {
        router.replace(successRedirect as never);
      }
      // Normal login navigation is handled by RootLayout listening to auth state.
    } catch (err: any) {
      if (loginAttempt) {
        await rollbackMobileLoginAccountAttempt(loginAttempt);
      }
      const message = err?.message || "Login failed";
      if (
        message.includes("backend") ||
        message.includes("URL") ||
        message.includes("origin")
      ) {
        setConnectionError(message);
      } else {
        setError(message);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView
      className="flex-1 bg-bg-base"
      style={surfaceStyles.page}
    >
      <KeyboardAvoidingView
        behavior={Platform.select({ ios: "padding", android: "height" })}
        style={loginStyles.keyboardAvoider}
      >
        <ScrollView
          contentContainerStyle={loginStyles.scrollContent}
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          style={loginStyles.scrollView}
        >
          <View className="mb-10">
            <Text className="text-3xl font-serif text-text-primary mb-2">
              {isAddAccountMode ? "Add Account" : "Welcome Back"}
            </Text>
            <Text className="text-text-secondary">
              {isAddAccountMode
                ? "Bind another account to this device with its own backend."
                : "Sign in to continue your practice"}
            </Text>
          </View>

          <View className="space-y-4">
            <View
              className="rounded-xl border border-border-default bg-bg-surface p-4"
              style={nativeWindFallbacks.borderDefault}
            >
              <View className="flex-row items-center justify-between">
                <View className="flex-1 pr-4">
                  <Text className="text-text-primary font-medium">
                    Custom Backend
                  </Text>
                  <Text className="text-text-secondary text-xs mt-1 leading-5">
                    Keep this off for the default runtime backend, or enable it
                    to bind this login to a different origin.
                  </Text>
                </View>
                <Switch
                  trackColor={{ false: "#333", true: "#1b1f24" }}
                  thumbColor={backendOverrideEnabled ? "#ffffff" : "#f4f3f4"}
                  onValueChange={(value) => {
                    setConnectionError(null);
                    setBackendOverrideEnabled(value);
                  }}
                  value={backendOverrideEnabled}
                />
              </View>

              {backendOverrideEnabled ? (
                <View className="mt-4">
                  <Text className="text-text-secondary text-xs mb-1 uppercase tracking-wider">
                    Backend Base URL
                  </Text>
                  <TextInput
                    className="bg-bg-base border border-border-default rounded-lg p-4 text-text-primary font-mono"
                    style={nativeWindFallbacks.borderDefault}
                    placeholder="https://your-domain.com"
                    placeholderTextColor="#6b7280"
                    autoCapitalize="none"
                    autoCorrect={false}
                    value={backendBaseUrl}
                    onChangeText={(value) => {
                      setConnectionError(null);
                      setBackendBaseUrl(value);
                    }}
                  />
                </View>
              ) : (
                <Text className="text-text-muted text-xs mt-4">
                  Current default: {getApiBaseUrl() || "resolving..."}
                </Text>
              )}

              {connectionError ? (
                <Text className="text-accent-danger text-sm mt-3">
                  {connectionError}
                </Text>
              ) : null}
            </View>

            <View>
              <Text className="text-text-secondary text-xs mb-1 uppercase tracking-wider">
                Email
              </Text>
              <TextInput
                className="bg-bg-surface border border-border-default rounded-lg p-4 text-text-primary font-mono"
                style={nativeWindFallbacks.borderDefault}
                placeholder="user@example.com"
                placeholderTextColor="#6b7280"
                autoCapitalize="none"
                keyboardType="email-address"
                value={email}
                onChangeText={setEmail}
              />
            </View>

            <View className="mt-4">
              <Text className="text-text-secondary text-xs mb-1 uppercase tracking-wider">
                Password
              </Text>
              <TextInput
                className="bg-bg-surface border border-border-default rounded-lg p-4 text-text-primary font-mono"
                style={nativeWindFallbacks.borderDefault}
                placeholder="••••••••"
                placeholderTextColor="#6b7280"
                secureTextEntry
                value={password}
                onChangeText={setPassword}
              />
            </View>

            {error && (
              <Text className="text-accent-danger text-sm mt-2">{error}</Text>
            )}

            <TouchableOpacity
              className={`bg-accent-primary p-4 rounded-lg mt-6 items-center ${loading ? "opacity-70" : ""}`}
              onPress={handleLogin}
              disabled={loading}
            >
              {loading ? (
                <ActivityIndicator color="#ffffff" />
              ) : (
                <Text className="text-text-inverse font-bold uppercase tracking-wider">
                  Sign In
                </Text>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              className="mt-6 items-center py-2"
              onPress={() => router.push(mobileRoutes.authRegister() as never)}
            >
              <Text className="text-text-secondary">
                {isAddAccountMode
                  ? "Need a brand new account? "
                  : "Don't have an account? "}
                <Text className="text-accent-primary">Create One</Text>
              </Text>
            </TouchableOpacity>

            {isAddAccountMode ? (
              <TouchableOpacity
                className="items-center py-2"
                onPress={() =>
                  router.replace(mobileRoutes.tabSettings() as never)
                }
              >
                <Text className="text-text-secondary">
                  <Text className="text-accent-primary">
                    Back to account manager
                  </Text>
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const loginStyles = StyleSheet.create({
  keyboardAvoider: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: "center",
    paddingHorizontal: 24,
    paddingVertical: 32,
  },
});

export default LoginScreen;
