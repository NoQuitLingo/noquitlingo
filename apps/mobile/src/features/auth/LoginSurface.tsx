import { useEffect, useRef, useState } from "react";
import { StatusBar } from "expo-status-bar";
import { validateBackendOriginInput } from "@lumoralingo/shared";
import {
  ActivityIndicator,
  AccessibilityInfo,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  Eye,
  EyeOff,
  Settings2,
  X,
} from "lucide-react-native";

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
  reviewOptionsForError: boolean;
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

type ServerOptionProps = {
  description: string;
  isLast?: boolean;
  label: string;
  onPress: () => void;
  selected: boolean;
};

function usePoliteAnnouncement(message: string | null) {
  const previousMessageRef = useRef<string | null>(null);

  useEffect(() => {
    if (
      Platform.OS === "ios" &&
      message &&
      message !== previousMessageRef.current
    ) {
      AccessibilityInfo.announceForAccessibilityWithOptions?.(message, {
        priority: "low",
        queue: true,
      });
    }
    previousMessageRef.current = message;
  }, [message]);
}

function getServerHost(value: string): string {
  const trimmed = value.trim();
  try {
    return new URL(trimmed).hostname || trimmed;
  } catch {
    return trimmed;
  }
}

function ServerOption({
  description,
  isLast = false,
  label,
  onPress,
  selected,
}: ServerOptionProps) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      android_ripple={{ color: colorTokens.surface.subtle }}
      onPress={onPress}
      style={[styles.optionRow, isLast ? styles.optionRowLast : null]}
    >
      <View style={styles.optionCopy}>
        <Text style={styles.optionTitle}>{label}</Text>
        <Text style={styles.optionDescription}>{description}</Text>
      </View>
      <View
        style={[
          styles.radioIndicator,
          selected ? styles.radioIndicatorSelected : null,
        ]}
      >
        {selected ? <Check color={colorTokens.text.inverse} size={14} /> : null}
      </View>
    </Pressable>
  );
}

function AdvancedSignInModal({ actions, state }: LoginSurfaceProps) {
  const [draftBackendBaseUrl, setDraftBackendBaseUrl] = useState(
    state.backendBaseUrl,
  );
  const [draftBackendOverrideEnabled, setDraftBackendOverrideEnabled] =
    useState(state.backendOverrideEnabled);
  const [serverUrlFocused, setServerUrlFocused] = useState(false);
  const [serverUrlTouched, setServerUrlTouched] = useState(false);

  useEffect(() => {
    if (!state.advancedOpen) return;
    setDraftBackendBaseUrl(state.backendBaseUrl);
    setDraftBackendOverrideEnabled(state.backendOverrideEnabled);
    setServerUrlFocused(false);
    setServerUrlTouched(false);
  }, [state.advancedOpen, state.backendBaseUrl, state.backendOverrideEnabled]);

  const serverSettingsChanged =
    draftBackendOverrideEnabled !== state.backendOverrideEnabled ||
    (draftBackendOverrideEnabled &&
      draftBackendBaseUrl.trim() !== state.backendBaseUrl.trim());
  const backendOriginResult = validateBackendOriginInput(draftBackendBaseUrl);
  const draftValidationError =
    draftBackendOverrideEnabled && "reason" in backendOriginResult
      ? backendOriginResult.reason === "empty"
        ? "Enter the URL for your self-hosted server."
        : "Enter an origin such as https://learn.example.com — without /api."
      : null;
  const draftError = serverUrlTouched ? draftValidationError : null;
  const canSaveServer =
    serverSettingsChanged &&
    (!draftBackendOverrideEnabled || backendOriginResult.ok);
  const visibleConnectionError =
    draftError ?? (!serverSettingsChanged ? state.connectionError : null);

  usePoliteAnnouncement(state.savedAccountError ?? visibleConnectionError);

  const handleSaveServer = () => {
    if (!canSaveServer) {
      return;
    }

    actions.selectBackendMode(draftBackendOverrideEnabled);
    if (draftBackendOverrideEnabled && backendOriginResult.ok) {
      actions.changeBackendBaseUrl(backendOriginResult.origin);
    }
    actions.closeAdvanced();
  };

  return (
    <Modal
      animationType="fade"
      hardwareAccelerated
      navigationBarTranslucent
      onRequestClose={actions.closeAdvanced}
      presentationStyle="overFullScreen"
      statusBarTranslucent
      transparent
      visible={state.advancedOpen}
    >
      <View style={styles.modalRoot}>
        <Pressable
          accessible={false}
          onPress={actions.closeAdvanced}
          style={styles.modalBackdrop}
          testID="advanced-sign-in-backdrop"
        />
        <KeyboardAvoidingView
          behavior="padding"
          pointerEvents="box-none"
          style={styles.modalKeyboardAvoider}
        >
          <SafeAreaView
            accessibilityViewIsModal
            edges={["bottom"]}
            style={styles.modalSheet}
          >
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Sign-in options</Text>
              <Pressable
                accessibilityLabel="Close sign-in options"
                accessibilityRole="button"
                android_ripple={{ color: colorTokens.border.default }}
                hitSlop={8}
                onPress={actions.closeAdvanced}
                style={styles.iconButton}
              >
                <X color={colorTokens.text.secondary} size={21} />
              </Pressable>
            </View>

            <ScrollView
              automaticallyAdjustKeyboardInsets
              contentContainerStyle={styles.modalContent}
              keyboardDismissMode="on-drag"
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              style={styles.modalScroll}
            >
              {state.savedAccounts.length > 0 || state.savedAccountError ? (
                <View style={styles.modalSection}>
                  <View style={styles.sectionHeader}>
                    <Text style={styles.sectionTitle}>
                      Accounts on this device
                    </Text>
                    <Text style={styles.sectionDescription}>
                      Choose a saved session.
                    </Text>
                  </View>
                  {state.savedAccountError ? (
                    <View
                      accessibilityLiveRegion="polite"
                      style={styles.errorBox}
                    >
                      <View style={styles.errorDot} />
                      <View style={styles.errorCopy}>
                        <Text style={styles.errorText}>
                          {state.savedAccountError}
                        </Text>
                      </View>
                    </View>
                  ) : null}
                  {state.savedAccounts.length > 0 ? (
                    <View style={styles.optionGroup}>
                      {state.savedAccounts.map((account, index) => {
                        const isActive =
                          account.id === state.activeSavedAccountId;
                        const isSwitching =
                          state.switchingAccountId === account.id;
                        const isLast = index === state.savedAccounts.length - 1;
                        const isDisabled =
                          Boolean(state.switchingAccountId) || state.loading;
                        const accountHost = getServerHost(
                          account.backendBaseUrl,
                        );
                        const accountAction = isSwitching
                          ? "Switching to"
                          : isActive
                            ? "Continue"
                            : "Use";
                        const accountStatus = isSwitching
                          ? "Switching"
                          : isActive
                            ? "Current account"
                            : "Saved account";

                        return (
                          <Pressable
                            accessibilityLabel={`${accountAction} ${account.email}. Server ${accountHost}. ${accountStatus}.`}
                            accessibilityRole="button"
                            accessibilityState={{
                              busy: isSwitching,
                              disabled: isDisabled,
                            }}
                            android_ripple={{
                              color: colorTokens.surface.subtle,
                            }}
                            disabled={isDisabled}
                            key={account.id}
                            onPress={() => actions.useSavedAccount(account.id)}
                            style={[
                              styles.savedAccountRow,
                              isLast ? styles.optionRowLast : null,
                              isDisabled ? styles.disabled : null,
                            ]}
                            testID={`login-saved-account-row-${account.id}`}
                          >
                            <View
                              style={styles.savedAccountIdentity}
                              testID={`login-saved-account-identity-${account.id}`}
                            >
                              <Text
                                numberOfLines={1}
                                style={styles.savedAccountEmail}
                              >
                                {account.email}
                              </Text>
                              <View style={styles.savedAccountMetaRow}>
                                <Text
                                  numberOfLines={1}
                                  style={styles.savedAccountBackend}
                                >
                                  {accountHost}
                                </Text>
                                {isActive ? (
                                  <View style={styles.currentAccountBadge}>
                                    <Text
                                      style={styles.currentAccountBadgeText}
                                    >
                                      Current
                                    </Text>
                                  </View>
                                ) : null}
                              </View>
                            </View>
                            <View
                              style={styles.savedAccountAction}
                              testID={`login-saved-account-actions-${account.id}`}
                            >
                              {isSwitching ? (
                                <ActivityIndicator
                                  color={colorTokens.text.secondary}
                                  size="small"
                                />
                              ) : (
                                <ArrowRight
                                  color={colorTokens.text.muted}
                                  size={18}
                                />
                              )}
                            </View>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : null}
                </View>
              ) : null}

              <View style={styles.modalSection}>
                <View style={styles.sectionHeader}>
                  <Text style={styles.sectionTitle}>
                    Server for email sign-in
                  </Text>
                  <Text style={styles.sectionDescription}>
                    Choose where manual email sign-in sends your credentials.
                  </Text>
                </View>
                <View style={styles.optionGroup}>
                  <ServerOption
                    description="Recommended for most learners"
                    label="LumoraLingo service"
                    onPress={() => {
                      setDraftBackendOverrideEnabled(false);
                      setServerUrlTouched(false);
                    }}
                    selected={!draftBackendOverrideEnabled}
                  />
                  <ServerOption
                    description="Connect to a self-hosted server"
                    isLast
                    label="Self-hosted server"
                    onPress={() => {
                      setDraftBackendOverrideEnabled(true);
                      setServerUrlTouched(false);
                    }}
                    selected={draftBackendOverrideEnabled}
                  />
                </View>

                {draftBackendOverrideEnabled ? (
                  <View style={styles.backendInputBlock}>
                    <Text style={styles.fieldLabel}>Server URL</Text>
                    <View
                      style={[
                        styles.inputShell,
                        serverUrlFocused ? styles.inputShellFocused : null,
                        draftError ? styles.inputShellError : null,
                      ]}
                    >
                      <TextInput
                        accessibilityLabel="Server URL"
                        autoCapitalize="none"
                        autoCorrect={false}
                        keyboardType="url"
                        onChangeText={(value) => {
                          setDraftBackendBaseUrl(value);
                          setServerUrlTouched(false);
                        }}
                        onBlur={() => {
                          setServerUrlFocused(false);
                          setServerUrlTouched(true);
                        }}
                        onFocus={() => setServerUrlFocused(true)}
                        placeholder="https://your-domain.com"
                        placeholderTextColor={colorTokens.text.disabled}
                        returnKeyType="done"
                        style={styles.textInput}
                        value={draftBackendBaseUrl}
                      />
                    </View>
                    <Text style={styles.helperText}>
                      Enter the origin only — do not include /api.
                    </Text>
                  </View>
                ) : null}

                {visibleConnectionError ? (
                  <View
                    accessibilityLiveRegion="polite"
                    style={styles.inlineError}
                  >
                    <View style={styles.errorDot} />
                    <View style={styles.errorCopy}>
                      <Text style={styles.errorText}>
                        {visibleConnectionError}
                      </Text>
                    </View>
                  </View>
                ) : null}

                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{
                    disabled: !canSaveServer,
                  }}
                  android_ripple={{
                    color: rgbaToken(colorTokens.overlay.whiteRgb, 0.14),
                  }}
                  disabled={!canSaveServer}
                  onPress={handleSaveServer}
                  style={[
                    styles.saveServerButton,
                    !canSaveServer ? styles.saveServerButtonDisabled : null,
                  ]}
                >
                  <Text
                    style={[
                      styles.saveServerButtonText,
                      !canSaveServer ? styles.submitButtonTextDisabled : null,
                    ]}
                  >
                    Save server
                  </Text>
                </Pressable>
              </View>
            </ScrollView>
          </SafeAreaView>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

export function LoginSurface({ actions, state }: LoginSurfaceProps) {
  const safeAreaInsets = useSafeAreaInsets();
  const emailInputRef = useRef<TextInput>(null);
  const passwordInputRef = useRef<TextInput>(null);
  const [emailFocused, setEmailFocused] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  const [validationAttempted, setValidationAttempted] = useState(false);
  const isAddAccountMode = state.mode === "add-account";
  const emailMissing = validationAttempted && !state.email.trim();
  const passwordMissing = validationAttempted && !state.password;
  const validationAnnouncement = [
    emailMissing ? "Enter your email." : null,
    passwordMissing ? "Enter your password." : null,
  ]
    .filter(Boolean)
    .join(" ");

  usePoliteAnnouncement(validationAnnouncement || state.error);

  const androidSafeAreaContentStyle =
    Platform.OS === "android"
      ? {
          paddingBottom: Math.max(32, safeAreaInsets.bottom + 16),
          paddingLeft: Math.max(24, safeAreaInsets.left + 24),
          paddingRight: Math.max(24, safeAreaInsets.right + 24),
          paddingTop: isAddAccountMode
            ? Math.max(64, safeAreaInsets.top + 32)
            : Math.max(32, safeAreaInsets.top + 16),
        }
      : null;

  const handleSubmit = () => {
    if (state.loading) return;

    if (!state.email.trim() || !state.password) {
      setValidationAttempted(true);
      if (!state.email.trim()) {
        emailInputRef.current?.focus();
      } else {
        passwordInputRef.current?.focus();
      }
      return;
    }

    actions.submit();
  };

  let configuredServerHost: string | null = null;
  if (state.backendOverrideEnabled && state.backendBaseUrl.trim()) {
    configuredServerHost = getServerHost(state.backendBaseUrl);
  }

  return (
    <View style={[surfaceStyles.page, styles.page]}>
      <StatusBar style={state.advancedOpen ? "light" : "dark"} />
      <KeyboardAvoidingView behavior="padding" style={styles.keyboardAvoider}>
        <ScrollView
          contentContainerStyle={[
            styles.scrollContent,
            isAddAccountMode
              ? styles.scrollContentTopAligned
              : styles.scrollContentCentered,
            androidSafeAreaContentStyle,
          ]}
          contentInset={
            Platform.OS === "ios"
              ? {
                  bottom: safeAreaInsets.bottom,
                  left: safeAreaInsets.left,
                  right: safeAreaInsets.right,
                  top: safeAreaInsets.top,
                }
              : undefined
          }
          contentInsetAdjustmentBehavior="never"
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          scrollIndicatorInsets={
            Platform.OS === "ios"
              ? {
                  bottom: safeAreaInsets.bottom,
                  left: safeAreaInsets.left,
                  right: safeAreaInsets.right,
                  top: safeAreaInsets.top,
                }
              : undefined
          }
          style={styles.scrollView}
        >
          <View style={styles.contentWrap}>
            {isAddAccountMode ? (
              <View style={styles.navigationRow}>
                <Pressable
                  accessibilityLabel="Back to account manager"
                  accessibilityRole="button"
                  android_ripple={{ color: colorTokens.border.default }}
                  onPress={actions.openAccountManager}
                  style={styles.backButton}
                >
                  <ChevronLeft color={colorTokens.text.secondary} size={23} />
                </Pressable>
              </View>
            ) : null}

            <View style={styles.header}>
              <Text style={styles.titleText}>
                {isAddAccountMode ? "Welcome" : "Welcome back"}
              </Text>
              <Text style={styles.subtitleText}>
                {isAddAccountMode
                  ? "Sign in with another account on this device."
                  : "Continue where you left off."}
              </Text>
            </View>

            <View style={styles.formStack}>
              <View style={styles.formFields}>
                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>Email</Text>
                  <View
                    style={[
                      styles.inputShell,
                      emailFocused ? styles.inputShellFocused : null,
                      emailMissing ? styles.inputShellError : null,
                    ]}
                  >
                    <TextInput
                      accessibilityLabel="Email Address"
                      autoCapitalize="none"
                      autoComplete="email"
                      autoCorrect={false}
                      keyboardType="email-address"
                      onBlur={() => setEmailFocused(false)}
                      onChangeText={actions.changeEmail}
                      onFocus={() => setEmailFocused(true)}
                      onSubmitEditing={() => passwordInputRef.current?.focus()}
                      placeholder="name@example.com"
                      placeholderTextColor={colorTokens.text.disabled}
                      ref={emailInputRef}
                      returnKeyType="next"
                      style={styles.textInput}
                      testID="login-email-input"
                      value={state.email}
                    />
                  </View>
                  {emailMissing ? (
                    <Text
                      accessibilityLiveRegion="polite"
                      style={styles.fieldErrorText}
                    >
                      Enter your email.
                    </Text>
                  ) : null}
                </View>

                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>Password</Text>
                  <View
                    style={[
                      styles.inputShell,
                      passwordFocused ? styles.inputShellFocused : null,
                      passwordMissing ? styles.inputShellError : null,
                    ]}
                  >
                    <TextInput
                      accessibilityLabel="Password"
                      autoComplete="current-password"
                      onBlur={() => setPasswordFocused(false)}
                      onChangeText={actions.changePassword}
                      onFocus={() => setPasswordFocused(true)}
                      onSubmitEditing={handleSubmit}
                      placeholder="Enter your password"
                      placeholderTextColor={colorTokens.text.disabled}
                      ref={passwordInputRef}
                      returnKeyType="go"
                      secureTextEntry={!passwordVisible}
                      style={styles.textInput}
                      testID="login-password-input"
                      value={state.password}
                    />
                    <Pressable
                      accessibilityLabel={
                        passwordVisible ? "Hide password" : "Show password"
                      }
                      accessibilityRole="button"
                      android_ripple={{ color: colorTokens.border.default }}
                      hitSlop={6}
                      onPress={() => setPasswordVisible((visible) => !visible)}
                      style={styles.passwordVisibilityButton}
                    >
                      {passwordVisible ? (
                        <EyeOff color={colorTokens.text.muted} size={19} />
                      ) : (
                        <Eye color={colorTokens.text.muted} size={19} />
                      )}
                    </Pressable>
                  </View>
                  {passwordMissing ? (
                    <Text
                      accessibilityLiveRegion="polite"
                      style={styles.fieldErrorText}
                    >
                      Enter your password.
                    </Text>
                  ) : null}
                </View>
              </View>

              {state.error ? (
                <View accessibilityLiveRegion="polite" style={styles.errorBox}>
                  <View style={styles.errorDot} />
                  <View style={styles.errorCopy}>
                    <Text style={styles.errorText}>{state.error}</Text>
                    {state.reviewOptionsForError ? (
                      <Pressable
                        accessibilityRole="button"
                        android_ripple={{ color: colorTokens.border.default }}
                        onPress={actions.openAdvanced}
                        style={styles.errorAction}
                      >
                        <Text style={styles.errorActionText}>
                          Review sign-in options
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              ) : null}

              <Pressable
                accessibilityRole="button"
                accessibilityState={{
                  busy: state.loading,
                  disabled: state.loading,
                }}
                android_ripple={{
                  color: rgbaToken(colorTokens.overlay.whiteRgb, 0.14),
                }}
                disabled={state.loading}
                onPress={handleSubmit}
                style={styles.submitButton}
                testID="login-submit-button"
              >
                {state.loading ? (
                  <>
                    <ActivityIndicator color={colorTokens.text.inverse} />
                    <Text style={styles.submitButtonText}>Signing in…</Text>
                  </>
                ) : (
                  <Text style={styles.submitButtonText}>Sign in</Text>
                )}
              </Pressable>
            </View>

            <View style={styles.secondaryActions}>
              <Pressable
                accessibilityRole="button"
                android_ripple={{ color: colorTokens.border.default }}
                onPress={actions.openRegistration}
                style={styles.registerLink}
              >
                <Text style={styles.registerText}>
                  {isAddAccountMode ? "Need a new account? " : "New here? "}
                  <Text style={styles.registerAction}>Create account</Text>
                </Text>
              </Pressable>

              <Pressable
                accessibilityHint="Review saved accounts and choose the server used for email sign-in."
                accessibilityLabel={
                  configuredServerHost
                    ? `Open sign-in options. Self-hosted server ${configuredServerHost}.`
                    : "Open sign-in options. LumoraLingo service."
                }
                accessibilityRole="button"
                android_ripple={{ color: colorTokens.border.default }}
                onPress={actions.openAdvanced}
                style={styles.advancedLink}
              >
                <Settings2 color={colorTokens.text.muted} size={16} />
                <Text style={styles.advancedLinkText}>Sign-in options</Text>
                {configuredServerHost ? (
                  <View style={styles.customServerStatus}>
                    <View style={styles.customServerDot} />
                    <Text style={styles.customServerStatusText}>
                      {configuredServerHost}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
      <AdvancedSignInModal actions={actions} state={state} />
    </View>
  );
}

const styles = StyleSheet.create({
  page: {
    overflow: "hidden",
  },
  keyboardAvoider: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    paddingBottom: 32,
    paddingHorizontal: 24,
  },
  scrollContentCentered: {
    justifyContent: "center",
    paddingTop: 32,
  },
  scrollContentTopAligned: {
    justifyContent: "flex-start",
    paddingTop: 64,
  },
  contentWrap: {
    alignSelf: "center",
    gap: 28,
    maxWidth: 400,
    width: "100%",
  },
  navigationRow: {
    alignItems: "flex-start",
    marginBottom: -8,
    minHeight: 48,
  },
  backButton: {
    alignItems: "center",
    borderCurve: "continuous",
    borderRadius: 24,
    height: 48,
    justifyContent: "center",
    marginLeft: -10,
    width: 48,
  },
  header: {
    alignItems: "center",
    gap: 7,
  },
  titleText: {
    color: colorTokens.text.primary,
    fontFamily: "Merriweather-Bold",
    fontSize: 28,
    letterSpacing: -0.5,
    lineHeight: 37,
    textAlign: "center",
  },
  subtitleText: {
    color: colorTokens.text.secondary,
    fontFamily: "Inter",
    fontSize: 13,
    lineHeight: 20,
    maxWidth: 320,
    textAlign: "center",
  },
  formStack: {
    gap: 20,
  },
  formFields: {
    gap: 16,
  },
  fieldGroup: {
    gap: 8,
  },
  fieldLabel: {
    color: colorTokens.text.primary,
    fontFamily: "Inter-Bold",
    fontSize: 13,
    lineHeight: 18,
  },
  inputShell: {
    alignItems: "center",
    backgroundColor: colorTokens.surface.raised,
    borderColor: colorTokens.border.default,
    borderCurve: "continuous",
    borderRadius: 13,
    borderWidth: 1,
    flexDirection: "row",
    minHeight: 52,
    paddingHorizontal: 15,
  },
  inputShellError: {
    borderColor: colorTokens.status.error,
  },
  inputShellFocused: {
    borderColor: colorTokens.focus.ring,
    borderWidth: 1.5,
  },
  textInput: {
    color: colorTokens.text.primary,
    flex: 1,
    fontFamily: "Inter",
    fontSize: 15,
    minHeight: 52,
    paddingVertical: 0,
  },
  passwordVisibilityButton: {
    alignItems: "center",
    borderCurve: "continuous",
    borderRadius: 24,
    height: 48,
    justifyContent: "center",
    marginRight: -10,
    width: 48,
  },
  fieldErrorText: {
    color: colorTokens.status.error,
    fontFamily: "Inter",
    fontSize: 12,
    lineHeight: 18,
    paddingHorizontal: 2,
  },
  errorBox: {
    alignItems: "flex-start",
    backgroundColor: colorTokens.status.errorContainer,
    borderColor: rgbaToken(colorTokens.status.errorRgb, 0.2),
    borderCurve: "continuous",
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  inlineError: {
    alignItems: "flex-start",
    backgroundColor: colorTokens.status.errorContainer,
    borderCurve: "continuous",
    borderRadius: 12,
    flexDirection: "row",
    gap: 10,
    marginTop: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  errorDot: {
    backgroundColor: colorTokens.status.error,
    borderCurve: "continuous",
    borderRadius: 999,
    height: 7,
    marginTop: 5,
    width: 7,
  },
  errorCopy: {
    flex: 1,
  },
  errorText: {
    color: colorTokens.status.error,
    fontFamily: "Inter-Bold",
    fontSize: 12,
    lineHeight: 18,
  },
  errorAction: {
    alignSelf: "flex-start",
    justifyContent: "center",
    marginBottom: -10,
    marginLeft: -8,
    marginTop: 2,
    minHeight: 48,
    paddingHorizontal: 8,
  },
  errorActionText: {
    color: colorTokens.text.primary,
    fontFamily: "Inter-Bold",
    fontSize: 12,
    textDecorationLine: "underline",
  },
  submitButton: {
    alignItems: "center",
    backgroundColor: colorTokens.action.primaryBg,
    borderCurve: "continuous",
    borderRadius: 15,
    flexDirection: "row",
    gap: 9,
    justifyContent: "center",
    minHeight: 52,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  submitButtonText: {
    color: colorTokens.text.inverse,
    fontFamily: "Inter-Bold",
    fontSize: 14,
  },
  submitButtonTextDisabled: {
    color: colorTokens.text.disabled,
  },
  disabled: {
    opacity: 0.56,
  },
  registerLink: {
    alignItems: "center",
    alignSelf: "center",
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 12,
  },
  registerText: {
    color: colorTokens.text.muted,
    fontFamily: "Inter",
    fontSize: 13,
    textAlign: "center",
  },
  registerAction: {
    color: colorTokens.text.primary,
    fontFamily: "Inter-Bold",
  },
  secondaryActions: {
    alignItems: "center",
    gap: 2,
  },
  advancedLink: {
    alignItems: "center",
    flexDirection: "row",
    gap: 7,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 10,
  },
  advancedLinkText: {
    color: colorTokens.text.muted,
    fontFamily: "Inter-Bold",
    fontSize: 12,
  },
  customServerStatus: {
    alignItems: "center",
    flexDirection: "row",
    gap: 5,
    marginLeft: 3,
  },
  customServerDot: {
    backgroundColor: colorTokens.status.info,
    borderCurve: "continuous",
    borderRadius: 999,
    height: 5,
    width: 5,
  },
  customServerStatusText: {
    color: colorTokens.text.muted,
    fontFamily: "Inter",
    fontSize: 12,
  },
  modalRoot: {
    flex: 1,
    justifyContent: "flex-end",
  },
  modalBackdrop: {
    backgroundColor: rgbaToken(colorTokens.overlay.scrimRgb, 0.62),
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  modalKeyboardAvoider: {
    alignItems: "center",
    flex: 1,
    justifyContent: "flex-end",
    paddingHorizontal: 12,
  },
  modalSheet: {
    backgroundColor: colorTokens.surface.raised,
    borderColor: colorTokens.border.subtle,
    borderCurve: "continuous",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderWidth: 1,
    maxHeight: "92%",
    maxWidth: 520,
    overflow: "hidden",
    width: "100%",
  },
  modalHeader: {
    alignItems: "center",
    borderBottomColor: colorTokens.border.subtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    paddingBottom: 16,
    paddingHorizontal: 20,
    paddingTop: 20,
  },
  modalTitle: {
    color: colorTokens.text.primary,
    flex: 1,
    fontFamily: "Merriweather-Bold",
    fontSize: 21,
    letterSpacing: -0.3,
    lineHeight: 29,
  },
  iconButton: {
    alignItems: "center",
    backgroundColor: colorTokens.surface.subtle,
    borderCurve: "continuous",
    borderRadius: 24,
    height: 48,
    justifyContent: "center",
    width: 48,
  },
  modalScroll: {
    flexShrink: 1,
  },
  modalContent: {
    gap: 24,
    paddingBottom: 28,
    paddingHorizontal: 20,
    paddingTop: 20,
  },
  modalSection: {
    gap: 13,
  },
  sectionHeader: {
    gap: 4,
    paddingHorizontal: 2,
  },
  sectionTitle: {
    color: colorTokens.text.primary,
    fontFamily: "Inter-Bold",
    fontSize: 15,
    lineHeight: 20,
  },
  sectionDescription: {
    color: colorTokens.text.secondary,
    fontFamily: "Inter",
    fontSize: 12,
    lineHeight: 18,
  },
  optionGroup: {
    backgroundColor: colorTokens.surface.card,
    borderColor: colorTokens.border.default,
    borderCurve: "continuous",
    borderRadius: 17,
    borderWidth: 1,
    overflow: "hidden",
  },
  optionRow: {
    alignItems: "center",
    borderBottomColor: colorTokens.border.subtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 14,
    minHeight: 66,
    paddingHorizontal: 15,
    paddingVertical: 11,
  },
  optionRowLast: {
    borderBottomWidth: 0,
  },
  optionCopy: {
    flex: 1,
    gap: 3,
  },
  optionTitle: {
    color: colorTokens.text.primary,
    fontFamily: "Inter-Bold",
    fontSize: 14,
    lineHeight: 19,
  },
  optionDescription: {
    color: colorTokens.text.muted,
    fontFamily: "Inter",
    fontSize: 12,
    lineHeight: 18,
  },
  radioIndicator: {
    alignItems: "center",
    borderColor: colorTokens.border.strong,
    borderCurve: "continuous",
    borderRadius: 11,
    borderWidth: 1.5,
    height: 22,
    justifyContent: "center",
    width: 22,
  },
  radioIndicatorSelected: {
    backgroundColor: colorTokens.action.primaryBg,
    borderColor: colorTokens.action.primaryBg,
  },
  savedAccountRow: {
    alignItems: "center",
    borderBottomColor: colorTokens.border.subtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 12,
    minHeight: 74,
    paddingHorizontal: 15,
    paddingVertical: 12,
  },
  savedAccountIdentity: {
    flex: 1,
    gap: 4,
    minWidth: 0,
  },
  savedAccountMetaRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 7,
  },
  savedAccountEmail: {
    color: colorTokens.text.primary,
    flexShrink: 1,
    fontFamily: "Inter-Bold",
    fontSize: 13,
    lineHeight: 18,
  },
  savedAccountBackend: {
    color: colorTokens.text.muted,
    flexShrink: 1,
    fontFamily: "Inter",
    fontSize: 12,
    lineHeight: 18,
  },
  currentAccountBadge: {
    backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.08),
    borderCurve: "continuous",
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  currentAccountBadgeText: {
    color: colorTokens.text.secondary,
    fontFamily: "Inter-Bold",
    fontSize: 12,
    lineHeight: 16,
  },
  savedAccountAction: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "flex-end",
    minWidth: 24,
  },
  backendInputBlock: {
    gap: 8,
    marginTop: 2,
  },
  helperText: {
    color: colorTokens.text.muted,
    fontFamily: "Inter",
    fontSize: 12,
    lineHeight: 18,
    paddingHorizontal: 2,
  },
  saveServerButton: {
    alignItems: "center",
    backgroundColor: colorTokens.action.primaryBg,
    borderCurve: "continuous",
    borderRadius: 13,
    justifyContent: "center",
    minHeight: 50,
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  saveServerButtonDisabled: {
    backgroundColor: colorTokens.surface.subtle,
    borderColor: colorTokens.border.default,
    borderWidth: 1,
  },
  saveServerButtonText: {
    color: colorTokens.text.inverse,
    fontFamily: "Inter-Bold",
    fontSize: 14,
  },
});
