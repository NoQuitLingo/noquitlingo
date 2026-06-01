import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { nativeWindFallbacks } from "../../styles/nativeWindFallbacks";
import { surfaceStyles } from "../../styles/surfaces";
import { colorTokens, rgbaToken } from "../../styles/tokens";

export type LoginStoryAccount = {
  id: string;
  email: string;
  backendBaseUrl: string;
  active?: boolean;
  switching?: boolean;
};

export type LoginStorySurfaceProps = {
  mode?: "normal" | "add-account";
  email?: string;
  password?: string;
  loading?: boolean;
  error?: string;
  connectionOpen?: boolean;
  connectionError?: string;
  backendOverrideEnabled?: boolean;
  backendBaseUrl?: string;
  savedAccounts?: LoginStoryAccount[];
  savedAccountsOpen?: boolean;
};

export function LoginStorySurface({
  mode = "normal",
  email = "learner@example.com",
  password = "********",
  loading = false,
  error,
  connectionOpen = false,
  connectionError,
  backendOverrideEnabled = false,
  backendBaseUrl = "https://api.lumoralingo.local",
  savedAccounts = [],
  savedAccountsOpen = false,
}: LoginStorySurfaceProps) {
  const isAddAccountMode = mode === "add-account";
  const activeAccount = savedAccounts.find((account) => account.active);

  return (
    <View className="bg-surface-canvas p-5" style={surfaceStyles.page}>
      <View style={styles.contentWrap}>
        <View style={styles.header}>
          <View className="border border-border-default" style={[nativeWindFallbacks.primarySubtle, styles.brandPill]}>
            <Text style={styles.brandText}>LumoraLingo</Text>
          </View>
          <Text style={styles.titleText}>{isAddAccountMode ? "Add Account" : "Welcome Back"}</Text>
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
              editable={false}
              className="border border-border-default"
              style={[nativeWindFallbacks.borderDefault, styles.input]}
              placeholder="your@email.com"
              placeholderTextColor={colorTokens.text.muted}
              value={email}
            />
          </View>

          <View style={styles.fieldGap}>
            <View style={styles.passwordLabelRow}>
              <Text style={styles.fieldLabel}>Password</Text>
              <Text style={styles.forgotText}>Forgot?</Text>
            </View>
            <TextInput
              editable={false}
              className="border border-border-default"
              style={[nativeWindFallbacks.borderDefault, styles.input]}
              placeholder="********"
              placeholderTextColor={colorTokens.text.muted}
              secureTextEntry
              value={password}
            />
          </View>

          {error ? (
            <View className="border" style={[nativeWindFallbacks.dangerSoft, styles.errorBox]}>
              <View style={styles.errorDot} />
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          <Pressable className="bg-action-primary-bg" style={[styles.submitButton, loading ? styles.disabled : null]}>
            {loading ? (
              <ActivityIndicator color={colorTokens.text.inverse} />
            ) : (
              <Text style={styles.submitButtonText}>Sign In</Text>
            )}
          </Pressable>

          <View className="border border-border-default" style={[nativeWindFallbacks.borderDefault, styles.panelCard]}>
            <View style={styles.panelHeaderButton}>
              <View style={styles.panelHeaderTextWrap}>
                <View style={styles.panelTitleRow}>
                  <Text style={styles.panelTitle}>Connection Settings</Text>
                  <Text style={[styles.statusBadge, backendOverrideEnabled ? styles.statusBadgeActive : null]}>
                    {backendOverrideEnabled ? "Custom" : "Default"}
                  </Text>
                </View>
                <Text style={styles.panelSubtitle} numberOfLines={1}>
                  {backendOverrideEnabled ? backendBaseUrl : "Default backend"}
                </Text>
              </View>
              <Text style={styles.chevronText}>{connectionOpen ? "^" : "v"}</Text>
            </View>

            {connectionOpen ? (
              <View style={styles.panelBody}>
                <Text style={styles.panelSectionLabel}>Connection Mode</Text>
                <View className="border border-border-default" style={[nativeWindFallbacks.borderDefault, styles.segmentedControl]}>
                  <View style={[styles.segmentButton, !backendOverrideEnabled ? styles.segmentButtonActive : null]}>
                    <Text style={[styles.segmentButtonText, !backendOverrideEnabled ? styles.segmentButtonTextActive : null]}>Default</Text>
                  </View>
                  <View style={[styles.segmentButton, backendOverrideEnabled ? styles.segmentButtonActive : null]}>
                    <Text style={[styles.segmentButtonText, backendOverrideEnabled ? styles.segmentButtonTextActive : null]}>Custom</Text>
                  </View>
                </View>

                {backendOverrideEnabled ? (
                  <View style={styles.backendInputWrap}>
                    <Text style={styles.fieldLabel}>Backend Base URL</Text>
                    <TextInput
                      editable={false}
                      className="border border-border-default"
                      style={[nativeWindFallbacks.borderDefault, styles.input]}
                      placeholder="https://your-domain.com"
                      placeholderTextColor={colorTokens.text.muted}
                      value={backendBaseUrl}
                    />
                    <Text style={styles.helperText}>Origin only. Do not include /api.</Text>
                  </View>
                ) : null}

                {connectionError ? <Text style={styles.connectionErrorText}>{connectionError}</Text> : null}
              </View>
            ) : null}
          </View>

          {savedAccounts.length > 0 ? (
            <View className="rounded-xl border border-border-default bg-surface-card p-4" style={nativeWindFallbacks.borderDefault}>
              <View className="flex-row items-center justify-between">
                <View className="flex-1 pr-4">
                  <Text className="text-text-primary font-medium">Signed in on this device</Text>
                  <Text className="text-text-secondary text-xs mt-1 leading-5">
                    {activeAccount ? `Active: ${activeAccount.email}` : "Switch between saved sessions on this device."}
                  </Text>
                </View>
                <Text className="text-text-muted text-xs uppercase tracking-wider">
                  {savedAccounts.length} {savedAccountsOpen ? "^" : "v"}
                </Text>
              </View>

              {savedAccountsOpen ? (
                <View className="mt-4 rounded-lg border border-border-default bg-surface-canvas" style={[nativeWindFallbacks.borderDefault, styles.savedAccountList]}>
                  {savedAccounts.map((account, index) => {
                    const isLast = index === savedAccounts.length - 1;
                    return (
                      <View key={account.id} className="flex-row items-center justify-between py-3" style={[styles.savedAccountRow, isLast ? styles.savedAccountLastRow : null]}>
                        <View className="flex-1 pr-3">
                          <Text className="text-text-primary font-medium">{account.email}</Text>
                          <Text className="text-text-muted text-xs mt-1">{account.backendBaseUrl}</Text>
                        </View>
                        <View className="flex-row items-center gap-2">
                          {account.active ? (
                            <View className="rounded-full px-2.5 py-1" style={nativeWindFallbacks.primarySoft}>
                              <Text className="text-action-primary-bg text-[10px] font-bold uppercase">Active</Text>
                            </View>
                          ) : null}
                          <View style={styles.savedAccountButton}>
                            <Text style={styles.savedAccountButtonText}>{account.switching ? "Checking" : account.active ? "Continue" : "Use"}</Text>
                            <Text style={styles.savedAccountButtonArrow}>{">"}</Text>
                          </View>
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

          <Text style={styles.registerText}>
            {isAddAccountMode ? "Need a brand new account? " : "Don't have an account? "}
            <Text style={styles.registerAction}>Create one now</Text>
          </Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  contentWrap: { width: "100%" },
  header: { alignItems: "center", marginBottom: 28 },
  brandPill: { borderRadius: 999, paddingHorizontal: 16, paddingVertical: 8, marginBottom: 18 },
  brandText: { color: colorTokens.action.primaryBg, fontWeight: "800", letterSpacing: 1.2 },
  titleText: { color: colorTokens.text.primary, fontSize: 32, fontWeight: "800", marginBottom: 8 },
  subtitleText: { color: colorTokens.text.secondary, fontSize: 14, lineHeight: 22, textAlign: "center" },
  formStack: { gap: 0 },
  fieldGap: { marginTop: 16 },
  passwordLabelRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  fieldLabel: { color: colorTokens.text.secondary, fontSize: 12, fontWeight: "700", marginBottom: 8, textTransform: "uppercase" },
  forgotText: { color: colorTokens.action.primaryBg, fontSize: 12, fontWeight: "700" },
  input: { backgroundColor: colorTokens.surface.card, borderRadius: 14, color: colorTokens.text.primary, paddingHorizontal: 14, paddingVertical: 12 },
  errorBox: { alignItems: "center", borderRadius: 12, flexDirection: "row", marginTop: 16, padding: 12 },
  errorDot: { backgroundColor: colorTokens.status.error, borderRadius: 999, height: 8, marginRight: 8, width: 8 },
  errorText: { color: colorTokens.status.error, flex: 1, fontSize: 12, lineHeight: 18 },
  submitButton: { alignItems: "center", borderRadius: 999, marginTop: 22, paddingVertical: 15 },
  disabled: { opacity: 0.6 },
  submitButtonText: { color: colorTokens.text.inverse, fontSize: 16, fontWeight: "800" },
  panelCard: { backgroundColor: colorTokens.surface.card, borderRadius: 16, marginTop: 16, overflow: "hidden" },
  panelHeaderButton: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", padding: 14 },
  panelHeaderTextWrap: { flex: 1, paddingRight: 12 },
  panelTitleRow: { alignItems: "center", flexDirection: "row", gap: 8 },
  panelTitle: { color: colorTokens.text.primary, fontWeight: "700" },
  statusBadge: { backgroundColor: colorTokens.surface.canvas, borderRadius: 999, color: colorTokens.text.muted, fontSize: 10, fontWeight: "800", overflow: "hidden", paddingHorizontal: 8, paddingVertical: 3, textTransform: "uppercase" },
  statusBadgeActive: { backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.12), color: colorTokens.action.primaryBg },
  panelSubtitle: { color: colorTokens.text.muted, fontSize: 12, marginTop: 4 },
  chevronText: { color: colorTokens.text.muted, fontSize: 14, fontWeight: "800" },
  panelBody: { borderTopColor: colorTokens.border.default, borderTopWidth: StyleSheet.hairlineWidth, padding: 14 },
  panelSectionLabel: { color: colorTokens.text.muted, fontSize: 11, fontWeight: "800", marginBottom: 8, textTransform: "uppercase" },
  segmentedControl: { backgroundColor: colorTokens.surface.canvas, borderRadius: 12, flexDirection: "row", padding: 4 },
  segmentButton: { alignItems: "center", borderRadius: 10, flex: 1, paddingVertical: 8 },
  segmentButtonActive: { backgroundColor: colorTokens.surface.card },
  segmentButtonText: { color: colorTokens.text.muted, fontSize: 12, fontWeight: "800" },
  segmentButtonTextActive: { color: colorTokens.text.primary },
  backendInputWrap: { marginTop: 14 },
  helperText: { color: colorTokens.text.muted, fontSize: 11, marginTop: 7 },
  connectionErrorText: { color: colorTokens.status.error, fontSize: 12, lineHeight: 18, marginTop: 10 },
  savedAccountList: { overflow: "hidden" },
  savedAccountRow: { borderBottomColor: colorTokens.border.default, borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12 },
  savedAccountLastRow: { borderBottomWidth: 0 },
  savedAccountButton: { alignItems: "center", backgroundColor: colorTokens.text.primary, borderRadius: 10, flexDirection: "row", paddingHorizontal: 12, paddingVertical: 7 },
  savedAccountButtonText: { color: colorTokens.text.inverse, fontSize: 11, fontWeight: "800" },
  savedAccountButtonArrow: { color: colorTokens.text.inverse, fontSize: 12, fontWeight: "800", marginLeft: 5 },
  dividerRow: { alignItems: "center", flexDirection: "row", gap: 10, marginVertical: 20 },
  dividerLine: { backgroundColor: colorTokens.border.default, flex: 1, height: StyleSheet.hairlineWidth },
  dividerText: { color: colorTokens.text.muted, fontSize: 12, textTransform: "uppercase" },
  registerText: { color: colorTokens.text.secondary, fontSize: 13, textAlign: "center" },
  registerAction: { color: colorTokens.action.primaryBg, fontWeight: "800" },
});
