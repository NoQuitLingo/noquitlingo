import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Settings2, X } from "lucide-react-native";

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
  advancedOpen: boolean;
  backendBaseUrl: string;
  backendOverrideEnabled: boolean;
  connectionError: string | null;
  email: string;
  error: string | null;
  loading: boolean;
  mode: LoginSurfaceMode;
  password: string;
  savedAccounts: LoginSurfaceAccount[];
  savedAccountError: string | null;
  switchingAccountId: string | null;
};

export type LoginSurfaceActions = {
  changeBackendBaseUrl: (value: string) => void;
  changeEmail: (value: string) => void;
  changePassword: (value: string) => void;
  closeAdvanced: () => void;
  openAccountManager: () => void;
  openAdvanced: () => void;
  openRegistration: () => void;
  selectBackendMode: (custom: boolean) => void;
  submit: () => void;
  useSavedAccount: (accountId: string) => void;
};

export type LoginSurfaceProps = {
  actions: LoginSurfaceActions;
  state: LoginSurfaceState;
};

function AdvancedSignInModal({ actions, state }: LoginSurfaceProps) {
  const activeSavedAccount = state.savedAccounts.find(
    (account) => account.id === state.activeSavedAccountId,
  );

  return (
    <Modal
      animationType="fade"
      onRequestClose={actions.closeAdvanced}
      statusBarTranslucent
      transparent
      visible={state.advancedOpen}
    >
      <SafeAreaView style={styles.modalSafeArea}>
        <Pressable
          accessible={false}
          onPress={actions.closeAdvanced}
          style={styles.modalBackdrop}
          testID="advanced-sign-in-backdrop"
        />
        <KeyboardAvoidingView
          behavior={Platform.select({ ios: "padding", android: "height" })}
          pointerEvents="box-none"
          style={styles.modalKeyboardAvoider}
        >
          <View
            accessibilityViewIsModal
            className="border border-border-default"
            style={[nativeWindFallbacks.borderDefault, styles.modalCard]}
          >
            <View style={styles.modalHeader}>
              <View style={styles.modalHeaderCopy}>
                <Text style={styles.modalTitle}>Advanced sign-in options</Text>
                <Text style={styles.modalSubtitle}>
                  Saved accounts and backend settings.
                </Text>
              </View>
              <Pressable
                accessibilityLabel="Close advanced sign-in options"
                accessibilityRole="button"
                hitSlop={10}
                onPress={actions.closeAdvanced}
                style={({ pressed }) => [
                  styles.modalCloseButton,
                  pressed ? styles.pressed : null,
                ]}
              >
                <X size={20} color={colorTokens.text.secondary} />
              </Pressable>
            </View>

            <ScrollView
              contentContainerStyle={styles.modalContent}
              contentInsetAdjustmentBehavior="automatic"
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {state.savedAccountError ? (
                <View
                  className="border"
                  style={[nativeWindFallbacks.dangerSoft, styles.errorBox]}
                >
                  <View style={styles.errorDot} />
                  <Text style={styles.errorText}>
                    {state.savedAccountError}
                  </Text>
                </View>
              ) : null}

              {state.savedAccounts.length > 0 ? (
                <View
                  className="border border-border-default"
                  style={[
                    nativeWindFallbacks.borderDefault,
                    styles.modalSection,
                  ]}
                >
                  <Text style={styles.sectionTitle}>
                    Signed in on this device
                  </Text>
                  <Text style={styles.sectionDescription}>
                    {activeSavedAccount
                      ? `Active: ${activeSavedAccount.email}`
                      : "Switch between saved sessions on this device."}
                  </Text>
                  <View
                    className="border border-border-default bg-surface-canvas"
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
                            <Text style={styles.savedAccountEmail}>
                              {account.email}
                            </Text>
                            <Text style={styles.savedAccountBackend}>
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
                              <View style={styles.activeAccountBadge}>
                                <Text style={styles.activeAccountBadgeText}>
                                  Active
                                </Text>
                              </View>
                            ) : null}
                            <Pressable
                              accessibilityLabel={`${isActive ? "Continue" : "Use"} ${account.email}`}
                              accessibilityRole="button"
                              disabled={
                                Boolean(state.switchingAccountId) ||
                                state.loading
                              }
                              onPress={() =>
                                actions.useSavedAccount(account.id)
                              }
                              style={({ pressed }) => [
                                styles.savedAccountButton,
                                state.switchingAccountId || state.loading
                                  ? styles.disabled
                                  : null,
                                pressed ? styles.pressed : null,
                              ]}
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
                            </Pressable>
                          </View>
                        </View>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              <View
                className="border border-border-default"
                style={[nativeWindFallbacks.borderDefault, styles.modalSection]}
              >
                <View style={styles.backendTitleRow}>
                  <Text style={styles.sectionTitle}>Backend</Text>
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
                <Text style={styles.sectionDescription}>
                  Use the default service or connect to your own backend.
                </Text>
                <Text style={styles.panelSectionLabel}>Connection Mode</Text>
                <View
                  className="border border-border-default"
                  style={[
                    nativeWindFallbacks.borderDefault,
                    styles.segmentedControl,
                  ]}
                >
                  <Pressable
                    accessibilityRole="radio"
                    accessibilityState={{
                      selected: !state.backendOverrideEnabled,
                    }}
                    onPress={() => actions.selectBackendMode(false)}
                    style={({ pressed }) => [
                      styles.segmentButton,
                      !state.backendOverrideEnabled
                        ? styles.segmentButtonActive
                        : null,
                      pressed ? styles.pressed : null,
                    ]}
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
                  </Pressable>
                  <Pressable
                    accessibilityRole="radio"
                    accessibilityState={{
                      selected: state.backendOverrideEnabled,
                    }}
                    onPress={() => actions.selectBackendMode(true)}
                    style={({ pressed }) => [
                      styles.segmentButton,
                      state.backendOverrideEnabled
                        ? styles.segmentButtonActive
                        : null,
                      pressed ? styles.pressed : null,
                    ]}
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
                  </Pressable>
                </View>

                {state.backendOverrideEnabled ? (
                  <View style={styles.backendInputWrap}>
                    <Text style={styles.fieldLabel}>Backend Base URL</Text>
                    <TextInput
                      accessibilityLabel="Backend Base URL"
                      autoCapitalize="none"
                      autoCorrect={false}
                      className="border border-border-default"
                      onChangeText={actions.changeBackendBaseUrl}
                      placeholder="https://your-domain.com"
                      placeholderTextColor={colorTokens.text.muted}
                      style={[nativeWindFallbacks.borderDefault, styles.input]}
                      value={state.backendBaseUrl}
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
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

export function LoginSurface({ actions, state }: LoginSurfaceProps) {
  const isAddAccountMode = state.mode === "add-account";
  const savedAccountSummary =
    state.savedAccounts.length > 0
      ? `${state.savedAccounts.length} saved ${state.savedAccounts.length === 1 ? "account" : "accounts"}`
      : null;
  const advancedSummary = [
    savedAccountSummary,
    state.backendOverrideEnabled ? "Custom backend" : "Default backend",
  ]
    .filter(Boolean)
    .join(" · ");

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
          contentContainerStyle={styles.scrollContent}
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          style={styles.scrollView}
        >
          <View style={styles.contentWrap}>
            <View style={styles.header}>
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

              <Pressable
                accessibilityLabel="Open advanced sign-in options"
                accessibilityRole="button"
                onPress={actions.openAdvanced}
                style={({ pressed }) => [
                  styles.advancedTrigger,
                  pressed ? styles.pressed : null,
                ]}
              >
                <Settings2 size={18} color={colorTokens.text.secondary} />
                <View style={styles.advancedTriggerCopy}>
                  <Text style={styles.advancedTriggerTitle}>Advanced</Text>
                  <Text numberOfLines={1} style={styles.advancedTriggerSummary}>
                    {advancedSummary}
                  </Text>
                </View>
              </Pressable>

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
      <AdvancedSignInModal actions={actions} state={state} />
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
  contentWrap: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 440,
  },
  header: {
    alignItems: "center",
    marginBottom: 32,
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
  advancedTrigger: {
    alignItems: "center",
    backgroundColor: rgbaToken(colorTokens.overlay.whiteRgb, 0.54),
    borderColor: colorTokens.border.default,
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: "row",
    gap: 12,
    minHeight: 50,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  advancedTriggerCopy: {
    flex: 1,
  },
  advancedTriggerTitle: {
    color: colorTokens.text.primary,
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0.7,
  },
  advancedTriggerSummary: {
    color: colorTokens.text.muted,
    fontSize: 11,
    marginTop: 3,
  },
  pressed: {
    opacity: 0.72,
  },
  modalSafeArea: {
    flex: 1,
    justifyContent: "center",
    padding: 20,
  },
  modalBackdrop: {
    backgroundColor: colorTokens.overlay.strong,
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  modalKeyboardAvoider: {
    flex: 1,
    justifyContent: "center",
  },
  modalCard: {
    alignSelf: "center",
    backgroundColor: colorTokens.surface.card,
    borderRadius: 24,
    borderWidth: 1,
    elevation: 12,
    maxHeight: "88%",
    maxWidth: 520,
    overflow: "hidden",
    shadowColor: colorTokens.overlay.scrim,
    shadowOffset: { width: 0, height: 18 },
    shadowOpacity: 0.24,
    shadowRadius: 30,
    width: "100%",
  },
  modalHeader: {
    alignItems: "center",
    borderBottomColor: colorTokens.border.default,
    borderBottomWidth: 1,
    flexDirection: "row",
    paddingHorizontal: 18,
    paddingVertical: 16,
  },
  modalHeaderCopy: {
    flex: 1,
    paddingRight: 12,
  },
  modalTitle: {
    color: colorTokens.text.primary,
    fontSize: 18,
    fontWeight: "800",
  },
  modalSubtitle: {
    color: colorTokens.text.muted,
    fontSize: 12,
    marginTop: 4,
  },
  modalCloseButton: {
    alignItems: "center",
    borderRadius: 18,
    height: 36,
    justifyContent: "center",
    width: 36,
  },
  modalContent: {
    gap: 16,
    padding: 16,
    paddingBottom: 24,
  },
  modalSection: {
    backgroundColor: colorTokens.surface.canvas,
    borderRadius: 18,
    borderWidth: 1,
    padding: 16,
  },
  sectionTitle: {
    color: colorTokens.text.primary,
    fontSize: 14,
    fontWeight: "800",
  },
  sectionDescription: {
    color: colorTokens.text.secondary,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 5,
  },
  backendTitleRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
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
  panelSectionLabel: {
    color: colorTokens.text.muted,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.2,
    marginBottom: 8,
    marginTop: 18,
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
  activeAccountBadge: {
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.1),
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  activeAccountBadgeText: {
    color: colorTokens.action.primaryBg,
    fontSize: 10,
    fontWeight: "800",
    textTransform: "uppercase",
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
    alignItems: "center",
    backgroundColor: colorTokens.action.primaryBg,
    borderRadius: 10,
    flexDirection: "row",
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
  savedAccountEmail: {
    color: colorTokens.text.primary,
    fontSize: 14,
    fontWeight: "600",
  },
  savedAccountBackend: {
    color: colorTokens.text.muted,
    fontSize: 11,
    marginTop: 4,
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
