import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
} from "react-native";
import { useEffect, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  type LoginAccountAttempt,
  type AccountRegistry,
  normalizeBackendOrigin,
} from "@lumoralingo/shared";
import { useAuthStore, useSettingsStore } from "@lumoralingo/store";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  activateMobileAccountById,
  beginMobileLoginAccountAttempt,
  getApiBaseUrl,
  initializeAuthRuntimeFromStorage,
  readMobileAccountRegistry,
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
import { colorTokens, rgbaToken } from "../../src/styles/tokens";

type LoginScreenProps = {
  forcedMode?: "add-account";
};

const MAESTRO_E2E_LOGIN_PARAM = "dev-admin";
const MAESTRO_E2E_CREDENTIALS = {
  email: "admin@test.com",
  password: "111admin@test.com",
} as const;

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
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [savedAccountRegistry, setSavedAccountRegistry] =
    useState<AccountRegistry | null>(null);
  const [switchingAccountId, setSwitchingAccountId] = useState<string | null>(
    null,
  );
  const [connectionPanelOpen, setConnectionPanelOpen] = useState(false);
  const [savedAccountsOpen, setSavedAccountsOpen] = useState(false);

  const params = useLocalSearchParams<{
    mode?: string;
    maestroLogin?: string | string[];
  }>();
  const routeMode = forcedMode ?? params.mode;
  const isAddAccountMode = routeMode === "add-account";

  const login = useAuthStore((state) => state.login);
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

  const refreshSavedAccounts = async () => {
    const registry = await readMobileAccountRegistry();
    setSavedAccountRegistry(registry);
  };

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const registry = await readMobileAccountRegistry();
        if (!cancelled) {
          setSavedAccountRegistry(registry);
        }
      } catch {
        if (!cancelled) {
          setSavedAccountRegistry(null);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!shouldPrefillMaestroE2eLogin(params.maestroLogin)) {
      return;
    }

    setEmail(MAESTRO_E2E_CREDENTIALS.email);
    setPassword(MAESTRO_E2E_CREDENTIALS.password);
  }, [params.maestroLogin]);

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
        setConnectionPanelOpen(true);
      } else {
        setError(message);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleUseSavedAccount = async (accountId: string) => {
    if (loading || switchingAccountId) {
      return;
    }

    setError(null);
    setConnectionError(null);
    setSwitchingAccountId(accountId);
    try {
      await activateMobileAccountById(accountId);
      await refreshUser();
      router.replace(mobileRoutes.tabHome() as never);
    } catch (err: any) {
      await refreshSavedAccounts();
      setError(err?.message || "Failed to use saved account");
    } finally {
      setSwitchingAccountId(null);
    }
  };

  const savedAccounts =
    savedAccountRegistry?.accounts.filter((account) =>
      Boolean(savedAccountRegistry.tokensByAccountId[account.id]?.accessToken),
    ) ?? [];
  const activeSavedAccount = savedAccounts.find(
    (account) => account.id === savedAccountRegistry?.activeAccountId,
  );

  return (
    <SafeAreaView className="flex-1 bg-surface-canvas" style={surfaceStyles.page}>
      <KeyboardAvoidingView
        behavior={Platform.select({ ios: "padding", android: "height" })}
        style={loginStyles.keyboardAvoider}
      >
        <ScrollView
          contentContainerStyle={
            connectionPanelOpen || savedAccountsOpen
              ? [loginStyles.scrollContent, loginStyles.scrollContentExpanded]
              : loginStyles.scrollContent
          }
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          style={loginStyles.scrollView}
        >
          <View style={loginStyles.contentWrap}>
            <View style={loginStyles.header}>
              <View
                className="border border-border-default"
                style={[
                  nativeWindFallbacks.primarySubtle,
                  loginStyles.brandPill,
                ]}
              >
                <Text style={loginStyles.brandText}>LumoraLingo</Text>
              </View>
              <Text style={loginStyles.titleText}>
                {isAddAccountMode ? "Add Account" : "Welcome Back"}
              </Text>
              <Text style={loginStyles.subtitleText}>
                {isAddAccountMode
                  ? "Bind another account or return to an existing one."
                  : "Sign in to continue your linguistic journey."}
              </Text>
            </View>

            <View style={loginStyles.formStack}>
              <View>
                <Text style={loginStyles.fieldLabel}>Email Address</Text>
                <TextInput
                  testID="login-email-input"
                  accessibilityLabel="Email Address"
                  className="border border-border-default"
                  style={[nativeWindFallbacks.borderDefault, loginStyles.input]}
                  placeholder="your@email.com"
                  placeholderTextColor={colorTokens.text.muted}
                  autoCapitalize="none"
                  keyboardType="email-address"
                  value={email}
                  onChangeText={setEmail}
                />
              </View>

              <View className="mt-4">
                <View style={loginStyles.passwordLabelRow}>
                  <Text style={loginStyles.fieldLabel}>Password</Text>
                  <Text style={loginStyles.forgotText}>Forgot?</Text>
                </View>
                <TextInput
                  testID="login-password-input"
                  accessibilityLabel="Password"
                  className="border border-border-default"
                  style={[nativeWindFallbacks.borderDefault, loginStyles.input]}
                  placeholder="Password"
                  placeholderTextColor={colorTokens.text.muted}
                  secureTextEntry
                  value={password}
                  onChangeText={setPassword}
                />
              </View>

              {error && (
                <View
                  className="border"
                  style={[nativeWindFallbacks.dangerSoft, loginStyles.errorBox]}
                >
                  <View style={loginStyles.errorDot} />
                  <Text style={loginStyles.errorText}>{error}</Text>
                </View>
              )}

              <TouchableOpacity
                testID="login-submit-button"
                accessibilityRole="button"
                className="bg-action-primary-bg"
                style={[
                  loginStyles.submitButton,
                  loading ? loginStyles.disabled : null,
                ]}
                onPress={handleLogin}
                disabled={loading}
              >
                {loading ? (
                  <ActivityIndicator color={colorTokens.text.inverse} />
                ) : (
                  <Text style={loginStyles.submitButtonText}>Sign In</Text>
                )}
              </TouchableOpacity>

              <View
                className="border border-border-default"
                style={[
                  nativeWindFallbacks.borderDefault,
                  loginStyles.panelCard,
                ]}
              >
                <TouchableOpacity
                  accessibilityLabel={
                    connectionPanelOpen
                      ? "Hide connection settings"
                      : "Show connection settings"
                  }
                  accessibilityRole="button"
                  onPress={() => setConnectionPanelOpen((open) => !open)}
                  style={loginStyles.panelHeaderButton}
                >
                  <View style={loginStyles.panelHeaderTextWrap}>
                    <View style={loginStyles.panelTitleRow}>
                      <Text style={loginStyles.panelTitle}>
                        Connection Settings
                      </Text>
                      <Text
                        style={[
                          loginStyles.statusBadge,
                          backendOverrideEnabled
                            ? loginStyles.statusBadgeActive
                            : null,
                        ]}
                      >
                        {backendOverrideEnabled ? "Custom" : "Default"}
                      </Text>
                    </View>
                    <Text style={loginStyles.panelSubtitle} numberOfLines={1}>
                      {backendOverrideEnabled && backendBaseUrl.trim()
                        ? backendBaseUrl.trim()
                        : "Default backend"}
                    </Text>
                  </View>
                  <Text style={loginStyles.chevronText}>
                    {connectionPanelOpen ? "^" : "v"}
                  </Text>
                </TouchableOpacity>

                {connectionPanelOpen ? (
                  <View style={loginStyles.panelBody}>
                    <Text style={loginStyles.panelSectionLabel}>
                      Connection Mode
                    </Text>
                    <View
                      className="border border-border-default"
                      style={[
                        nativeWindFallbacks.borderDefault,
                        loginStyles.segmentedControl,
                      ]}
                    >
                      <TouchableOpacity
                        style={[
                          loginStyles.segmentButton,
                          !backendOverrideEnabled
                            ? loginStyles.segmentButtonActive
                            : null,
                        ]}
                        onPress={() => {
                          setConnectionError(null);
                          setBackendOverrideEnabled(false);
                        }}
                      >
                        <Text
                          style={[
                            loginStyles.segmentButtonText,
                            !backendOverrideEnabled
                              ? loginStyles.segmentButtonTextActive
                              : null,
                          ]}
                        >
                          Default
                        </Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[
                          loginStyles.segmentButton,
                          backendOverrideEnabled
                            ? loginStyles.segmentButtonActive
                            : null,
                        ]}
                        onPress={() => {
                          setConnectionError(null);
                          setBackendOverrideEnabled(true);
                        }}
                      >
                        <Text
                          style={[
                            loginStyles.segmentButtonText,
                            backendOverrideEnabled
                              ? loginStyles.segmentButtonTextActive
                              : null,
                          ]}
                        >
                          Custom
                        </Text>
                      </TouchableOpacity>
                    </View>

                    {backendOverrideEnabled ? (
                      <View style={loginStyles.backendInputWrap}>
                        <Text style={loginStyles.fieldLabel}>
                          Backend Base URL
                        </Text>
                        <TextInput
                          className="border border-border-default"
                          style={[
                            nativeWindFallbacks.borderDefault,
                            loginStyles.input,
                          ]}
                          placeholder="https://your-domain.com"
                          placeholderTextColor={colorTokens.text.muted}
                          autoCapitalize="none"
                          autoCorrect={false}
                          value={backendBaseUrl}
                          onChangeText={(value) => {
                            setConnectionError(null);
                            setBackendBaseUrl(value);
                          }}
                        />
                        <Text style={loginStyles.helperText}>
                          Origin only. Do not include /api.
                        </Text>
                      </View>
                    ) : null}

                    {connectionError ? (
                      <Text style={loginStyles.connectionErrorText}>
                        {connectionError}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
              </View>

              {savedAccounts.length > 0 ? (
                <View
                  className="mt-4 rounded-xl border border-border-default bg-surface-card p-4"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <TouchableOpacity
                    accessibilityLabel={
                      savedAccountsOpen
                        ? "Hide signed in accounts"
                        : "Show signed in accounts"
                    }
                    accessibilityRole="button"
                    onPress={() => setSavedAccountsOpen((open) => !open)}
                    className="flex-row items-center justify-between"
                  >
                    <View className="flex-1 pr-4">
                      <Text className="text-text-primary font-medium">
                        Signed in on this device
                      </Text>
                      <Text className="text-text-secondary text-xs mt-1 leading-5">
                        {activeSavedAccount
                          ? `Active: ${activeSavedAccount.email}`
                          : "Switch between saved sessions on this device."}
                      </Text>
                    </View>
                    <Text className="text-text-muted text-xs uppercase tracking-wider">
                      {savedAccounts.length} {savedAccountsOpen ? "^" : "v"}
                    </Text>
                  </TouchableOpacity>
                  {savedAccountsOpen ? (
                    <View
                      className="mt-4 rounded-lg border border-border-default bg-surface-canvas"
                      style={[
                        nativeWindFallbacks.borderDefault,
                        loginStyles.savedAccountList,
                      ]}
                    >
                      {savedAccounts.map((account, index) => {
                        const isActive =
                          account.id === savedAccountRegistry?.activeAccountId;
                        const isSwitching = switchingAccountId === account.id;
                        const isLast = index === savedAccounts.length - 1;
                        return (
                          <View
                            key={account.id}
                            className="flex-row items-center justify-between py-3"
                            style={[
                              loginStyles.savedAccountRow,
                              isLast ? loginStyles.savedAccountLastRow : null,
                            ]}
                          >
                            <View className="flex-1 pr-3">
                              <Text className="text-text-primary font-medium">
                                {account.email}
                              </Text>
                              <Text className="text-text-muted text-xs mt-1">
                                {account.backendBaseUrl}
                              </Text>
                            </View>
                            <View className="flex-row items-center gap-2">
                              {isActive ? (
                                <View
                                  className="rounded-full px-2.5 py-1"
                                  style={nativeWindFallbacks.primarySoft}
                                >
                                  <Text className="text-action-primary-bg text-[10px] font-bold uppercase">
                                    Active
                                  </Text>
                                </View>
                              ) : null}
                              <TouchableOpacity
                                accessibilityLabel={`${isActive ? "Continue" : "Use"} ${account.email}`}
                                onPress={() => {
                                  void handleUseSavedAccount(account.id);
                                }}
                                disabled={
                                  Boolean(switchingAccountId) || loading
                                }
                                className="flex-row items-center rounded-lg px-3 py-1.5"
                                style={loginStyles.savedAccountButton}
                              >
                                <Text
                                  style={loginStyles.savedAccountButtonText}
                                >
                                  {isSwitching
                                    ? "Checking"
                                    : isActive
                                      ? "Continue"
                                      : "Use"}
                                </Text>
                                <Text
                                  style={loginStyles.savedAccountButtonArrow}
                                >
                                  {">"}
                                </Text>
                              </TouchableOpacity>
                            </View>
                          </View>
                        );
                      })}
                    </View>
                  ) : null}
                </View>
              ) : null}

              <View style={loginStyles.dividerRow}>
                <View style={loginStyles.dividerLine} />
                <Text style={loginStyles.dividerText}>or</Text>
                <View style={loginStyles.dividerLine} />
              </View>

              <TouchableOpacity
                style={loginStyles.registerLink}
                onPress={() =>
                  router.push(mobileRoutes.authRegister() as never)
                }
              >
                <Text style={loginStyles.registerText}>
                  {isAddAccountMode
                    ? "Need a brand new account? "
                    : "Don't have an account? "}
                  <Text style={loginStyles.registerAction}>Create one now</Text>
                </Text>
              </TouchableOpacity>

              {isAddAccountMode ? (
                <TouchableOpacity
                  style={loginStyles.accountManagerLink}
                  onPress={() =>
                    router.replace(mobileRoutes.tabSettings() as never)
                  }
                >
                  <Text style={loginStyles.registerAction}>
                    Back to account manager
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>

            <View style={loginStyles.footer}>
              <Text style={loginStyles.footerTitle}>
                LumoraLingo English Platform
              </Text>
              <Text style={loginStyles.footerStatus}>
                v2.0.0 - SYSTEM_READY
              </Text>
            </View>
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
    paddingBottom: 32,
    paddingHorizontal: 24,
    paddingTop: 32,
  },
  scrollContentExpanded: {
    justifyContent: "flex-start",
  },
  contentWrap: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 440,
  },
  header: {
    alignItems: "center",
    marginBottom: 32,
  },
  brandPill: {
    alignSelf: "center",
    borderRadius: 18,
    borderWidth: 1,
    marginBottom: 22,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  brandText: {
    color: colorTokens.action.primaryBg,
    fontSize: 22,
    fontWeight: "800",
    letterSpacing: -0.7,
  },
  titleText: {
    color: colorTokens.text.primary,
    fontSize: 30,
    fontWeight: "800",
    letterSpacing: -0.4,
    marginBottom: 10,
    textAlign: "center",
  },
  subtitleText: {
    color: colorTokens.text.muted,
    fontSize: 14,
    fontWeight: "300",
    lineHeight: 20,
    textAlign: "center",
  },
  formStack: {
    gap: 18,
  },
  fieldLabel: {
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.3,
    marginBottom: 8,
    marginLeft: 4,
    textTransform: "uppercase",
  },
  input: {
    backgroundColor: colorTokens.surface.card,
    borderRadius: 14,
    borderWidth: 1,
    color: colorTokens.text.primary,
    fontSize: 14,
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  passwordLabelRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
  },
  forgotText: {
    color: rgbaToken(colorTokens.action.primaryBgRgb, 0.78),
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  errorBox: {
    alignItems: "center",
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  errorDot: {
    backgroundColor: colorTokens.status.error,
    borderRadius: 999,
    height: 7,
    width: 7,
  },
  errorText: {
    color: colorTokens.status.error,
    flex: 1,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.7,
    textTransform: "uppercase",
  },
  submitButton: {
    alignItems: "center",
    borderRadius: 14,
    height: 52,
    justifyContent: "center",
    shadowColor: colorTokens.action.primaryBg,
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.18,
    shadowRadius: 18,
  },
  disabled: {
    opacity: 0.7,
  },
  submitButtonText: {
    color: colorTokens.text.inverse,
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  panelCard: {
    backgroundColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.54),
    borderRadius: 20,
    borderWidth: 1,
    overflow: "hidden",
  },
  panelHeaderButton: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  panelHeaderTextWrap: {
    flex: 1,
    paddingRight: 12,
  },
  panelTitleRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  panelTitle: {
    color: colorTokens.text.primary,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  statusBadge: {
    borderColor: colorTokens.border.default,
    borderRadius: 999,
    borderWidth: 1,
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.6,
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 2,
    textTransform: "uppercase",
  },
  statusBadgeActive: {
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.1),
    borderColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.4),
    color: colorTokens.action.primaryBg,
  },
  panelSubtitle: {
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.6,
    marginTop: 5,
    textTransform: "uppercase",
  },
  chevronText: {
    color: colorTokens.text.muted,
    fontSize: 14,
    fontWeight: "800",
  },
  panelBody: {
    borderTopColor: colorTokens.border.default,
    borderTopWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  panelSectionLabel: {
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.2,
    marginBottom: 8,
    textTransform: "uppercase",
  },
  segmentedControl: {
    backgroundColor: colorTokens.surface.canvas,
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: "row",
    gap: 4,
    padding: 4,
  },
  segmentButton: {
    alignItems: "center",
    borderRadius: 10,
    flex: 1,
    height: 36,
    justifyContent: "center",
  },
  segmentButtonActive: {
    backgroundColor: colorTokens.action.primaryBg,
  },
  segmentButtonText: {
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  segmentButtonTextActive: {
    color: colorTokens.text.inverse,
  },
  backendInputWrap: {
    marginTop: 16,
  },
  helperText: {
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.5,
    marginTop: 8,
    textTransform: "uppercase",
  },
  connectionErrorText: {
    color: colorTokens.status.error,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.6,
    marginTop: 12,
    textTransform: "uppercase",
  },
  dividerRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 14,
    marginVertical: 2,
  },
  dividerLine: {
    backgroundColor: colorTokens.border.default,
    flex: 1,
    height: StyleSheet.hairlineWidth,
  },
  dividerText: {
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.4,
    textTransform: "uppercase",
  },
  registerLink: {
    alignItems: "center",
    paddingVertical: 2,
  },
  registerText: {
    color: colorTokens.text.muted,
    fontSize: 14,
    fontWeight: "300",
    textAlign: "center",
  },
  registerAction: {
    color: colorTokens.action.primaryBg,
    fontWeight: "700",
  },
  accountManagerLink: {
    alignItems: "center",
    paddingVertical: 2,
  },
  footer: {
    alignItems: "center",
    gap: 6,
    marginTop: 24,
  },
  footerTitle: {
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 2,
    textTransform: "uppercase",
  },
  footerStatus: {
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "700",
  },
  savedAccountButton: {
    backgroundColor: colorTokens.action.primaryBg,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  savedAccountButtonArrow: {
    color: rgbaToken(colorTokens.surface.cardRgb, 0.72),
    fontSize: 11,
    fontWeight: "700",
    lineHeight: 12,
  },
  savedAccountButtonText: {
    color: colorTokens.text.inverse,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.8,
    marginRight: 4,
    textTransform: "uppercase",
  },
  savedAccountList: {
    borderRadius: 14,
    borderWidth: 1,
    marginTop: 14,
    overflow: "hidden",
    paddingHorizontal: 12,
  },
  savedAccountRow: {
    borderColor: colorTokens.border.subtle,
    borderBottomWidth: 1,
    paddingVertical: 12,
  },
  savedAccountLastRow: {
    borderBottomWidth: 0,
  },
});

export default LoginScreen;
