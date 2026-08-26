import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { nativeWindFallbacks } from "../../styles/nativeWindFallbacks";
import { surfaceStyles } from "../../styles/surfaces";
import { colorTokens, rgbaToken } from "../../styles/tokens";

export type LoginSurfaceMode = "normal" | "add-account";

export type LoginSurfaceAccount = {
  backendBaseUrl: string;
  email: string;
  id: string;
};

export type LoginSurfaceState = {
  activeSavedAccountId: string | null;
  backendBaseUrl: string;
  backendOverrideEnabled: boolean;
  connectionError: string | null;
  connectionOpen: boolean;
  email: string;
  error: string | null;
  loading: boolean;
  mode: LoginSurfaceMode;
  password: string;
  savedAccounts: LoginSurfaceAccount[];
  savedAccountsOpen: boolean;
  switchingAccountId: string | null;
};

export type LoginSurfaceActions = {
  changeBackendBaseUrl: (value: string) => void;
  changeEmail: (value: string) => void;
  changePassword: (value: string) => void;
  openAccountManager: () => void;
  openRegistration: () => void;
  selectBackendMode: (custom: boolean) => void;
  submit: () => void;
  toggleConnection: () => void;
  toggleSavedAccounts: () => void;
  useSavedAccount: (accountId: string) => void;
};

export type LoginSurfaceProps = {
  actions: LoginSurfaceActions;
  state: LoginSurfaceState;
};

export function LoginSurface({ actions, state }: LoginSurfaceProps) {
  const isAddAccountMode = state.mode === "add-account";
  const activeSavedAccount = state.savedAccounts.find(
    (account) => account.id === state.activeSavedAccountId,
  );

  return (
    <SafeAreaView
      className="flex-1 bg-surface-canvas"
      style={surfaceStyles.page}
    >
      <KeyboardAvoidingView
        behavior={Platform.select({ ios: "padding", android: "height" })}
        style={styles.keyboardAvoider}
      >
        <ScrollView
          contentContainerStyle={
            state.connectionOpen || state.savedAccountsOpen
              ? [styles.scrollContent, styles.scrollContentExpanded]
              : styles.scrollContent
          }
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          style={styles.scrollView}
        >
          <View style={styles.contentWrap}>
            <View style={styles.header}>
              <View
                className="border border-border-default"
                style={[nativeWindFallbacks.primarySubtle, styles.brandPill]}
              >
                <Text style={styles.brandText}>LumoraLingo</Text>
              </View>
              <Text style={styles.titleText}>
                {isAddAccountMode ? "Add Account" : "Welcome Back"}
              </Text>
              <Text style={styles.subtitleText}>
                {isAddAccountMode
                  ? "Bind another account or return to an existing one."
                  : "Sign in to continue your linguistic journey."}
              </Text>
            </View>

            <View style={styles.formStack}>
              <View>
                <Text style={styles.fieldLabel}>Email Address</Text>
                <TextInput
                  testID="login-email-input"
                  accessibilityLabel="Email Address"
                  className="border border-border-default"
                  style={[nativeWindFallbacks.borderDefault, styles.input]}
                  placeholder="your@email.com"
                  placeholderTextColor={colorTokens.text.muted}
                  autoCapitalize="none"
                  keyboardType="email-address"
                  value={state.email}
                  onChangeText={actions.changeEmail}
                />
              </View>

              <View className="mt-4">
                <View style={styles.passwordLabelRow}>
                  <Text style={styles.fieldLabel}>Password</Text>
                  <Text style={styles.forgotText}>Forgot?</Text>
                </View>
                <TextInput
                  testID="login-password-input"
                  accessibilityLabel="Password"
                  className="border border-border-default"
                  style={[nativeWindFallbacks.borderDefault, styles.input]}
                  placeholder="Password"
                  placeholderTextColor={colorTokens.text.muted}
                  secureTextEntry
                  value={state.password}
                  onChangeText={actions.changePassword}
                />
              </View>

              {state.error ? (
                <View
                  className="border"
                  style={[nativeWindFallbacks.dangerSoft, styles.errorBox]}
                >
                  <View style={styles.errorDot} />
                  <Text style={styles.errorText}>{state.error}</Text>
                </View>
              ) : null}

              <TouchableOpacity
                testID="login-submit-button"
                accessibilityRole="button"
                className="bg-action-primary-bg"
                style={[
                  styles.submitButton,
                  state.loading ? styles.disabled : null,
                ]}
                onPress={actions.submit}
                disabled={state.loading}
              >
                {state.loading ? (
                  <ActivityIndicator color={colorTokens.text.inverse} />
                ) : (
                  <Text style={styles.submitButtonText}>Sign In</Text>
                )}
              </TouchableOpacity>

              <View
                className="border border-border-default"
                style={[nativeWindFallbacks.borderDefault, styles.panelCard]}
              >
                <TouchableOpacity
                  accessibilityLabel={
                    state.connectionOpen
                      ? "Hide connection settings"
                      : "Show connection settings"
                  }
                  accessibilityRole="button"
                  onPress={actions.toggleConnection}
                  style={styles.panelHeaderButton}
                >
                  <View style={styles.panelHeaderTextWrap}>
                    <View style={styles.panelTitleRow}>
                      <Text style={styles.panelTitle}>Connection Settings</Text>
                      <Text
                        style={[
                          styles.statusBadge,
                          state.backendOverrideEnabled
                            ? styles.statusBadgeActive
                            : null,
                        ]}
                      >
                        {state.backendOverrideEnabled ? "Custom" : "Default"}
                      </Text>
                    </View>
                    <Text style={styles.panelSubtitle} numberOfLines={1}>
                      {state.backendOverrideEnabled &&
                      state.backendBaseUrl.trim()
                        ? state.backendBaseUrl.trim()
                        : "Default backend"}
                    </Text>
                  </View>
                  <Text style={styles.chevronText}>
                    {state.connectionOpen ? "^" : "v"}
                  </Text>
                </TouchableOpacity>

                {state.connectionOpen ? (
                  <View style={styles.panelBody}>
                    <Text style={styles.panelSectionLabel}>
                      Connection Mode
                    </Text>
                    <View
                      className="border border-border-default"
                      style={[
                        nativeWindFallbacks.borderDefault,
                        styles.segmentedControl,
                      ]}
                    >
                      <TouchableOpacity
                        style={[
                          styles.segmentButton,
                          !state.backendOverrideEnabled
                            ? styles.segmentButtonActive
                            : null,
                        ]}
                        onPress={() => actions.selectBackendMode(false)}
                      >
                        <Text
                          style={[
                            styles.segmentButtonText,
                            !state.backendOverrideEnabled
                              ? styles.segmentButtonTextActive
                              : null,
                          ]}
                        >
                          Default
                        </Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[
                          styles.segmentButton,
                          state.backendOverrideEnabled
                            ? styles.segmentButtonActive
                            : null,
                        ]}
                        onPress={() => actions.selectBackendMode(true)}
                      >
                        <Text
                          style={[
                            styles.segmentButtonText,
                            state.backendOverrideEnabled
                              ? styles.segmentButtonTextActive
                              : null,
                          ]}
                        >
                          Custom
                        </Text>
                      </TouchableOpacity>
                    </View>

                    {state.backendOverrideEnabled ? (
                      <View style={styles.backendInputWrap}>
                        <Text style={styles.fieldLabel}>Backend Base URL</Text>
                        <TextInput
                          className="border border-border-default"
                          style={[
                            nativeWindFallbacks.borderDefault,
                            styles.input,
                          ]}
                          placeholder="https://your-domain.com"
                          placeholderTextColor={colorTokens.text.muted}
                          autoCapitalize="none"
                          autoCorrect={false}
                          value={state.backendBaseUrl}
                          onChangeText={actions.changeBackendBaseUrl}
                        />
                        <Text style={styles.helperText}>
                          Origin only. Do not include /api.
                        </Text>
                      </View>
                    ) : null}

                    {state.connectionError ? (
                      <Text style={styles.connectionErrorText}>
                        {state.connectionError}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
              </View>

              {state.savedAccounts.length > 0 ? (
                <View
                  className="mt-4 rounded-xl border border-border-default bg-surface-card p-4"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <TouchableOpacity
                    accessibilityLabel={
                      state.savedAccountsOpen
                        ? "Hide signed in accounts"
                        : "Show signed in accounts"
                    }
                    accessibilityRole="button"
                    onPress={actions.toggleSavedAccounts}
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
                      {state.savedAccounts.length}{" "}
                      {state.savedAccountsOpen ? "^" : "v"}
                    </Text>
                  </TouchableOpacity>
                  {state.savedAccountsOpen ? (
                    <View
                      className="mt-4 rounded-lg border border-border-default bg-surface-canvas"
                      style={[
                        nativeWindFallbacks.borderDefault,
                        styles.savedAccountList,
                      ]}
                    >
                      {state.savedAccounts.map((account, index) => {
                        const isActive =
                          account.id === state.activeSavedAccountId;
                        const isSwitching =
                          state.switchingAccountId === account.id;
                        const isLast = index === state.savedAccounts.length - 1;
                        return (
                          <View
                            key={account.id}
                            testID={`login-saved-account-row-${account.id}`}
                            style={[
                              styles.savedAccountRow,
                              isLast ? styles.savedAccountLastRow : null,
                            ]}
                          >
                            <View
                              testID={`login-saved-account-identity-${account.id}`}
                              style={styles.savedAccountIdentity}
                            >
                              <Text className="text-text-primary font-medium">
                                {account.email}
                              </Text>
                              <Text className="text-text-muted text-xs mt-1">
                                {account.backendBaseUrl}
                              </Text>
                            </View>
                            <View
                              testID={`login-saved-account-actions-${account.id}`}
                              style={[
                                styles.savedAccountActions,
                                isActive ? null : styles.savedAccountActionsEnd,
                              ]}
                            >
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
                                onPress={() =>
                                  actions.useSavedAccount(account.id)
                                }
                                disabled={
                                  Boolean(state.switchingAccountId) ||
                                  state.loading
                                }
                                className="flex-row items-center rounded-lg px-3 py-1.5"
                                style={styles.savedAccountButton}
                              >
                                <Text style={styles.savedAccountButtonText}>
                                  {isSwitching
                                    ? "Checking"
                                    : isActive
                                      ? "Continue"
                                      : "Use"}
                                </Text>
                                <Text style={styles.savedAccountButtonArrow}>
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

              <View style={styles.dividerRow}>
                <View style={styles.dividerLine} />
                <Text style={styles.dividerText}>or</Text>
                <View style={styles.dividerLine} />
              </View>

              <TouchableOpacity
                style={styles.registerLink}
                onPress={actions.openRegistration}
              >
                <Text style={styles.registerText}>
                  {isAddAccountMode
                    ? "Need a brand new account? "
                    : "Don't have an account? "}
                  <Text style={styles.registerAction}>Create one now</Text>
                </Text>
              </TouchableOpacity>

              {isAddAccountMode ? (
                <TouchableOpacity
                  style={styles.accountManagerLink}
                  onPress={actions.openAccountManager}
                >
                  <Text style={styles.registerAction}>
                    Back to account manager
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>

            <View style={styles.footer}>
              <Text style={styles.footerTitle}>
                LumoraLingo English Platform
              </Text>
              <Text style={styles.footerStatus}>v2.0.0 - SYSTEM_READY</Text>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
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
  savedAccountActions: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 10,
    minHeight: 32,
  },
  savedAccountActionsEnd: {
    justifyContent: "flex-end",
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
  savedAccountIdentity: {
    width: "100%",
  },
  savedAccountList: {
    borderRadius: 14,
    borderWidth: 1,
    marginTop: 14,
    overflow: "hidden",
    paddingHorizontal: 12,
  },
  savedAccountRow: {
    alignItems: "stretch",
    borderColor: colorTokens.border.subtle,
    borderBottomWidth: 1,
    paddingVertical: 12,
  },
  savedAccountLastRow: {
    borderBottomWidth: 0,
  },
});
