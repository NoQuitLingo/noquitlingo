import { useEffect, useRef, useState, type ReactNode } from "react";
import { StatusBar } from "expo-status-bar";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  getServerHostLabel,
  validateBackendOriginInput,
} from "@lumoralingo/shared";
import {
  ActivityIndicator,
  AccessibilityInfo,
  Keyboard,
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
import { Check, Eye, EyeOff, Settings2, X } from "lucide-react-native";

import { rgbaToken } from "../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  BackChevronIcon,
  ForwardArrowIcon,
} from "../../components/ui/DirectionalIcons";

export type LoginSurfaceMode = "normal" | "add-account" | "reauthenticate";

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
  providerButtons?: ReactNode;
  providerOnly?: boolean;
  providerPending?: boolean;
  registrationClosed?: boolean;
  showCreateAccount?: boolean;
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

function ServerOption({
  description,
  isLast = false,
  label,
  onPress,
  selected,
}: ServerOptionProps) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      android_ripple={{ color: colors.surface.subtle }}
      onPress={onPress}
      style={[
        themedStyles.optionRow,
        isLast ? themedStyles.optionRowLast : null,
      ]}
    >
      <View style={themedStyles.optionCopy}>
        <Text style={themedStyles.optionTitle}>{label}</Text>
        <Text style={themedStyles.optionDescription}>{description}</Text>
      </View>
      <View
        style={[
          themedStyles.radioIndicator,
          selected ? themedStyles.radioIndicatorSelected : null,
        ]}
      >
        {selected ? <Check color={colors.text.inverse} size={14} /> : null}
      </View>
    </Pressable>
  );
}

function AdvancedSignInModal({ actions, state }: LoginSurfaceProps) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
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
      ? t(
          backendOriginResult.reason === "empty"
            ? "auth:login.errors.serverAddressMissing"
            : "auth:login.errors.serverAddressInvalid",
        )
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
      <View style={themedStyles.modalRoot}>
        <Pressable
          accessible={false}
          onPress={actions.closeAdvanced}
          style={themedStyles.modalBackdrop}
          testID="advanced-sign-in-backdrop"
        />
        <KeyboardAvoidingView
          behavior="padding"
          pointerEvents="box-none"
          style={themedStyles.modalKeyboardAvoider}
        >
          <SafeAreaView
            accessibilityViewIsModal
            edges={["bottom"]}
            style={themedStyles.modalSheet}
          >
            <View style={themedStyles.modalHeader}>
              <Text style={themedStyles.modalTitle}>
                {t("auth:login.options.title")}
              </Text>
              <Pressable
                accessibilityLabel={t("auth:login.options.close")}
                accessibilityRole="button"
                android_ripple={{ color: colors.border.default }}
                hitSlop={8}
                onPress={actions.closeAdvanced}
                style={themedStyles.iconButton}
              >
                <X color={colors.text.secondary} size={21} />
              </Pressable>
            </View>

            <ScrollView
              automaticallyAdjustKeyboardInsets
              contentContainerStyle={themedStyles.modalContent}
              keyboardDismissMode="on-drag"
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              style={themedStyles.modalScroll}
            >
              {state.savedAccounts.length > 0 || state.savedAccountError ? (
                <View style={themedStyles.modalSection}>
                  <View style={themedStyles.sectionHeader}>
                    <Text style={themedStyles.sectionTitle}>
                      {t("auth:login.options.accountsTitle")}
                    </Text>
                    <Text style={themedStyles.sectionDescription}>
                      {t("auth:login.options.accountsDescription")}
                    </Text>
                  </View>
                  {state.savedAccountError ? (
                    <View
                      accessibilityLiveRegion="polite"
                      style={themedStyles.errorBox}
                    >
                      <View style={themedStyles.errorDot} />
                      <View style={themedStyles.errorCopy}>
                        <Text style={themedStyles.errorText}>
                          {state.savedAccountError}
                        </Text>
                      </View>
                    </View>
                  ) : null}
                  {state.savedAccounts.length > 0 ? (
                    <View style={themedStyles.optionGroup}>
                      {state.savedAccounts.map((account, index) => {
                        const isActive =
                          account.id === state.activeSavedAccountId;
                        const isSwitching =
                          state.switchingAccountId === account.id;
                        const isLast = index === state.savedAccounts.length - 1;
                        const isDisabled =
                          Boolean(state.switchingAccountId) || state.loading;
                        const accountHost = getServerHostLabel(
                          account.backendBaseUrl,
                          t("auth:login.options.savedServer"),
                        );
                        const accountAction = isSwitching
                          ? t("auth:login.options.switchingTo")
                          : isActive
                            ? t("auth:login.options.continue")
                            : t("auth:login.options.use");
                        const accountStatus = isSwitching
                          ? t("auth:login.options.switching")
                          : isActive
                            ? t("auth:login.options.currentAccount")
                            : t("auth:login.options.savedAccount");

                        return (
                          <Pressable
                            accessibilityLabel={t(
                              "auth:login.options.savedAccountAccessibility",
                              {
                                action: accountAction,
                                email: account.email,
                                server: accountHost,
                                status: accountStatus,
                              },
                            )}
                            accessibilityRole="button"
                            accessibilityState={{
                              busy: isSwitching,
                              disabled: isDisabled,
                            }}
                            android_ripple={{
                              color: colors.surface.subtle,
                            }}
                            disabled={isDisabled}
                            key={account.id}
                            onPress={() => actions.useSavedAccount(account.id)}
                            style={[
                              themedStyles.savedAccountRow,
                              isLast ? themedStyles.optionRowLast : null,
                              isDisabled ? themedStyles.disabled : null,
                            ]}
                            testID={`login-saved-account-row-${account.id}`}
                          >
                            <View
                              style={themedStyles.savedAccountIdentity}
                              testID={`login-saved-account-identity-${account.id}`}
                            >
                              <Text
                                numberOfLines={1}
                                style={themedStyles.savedAccountEmail}
                              >
                                {account.email}
                              </Text>
                              <View style={themedStyles.savedAccountMetaRow}>
                                <Text
                                  numberOfLines={1}
                                  style={themedStyles.savedAccountBackend}
                                >
                                  {accountHost}
                                </Text>
                                {isActive ? (
                                  <View
                                    style={themedStyles.currentAccountBadge}
                                  >
                                    <Text
                                      style={
                                        themedStyles.currentAccountBadgeText
                                      }
                                    >
                                      {t("auth:login.options.current")}
                                    </Text>
                                  </View>
                                ) : null}
                              </View>
                            </View>
                            <View
                              style={themedStyles.savedAccountAction}
                              testID={`login-saved-account-actions-${account.id}`}
                            >
                              {isSwitching ? (
                                <ActivityIndicator
                                  color={colors.text.secondary}
                                  size="small"
                                />
                              ) : (
                                <ForwardArrowIcon
                                  color={colors.text.muted}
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

              <View style={themedStyles.modalSection}>
                <View style={themedStyles.sectionHeader}>
                  <Text style={themedStyles.sectionTitle}>
                    {t("auth:login.options.serverTitle")}
                  </Text>
                </View>
                <View style={themedStyles.optionGroup}>
                  <ServerOption
                    description={t(
                      "auth:login.options.lumoraServiceDescription",
                    )}
                    label={t("auth:login.options.lumoraService")}
                    onPress={() => {
                      setDraftBackendOverrideEnabled(false);
                      setServerUrlTouched(false);
                    }}
                    selected={!draftBackendOverrideEnabled}
                  />
                  <ServerOption
                    description={t("auth:login.options.selfHostedDescription")}
                    isLast
                    label={t("auth:login.options.selfHosted")}
                    onPress={() => {
                      setDraftBackendOverrideEnabled(true);
                      setServerUrlTouched(false);
                    }}
                    selected={draftBackendOverrideEnabled}
                  />
                </View>

                {draftBackendOverrideEnabled ? (
                  <View style={themedStyles.backendInputBlock}>
                    <Text style={themedStyles.fieldLabel}>
                      {t("auth:login.options.serverAddress")}
                    </Text>
                    <View
                      style={[
                        themedStyles.inputShell,
                        serverUrlFocused
                          ? themedStyles.inputShellFocused
                          : null,
                        draftError ? themedStyles.inputShellError : null,
                      ]}
                    >
                      <TextInput
                        accessibilityLabel={t(
                          "auth:login.options.serverAddress",
                        )}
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
                        placeholder={t("auth:login.options.serverPlaceholder")}
                        placeholderTextColor={colors.text.disabled}
                        returnKeyType="done"
                        style={themedStyles.textInput}
                        value={draftBackendBaseUrl}
                      />
                    </View>
                    <Text style={themedStyles.helperText}>
                      {t("auth:login.options.serverHelp")}
                    </Text>
                  </View>
                ) : null}

                {visibleConnectionError ? (
                  <View
                    accessibilityLiveRegion="polite"
                    style={themedStyles.inlineError}
                  >
                    <View style={themedStyles.errorDot} />
                    <View style={themedStyles.errorCopy}>
                      <Text style={themedStyles.errorText}>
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
                    color: rgbaToken(colors.overlay.whiteRgb, 0.14),
                  }}
                  disabled={!canSaveServer}
                  onPress={handleSaveServer}
                  style={[
                    themedStyles.saveServerButton,
                    !canSaveServer
                      ? themedStyles.saveServerButtonDisabled
                      : null,
                  ]}
                >
                  <Text
                    style={[
                      themedStyles.saveServerButtonText,
                      !canSaveServer
                        ? themedStyles.submitButtonTextDisabled
                        : null,
                    ]}
                  >
                    {t("auth:login.options.saveServer")}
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

export function LoginSurface({
  actions,
  state,
  providerButtons,
  providerOnly,
  providerPending,
  registrationClosed,
  showCreateAccount = true,
}: LoginSurfaceProps) {
  const { t } = useI18n();
  const { surfaces, colors, colorScheme } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const safeAreaInsets = useSafeAreaInsets();
  const emailInputRef = useRef<TextInput>(null);
  const passwordInputRef = useRef<TextInput>(null);
  const [emailFocused, setEmailFocused] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  const [validationAttempted, setValidationAttempted] = useState(false);
  const isAddAccountMode = state.mode === "add-account";
  const isReauthenticationMode = state.mode === "reauthenticate";
  const hasBackNavigation = isAddAccountMode || isReauthenticationMode;
  const emailMissing = validationAttempted && !state.email.trim();
  const passwordMissing = validationAttempted && !state.password;
  const validationAnnouncement = [
    emailMissing ? t("auth:login.email.required") : null,
    passwordMissing ? t("auth:login.password.required") : null,
  ]
    .filter(Boolean)
    .join(" ");

  usePoliteAnnouncement(validationAnnouncement || state.error);

  const safeAreaContentStyle = hasBackNavigation
    ? {
        // Balance the 64-point navigation row when centering the form.
        paddingBottom: safeAreaInsets.bottom + 80,
        paddingLeft: safeAreaInsets.left + 24,
        paddingRight: safeAreaInsets.right + 24,
        paddingTop: 16,
      }
    : Platform.OS === "android"
      ? {
          paddingBottom: Math.max(32, safeAreaInsets.bottom + 16),
          paddingLeft: Math.max(24, safeAreaInsets.left + 24),
          paddingRight: Math.max(24, safeAreaInsets.right + 24),
          paddingTop: Math.max(32, safeAreaInsets.top + 16),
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

    Keyboard.dismiss();
    actions.submit();
  };

  let configuredServerHost: string | null = null;
  if (state.backendOverrideEnabled && state.backendBaseUrl.trim()) {
    configuredServerHost = getServerHostLabel(
      state.backendBaseUrl,
      t("auth:login.options.customServer"),
    );
  }

  return (
    <View style={[surfaces.page, themedStyles.page]}>
      <StatusBar
        style={state.advancedOpen || colorScheme === "dark" ? "light" : "dark"}
      />
      {hasBackNavigation ? (
        <View
          pointerEvents="box-none"
          style={[
            themedStyles.navigationRow,
            {
              paddingLeft: safeAreaInsets.left + 24,
              paddingRight: safeAreaInsets.right + 24,
              paddingTop: safeAreaInsets.top + 8,
            },
          ]}
        >
          <Pressable
            accessibilityLabel={t(
              isReauthenticationMode
                ? "common:actions.back"
                : "auth:login.actions.backToAccounts",
            )}
            accessibilityRole="button"
            android_ripple={{ color: colors.border.default }}
            onPress={actions.openAccountManager}
            style={themedStyles.backButton}
            testID="login-back-button"
          >
            <BackChevronIcon color={colors.text.secondary} size={23} />
          </Pressable>
        </View>
      ) : null}
      <KeyboardAvoidingView
        behavior="padding"
        style={themedStyles.keyboardAvoider}
      >
        <ScrollView
          contentContainerStyle={[
            themedStyles.scrollContent,
            safeAreaContentStyle,
          ]}
          contentInset={
            Platform.OS === "ios" && !hasBackNavigation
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
            Platform.OS === "ios" && !hasBackNavigation
              ? {
                  bottom: safeAreaInsets.bottom,
                  left: safeAreaInsets.left,
                  right: safeAreaInsets.right,
                  top: safeAreaInsets.top,
                }
              : undefined
          }
          style={themedStyles.scrollView}
        >
          <View style={themedStyles.contentWrap}>
            <View style={themedStyles.header}>
              <Text
                accessibilityRole="header"
                style={themedStyles.titleText}
                testID={`login-${state.mode}-heading`}
              >
                {t(
                  isReauthenticationMode
                    ? "auth:session.signInAgain"
                    : isAddAccountMode
                      ? "auth:login.title.addAccount"
                      : "auth:login.title.signIn",
                )}
              </Text>
              {hasBackNavigation ? (
                <Text style={themedStyles.subtitleText}>
                  {t(
                    isReauthenticationMode
                      ? "auth:session.localAccessKept"
                      : "auth:login.subtitle.addAccount",
                  )}
                </Text>
              ) : null}
            </View>

            {registrationClosed ? (
              <View style={themedStyles.existingAccountProviders}>
                <Text
                  style={[
                    themedStyles.subtitleText,
                    themedStyles.existingAccountsNote,
                  ]}
                >
                  {t("auth:social.existingAccountsOnly")}
                </Text>
                {providerButtons}
              </View>
            ) : (
              providerButtons
            )}
            {!providerOnly && (
              <View style={themedStyles.formStack}>
                <View style={themedStyles.formFields}>
                  <View style={themedStyles.fieldGroup}>
                    <Text style={themedStyles.fieldLabel}>
                      {t("auth:login.email.label")}
                    </Text>
                    <View
                      style={[
                        themedStyles.inputShell,
                        emailFocused ? themedStyles.inputShellFocused : null,
                        emailMissing ? themedStyles.inputShellError : null,
                      ]}
                    >
                      <TextInput
                        accessibilityLabel={t(
                          "auth:login.email.accessibilityLabel",
                        )}
                        autoCapitalize="none"
                        autoComplete="email"
                        autoCorrect={false}
                        keyboardType="email-address"
                        editable={!isReauthenticationMode}
                        onBlur={() => setEmailFocused(false)}
                        onChangeText={actions.changeEmail}
                        onFocus={() => setEmailFocused(true)}
                        onSubmitEditing={() =>
                          passwordInputRef.current?.focus()
                        }
                        placeholder={t("auth:login.email.placeholder")}
                        placeholderTextColor={colors.text.disabled}
                        ref={emailInputRef}
                        returnKeyType="next"
                        style={themedStyles.textInput}
                        testID="login-email-input"
                        value={state.email}
                      />
                    </View>
                    {emailMissing ? (
                      <Text
                        accessibilityLiveRegion="polite"
                        style={themedStyles.fieldErrorText}
                      >
                        {t("auth:login.email.required")}
                      </Text>
                    ) : null}
                  </View>

                  <View style={themedStyles.fieldGroup}>
                    <Text style={themedStyles.fieldLabel}>
                      {t("auth:login.password.label")}
                    </Text>
                    <View
                      style={[
                        themedStyles.inputShell,
                        passwordFocused ? themedStyles.inputShellFocused : null,
                        passwordMissing ? themedStyles.inputShellError : null,
                      ]}
                    >
                      <TextInput
                        accessibilityLabel={t("auth:login.password.label")}
                        autoComplete="current-password"
                        onBlur={() => setPasswordFocused(false)}
                        onChangeText={actions.changePassword}
                        onFocus={() => setPasswordFocused(true)}
                        onSubmitEditing={handleSubmit}
                        placeholder={t("auth:login.password.placeholder")}
                        placeholderTextColor={colors.text.disabled}
                        ref={passwordInputRef}
                        returnKeyType="go"
                        secureTextEntry={!passwordVisible}
                        style={themedStyles.textInput}
                        testID="login-password-input"
                        value={state.password}
                      />
                      <Pressable
                        accessibilityLabel={t(
                          passwordVisible
                            ? "auth:login.password.hide"
                            : "auth:login.password.show",
                        )}
                        accessibilityRole="button"
                        android_ripple={{ color: colors.border.default }}
                        hitSlop={6}
                        onPress={() =>
                          setPasswordVisible((visible) => !visible)
                        }
                        style={themedStyles.passwordVisibilityButton}
                      >
                        {passwordVisible ? (
                          <EyeOff color={colors.text.muted} size={19} />
                        ) : (
                          <Eye color={colors.text.muted} size={19} />
                        )}
                      </Pressable>
                    </View>
                    {passwordMissing ? (
                      <Text
                        accessibilityLiveRegion="polite"
                        style={themedStyles.fieldErrorText}
                      >
                        {t("auth:login.password.required")}
                      </Text>
                    ) : null}
                  </View>
                </View>

                {state.error ? (
                  <Text
                    accessibilityLiveRegion="polite"
                    accessibilityRole="alert"
                    style={themedStyles.fieldErrorText}
                  >
                    {state.error}
                  </Text>
                ) : null}

                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{
                    busy: state.loading,
                    disabled: state.loading,
                  }}
                  android_ripple={{
                    color: rgbaToken(colors.overlay.whiteRgb, 0.14),
                  }}
                  disabled={state.loading}
                  onPress={handleSubmit}
                  style={themedStyles.submitButton}
                  testID="login-submit-button"
                >
                  {state.loading && !providerPending ? (
                    <>
                      <ActivityIndicator color={colors.text.inverse} />
                      <Text style={themedStyles.submitButtonText}>
                        {t("auth:login.actions.signingIn")}
                      </Text>
                    </>
                  ) : (
                    <Text style={themedStyles.submitButtonText}>
                      {t("auth:login.actions.signIn")}
                    </Text>
                  )}
                </Pressable>
              </View>
            )}

            {!isReauthenticationMode ? (
              <View style={themedStyles.secondaryActions}>
                {showCreateAccount ? (
                  <Pressable
                    accessibilityRole="button"
                    android_ripple={{ color: colors.border.default }}
                    onPress={actions.openRegistration}
                    style={themedStyles.registerLink}
                  >
                    <Text style={themedStyles.registerText}>
                      {isAddAccountMode ? (
                        <>{t("auth:login.newAccount.addAccount")} </>
                      ) : null}
                      <Text style={themedStyles.registerAction}>
                        {t("auth:login.actions.createAccount")}
                      </Text>
                    </Text>
                  </Pressable>
                ) : null}

                <Pressable
                  accessibilityHint={t("auth:login.options.description")}
                  accessibilityLabel={
                    configuredServerHost
                      ? t("auth:login.options.openSelfHostedAccessibility", {
                          server: configuredServerHost,
                        })
                      : t("auth:login.options.openDefaultAccessibility")
                  }
                  accessibilityRole="button"
                  android_ripple={{ color: colors.border.default }}
                  onPress={actions.openAdvanced}
                  style={themedStyles.advancedLink}
                >
                  <Settings2 color={colors.text.muted} size={16} />
                  <Text style={themedStyles.advancedLinkText}>
                    {t("auth:login.actions.openOptions")}
                  </Text>
                  {configuredServerHost ? (
                    <View style={themedStyles.customServerStatus}>
                      <View style={themedStyles.customServerDot} />
                      <Text style={themedStyles.customServerStatusText}>
                        {configuredServerHost}
                      </Text>
                    </View>
                  ) : null}
                </Pressable>
              </View>
            ) : null}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
      {!isReauthenticationMode ? (
        <AdvancedSignInModal actions={actions} state={state} />
      ) : null}
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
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
    justifyContent: "center",
    paddingBottom: 32,
    paddingHorizontal: 24,
    paddingTop: 32,
  },
  contentWrap: {
    alignSelf: "center",
    gap: 28,
    maxWidth: 400,
    width: "100%",
  },
  navigationRow: {
    alignItems: "flex-start",
    paddingBottom: 8,
  },
  backButton: {
    alignItems: "center",
    borderCurve: "continuous",
    borderRadius: 24,
    height: 48,
    justifyContent: "center",
    marginStart: -10,
    width: 48,
  },
  header: {
    alignItems: "center",
    gap: 7,
  },
  titleText: {
    color: colors.text.primary,
    fontFamily: "Merriweather-Bold",
    fontSize: 28,
    letterSpacing: -0.5,
    lineHeight: 37,
    textAlign: "center",
  },
  subtitleText: {
    color: colors.text.secondary,
    fontFamily: "Inter",
    fontSize: 13,
    lineHeight: 20,
    maxWidth: 320,
    textAlign: "center",
  },
  existingAccountProviders: {
    gap: 10,
  },
  existingAccountsNote: {
    alignSelf: "center",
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
    color: colors.text.primary,
    fontFamily: "Inter-Bold",
    fontSize: 13,
    lineHeight: 18,
  },
  inputShell: {
    alignItems: "center",
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.default,
    borderCurve: "continuous",
    borderRadius: 13,
    borderWidth: 1,
    flexDirection: "row",
    minHeight: 52,
    paddingHorizontal: 15,
  },
  inputShellError: {
    borderColor: colors.status.error,
  },
  inputShellFocused: {
    borderColor: colors.focus.ring,
    borderWidth: 1.5,
  },
  textInput: {
    color: colors.text.primary,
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
    color: colors.status.error,
    fontFamily: "Inter",
    fontSize: 12,
    lineHeight: 18,
    paddingHorizontal: 2,
  },
  errorBox: {
    alignItems: "flex-start",
    backgroundColor: colors.status.errorContainer,
    borderColor: rgbaToken(colors.status.errorRgb, 0.2),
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
    backgroundColor: colors.status.errorContainer,
    borderCurve: "continuous",
    borderRadius: 12,
    flexDirection: "row",
    gap: 10,
    marginTop: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  errorDot: {
    backgroundColor: colors.status.error,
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
    color: colors.status.error,
    fontFamily: "Inter-Bold",
    fontSize: 12,
    lineHeight: 18,
  },
  submitButton: {
    alignItems: "center",
    backgroundColor: colors.action.primaryBg,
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
    color: colors.text.inverse,
    fontFamily: "Inter-Bold",
    fontSize: 14,
  },
  submitButtonTextDisabled: {
    color: colors.text.disabled,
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
    color: colors.text.muted,
    fontFamily: "Inter",
    fontSize: 13,
    textAlign: "center",
  },
  registerAction: {
    color: colors.text.primary,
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
    color: colors.text.muted,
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
    backgroundColor: colors.status.info,
    borderCurve: "continuous",
    borderRadius: 999,
    height: 5,
    width: 5,
  },
  customServerStatusText: {
    color: colors.text.muted,
    fontFamily: "Inter",
    fontSize: 12,
  },
  modalRoot: {
    flex: 1,
    justifyContent: "flex-end",
  },
  modalBackdrop: {
    backgroundColor: rgbaToken(colors.overlay.scrimRgb, 0.62),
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
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.subtle,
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
    borderBottomColor: colors.border.subtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    paddingBottom: 16,
    paddingHorizontal: 20,
    paddingTop: 20,
  },
  modalTitle: {
    color: colors.text.primary,
    flex: 1,
    fontFamily: "Merriweather-Bold",
    fontSize: 21,
    letterSpacing: -0.3,
    lineHeight: 29,
  },
  iconButton: {
    alignItems: "center",
    backgroundColor: colors.surface.subtle,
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
    color: colors.text.primary,
    fontFamily: "Inter-Bold",
    fontSize: 15,
    lineHeight: 20,
  },
  sectionDescription: {
    color: colors.text.secondary,
    fontFamily: "Inter",
    fontSize: 12,
    lineHeight: 18,
  },
  optionGroup: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderCurve: "continuous",
    borderRadius: 17,
    borderWidth: 1,
    overflow: "hidden",
  },
  optionRow: {
    alignItems: "center",
    borderBottomColor: colors.border.subtle,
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
    color: colors.text.primary,
    fontFamily: "Inter-Bold",
    fontSize: 14,
    lineHeight: 19,
  },
  optionDescription: {
    color: colors.text.muted,
    fontFamily: "Inter",
    fontSize: 12,
    lineHeight: 18,
  },
  radioIndicator: {
    alignItems: "center",
    borderColor: colors.border.strong,
    borderCurve: "continuous",
    borderRadius: 11,
    borderWidth: 1.5,
    height: 22,
    justifyContent: "center",
    width: 22,
  },
  radioIndicatorSelected: {
    backgroundColor: colors.action.primaryBg,
    borderColor: colors.action.primaryBg,
  },
  savedAccountRow: {
    alignItems: "center",
    borderBottomColor: colors.border.subtle,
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
    color: colors.text.primary,
    flexShrink: 1,
    fontFamily: "Inter-Bold",
    fontSize: 13,
    lineHeight: 18,
  },
  savedAccountBackend: {
    color: colors.text.muted,
    flexShrink: 1,
    fontFamily: "Inter",
    fontSize: 12,
    lineHeight: 18,
  },
  currentAccountBadge: {
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.08),
    borderCurve: "continuous",
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  currentAccountBadgeText: {
    color: colors.text.secondary,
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
    color: colors.text.muted,
    fontFamily: "Inter",
    fontSize: 12,
    lineHeight: 18,
    paddingHorizontal: 2,
  },
  saveServerButton: {
    alignItems: "center",
    backgroundColor: colors.action.primaryBg,
    borderCurve: "continuous",
    borderRadius: 13,
    justifyContent: "center",
    minHeight: 50,
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  saveServerButtonDisabled: {
    backgroundColor: colors.surface.subtle,
    borderColor: colors.border.default,
    borderWidth: 1,
  },
  saveServerButtonText: {
    color: colors.text.inverse,
    fontFamily: "Inter-Bold",
    fontSize: 14,
  },
}));
