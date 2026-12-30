import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { SocialProvider } from "@noquitlingo/api";
import { Image } from "expo-image";
import { NavigationContext } from "expo-router/react-navigation";
import { StatusBar } from "expo-status-bar";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  getServerHostLabel,
  validateBackendOriginInput,
} from "@noquitlingo/shared";
import {
  ActivityIndicator,
  AccessibilityInfo,
  BackHandler,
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
import {
  Check,
  ChevronDown,
  Cloud,
  Eye,
  EyeOff,
  Server,
  X,
} from "lucide-react-native";

import brandMark from "../../../assets/splash-icon.png";
import {
  modalSupportedOrientations,
  useModalInsets,
} from "../../components/ui/modalLayout";
import { getSafeSidePadding } from "../../lib/mobileWindowInsets";
import { rgbaToken } from "../../styles/tokens";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";
import {
  BackChevronIcon,
  ForwardArrowIcon,
  ForwardChevronIcon,
} from "../../components/ui/DirectionalIcons";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { loginActionStyles } from "./loginActionStyles";
import { SignInMethodButton, SignInMethodGroup } from "./ProviderSignInButtons";

export type LoginSurfaceMode = "normal" | "add-account" | "reauthenticate";

export type LoginSurfaceAccount = {
  backendBaseUrl: string;
  email: string;
  id: string;
  signedOut?: boolean;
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
  useSavedAccount: (accountId: string) => void | Promise<"sign-in" | void>;
};

export type LoginSurfaceProps = {
  actions: LoginSurfaceActions;
  state: LoginSurfaceState;
  providerButtons?: ReactNode;
  providerOnly?: boolean;
  providerPending?: boolean;
  showCreateAccount?: boolean;
  choosingSignup?: boolean;
  requiresInvite?: boolean;
  allowEmailSignup?: boolean;
  onCancelSignup?: () => void;
  onBackToMethods?: () => void;
  signupNotice?: ReactNode;
  welcomeArtwork?: ReactNode;
};

type ServerOptionProps = {
  label: string;
  onPress: () => void;
  selected: boolean;
  selfHosted?: boolean;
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
  label,
  onPress,
  selected,
  selfHosted = false,
}: ServerOptionProps) {
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const Icon = selfHosted ? Server : Cloud;
  return (
    <StyledPressable
      accessibilityLabel={label}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={({ pressed }) => [
        themedStyles.optionRow,
        selfHosted && themedStyles.optionRowLast,
        pressed && themedStyles.disabled,
      ]}
    >
      <Icon color={colors.text.secondary} size={20} />
      <Text style={themedStyles.optionTitle}>{label}</Text>
      {selected ? (
        <Check color={colors.text.primary} size={20} />
      ) : selfHosted ? (
        <ForwardChevronIcon color={colors.text.secondary} size={18} />
      ) : null}
    </StyledPressable>
  );
}

function AdvancedSignInModal({
  actions,
  state,
  onSelectAccount,
}: LoginSurfaceProps & { onSelectAccount: (id: string) => void }) {
  const { t } = useI18n();
  const insets = useModalInsets(12);
  const { colors } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const [draftBackendBaseUrl, setDraftBackendBaseUrl] = useState(
    state.backendBaseUrl,
  );
  const [draftBackendOverrideEnabled, setDraftBackendOverrideEnabled] =
    useState(state.backendOverrideEnabled);
  const [serverUrlFocused, setServerUrlFocused] = useState(false);
  const [serverUrlTouched, setServerUrlTouched] = useState(false);
  const sheetScroll = useRef<ScrollView>(null);
  const serverOffsets = useRef({ section: 0, address: 0 });

  const revealServerForm = () => {
    if (!serverUrlFocused || !draftBackendOverrideEnabled) return;
    // Native focus reveals just the input. Scroll toward Save, but never
    // past the address on a short viewport. The scroll view clamps at its end.
    const { section, address } = serverOffsets.current;
    sheetScroll.current?.scrollTo({ y: section + address, animated: false });
  };

  useEffect(() => {
    if (!state.advancedOpen) return;
    setDraftBackendBaseUrl(state.backendBaseUrl);
    setDraftBackendOverrideEnabled(state.backendOverrideEnabled);
    setServerUrlFocused(false);
    setServerUrlTouched(false);
  }, [state.advancedOpen, state.backendBaseUrl, state.backendOverrideEnabled]);

  const hasSavedAccounts = state.savedAccounts.length > 0;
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
      supportedOrientations={modalSupportedOrientations}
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
          style={[themedStyles.modalKeyboardAvoider, insets.sidePadding]}
        >
          <SafeAreaView
            accessibilityViewIsModal
            edges={isAndroid ? ["left", "right", "bottom"] : ["bottom"]}
            style={themedStyles.modalSheet}
          >
            <View style={themedStyles.modalHeader}>
              <Text accessibilityRole="header" style={themedStyles.modalTitle}>
                {t("auth:login.options.accountsAndServers")}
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
              ref={sheetScroll}
              contentContainerStyle={themedStyles.modalContent}
              keyboardDismissMode="on-drag"
              keyboardShouldPersistTaps="handled"
              onContentSizeChange={revealServerForm}
              onLayout={revealServerForm}
              showsVerticalScrollIndicator={false}
              style={themedStyles.modalScroll}
            >
              {hasSavedAccounts || state.savedAccountError ? (
                <View style={themedStyles.modalSection}>
                  {hasSavedAccounts ? (
                    <Text style={themedStyles.sectionTitle}>
                      {t("auth:account.sections.savedAccounts")}
                    </Text>
                  ) : null}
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
                  {hasSavedAccounts ? (
                    <View style={themedStyles.optionGroup}>
                      {state.savedAccounts.map((account, index) => {
                        const isActive =
                          !account.signedOut &&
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
                          : account.signedOut
                            ? t("auth:login.options.signedOut")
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
                            onPress={() => onSelectAccount(account.id)}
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
                                {isActive || account.signedOut ? (
                                  <View
                                    style={themedStyles.currentAccountBadge}
                                  >
                                    <Text
                                      style={
                                        themedStyles.currentAccountBadgeText
                                      }
                                    >
                                      {account.signedOut
                                        ? t("auth:login.options.signedOut")
                                        : t("auth:login.options.current")}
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

              <View
                onLayout={({ nativeEvent }) => {
                  serverOffsets.current.section = nativeEvent.layout.y;
                }}
                style={themedStyles.modalSection}
              >
                {hasSavedAccounts ? (
                  <Text style={themedStyles.sectionTitle}>
                    {t("settings:server.sectionTitle")}
                  </Text>
                ) : null}
                <View style={themedStyles.optionGroup}>
                  <ServerOption
                    label={t("auth:login.actions.cloud")}
                    onPress={() => {
                      setDraftBackendOverrideEnabled(false);
                      setServerUrlTouched(false);
                    }}
                    selected={!draftBackendOverrideEnabled}
                  />
                  <ServerOption
                    selfHosted
                    label={t("auth:login.options.selfHosted")}
                    onPress={() => {
                      setDraftBackendOverrideEnabled(true);
                      setServerUrlTouched(false);
                    }}
                    selected={draftBackendOverrideEnabled}
                  />
                </View>

                {draftBackendOverrideEnabled ? (
                  <View
                    onLayout={({ nativeEvent }) => {
                      serverOffsets.current.address = nativeEvent.layout.y;
                    }}
                    style={themedStyles.backendInputBlock}
                  >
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

                {serverSettingsChanged ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ disabled: !canSaveServer }}
                    android_ripple={{
                      color: rgbaToken(colors.overlay.whiteRgb, 0.14),
                    }}
                    disabled={!canSaveServer}
                    onPress={handleSaveServer}
                    style={[
                      themedStyles.saveServerButton,
                      !canSaveServer && themedStyles.saveServerButtonDisabled,
                    ]}
                  >
                    <Text
                      style={[
                        themedStyles.saveServerButtonText,
                        !canSaveServer && themedStyles.submitButtonTextDisabled,
                      ]}
                    >
                      {t("auth:login.options.saveServer")}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </ScrollView>
          </SafeAreaView>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

function AuthBrand({ stacked = false }: { stacked?: boolean }) {
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={stacked ? themedStyles.welcomeBrand : themedStyles.brand}>
      <Image
        accessible={false}
        source={brandMark}
        contentFit="contain"
        style={stacked ? themedStyles.welcomeMark : themedStyles.brandMark}
      />
      <Text style={themedStyles.wordmark}>{t("common:appName")}</Text>
    </View>
  );
}

export function ProviderSignupChoice({
  provider,
  onCreate,
  onCancel,
}: {
  provider: SocialProvider;
  onCreate: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const { surfaces } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const insets = useSafeAreaInsets();

  return (
    <SafeAreaView style={[surfaces.page, themedStyles.keyboardAvoider]}>
      <ScrollView
        contentContainerStyle={[
          themedStyles.scrollContent,
          getSafeSidePadding(insets, 24),
          { paddingVertical: 32 },
        ]}
      >
        <View style={themedStyles.contentWrap}>
          <View style={themedStyles.header}>
            <AuthBrand />
            <Text accessibilityRole="header" style={themedStyles.titleText}>
              {t("auth:social.noAccountTitle")}
            </Text>
            <Text style={themedStyles.choiceDescription}>
              {t("auth:social.noAccountDetail", {
                provider: provider === "apple" ? "Apple" : "Google",
              })}
            </Text>
          </View>
          <View style={themedStyles.choiceActions}>
            <StyledPressable
              accessibilityRole="button"
              onPress={onCreate}
              style={({ pressed }) => [
                themedStyles.submitButton,
                pressed && themedStyles.disabled,
              ]}
            >
              <Text style={themedStyles.choicePrimary}>
                {t("auth:login.actions.createAccount")}
              </Text>
            </StyledPressable>
            <StyledPressable
              accessibilityRole="button"
              onPress={onCancel}
              style={({ pressed }) => [
                themedStyles.registerLink,
                pressed && themedStyles.disabled,
              ]}
            >
              <Text style={themedStyles.choiceSecondary}>
                {t("auth:social.tryAnotherMethod")}
              </Text>
            </StyledPressable>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

export function LoginSurface({
  actions,
  state,
  providerButtons,
  providerOnly,
  providerPending,
  showCreateAccount = false,
  choosingSignup = false,
  requiresInvite = false,
  allowEmailSignup = false,
  onCancelSignup,
  onBackToMethods,
  signupNotice,
  welcomeArtwork,
}: LoginSurfaceProps) {
  const { t } = useI18n();
  const { surfaces, colors, colorScheme } = useMobileTheme();
  const themedStyles = useThemedStyles(styles);
  const actionStyles = useThemedStyles(loginActionStyles);
  const safeAreaInsets = useSafeAreaInsets();
  const navigation = useContext(NavigationContext);
  const [emailSelected, setEmailSelected] = useState(Boolean(state.error));
  const emailInputRef = useRef<TextInput>(null);
  const passwordInputRef = useRef<TextInput>(null);
  const [emailFocused, setEmailFocused] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  const [validationAttempted, setValidationAttempted] = useState(false);
  const isAddAccountMode = state.mode === "add-account";
  const isReauthenticationMode = state.mode === "reauthenticate";
  const isSignup = choosingSignup && !isReauthenticationMode;
  const isEmailLogin = !isReauthenticationMode && !isSignup && emailSelected;
  const androidWelcome =
    Platform.OS === "android" &&
    state.mode === "normal" &&
    !isSignup &&
    !isEmailLogin;
  const showForm = !providerOnly && (isReauthenticationMode || isEmailLogin);
  const hasBackNavigation =
    isReauthenticationMode || isEmailLogin || (isAddAccountMode && !isSignup);
  const busy = state.loading || Boolean(state.switchingAccountId);
  const newAccountPrompt = requiresInvite
    ? "auth:login.actions.haveInvite"
    : isAddAccountMode
      ? "auth:login.newAccount.addAccount"
      : "auth:login.actions.newHere";
  const heading = isReauthenticationMode
    ? "auth:session.signInAgain"
    : isSignup
      ? "auth:login.actions.createAccount"
      : isEmailLogin
        ? "auth:login.actions.signInEmail"
        : isAddAccountMode
          ? "auth:login.title.addAccount"
          : "auth:login.actions.welcome";
  const emailMissing = validationAttempted && !state.email.trim();
  const passwordMissing = validationAttempted && !state.password;
  const validationAnnouncement = [
    emailMissing ? t("auth:login.email.required") : null,
    passwordMissing ? t("auth:login.password.required") : null,
  ]
    .filter(Boolean)
    .join(" ");

  usePoliteAnnouncement(
    showForm ? validationAnnouncement || state.error : null,
  );

  const backToMethods = useCallback(() => {
    Keyboard.dismiss();
    actions.changePassword("");
    onBackToMethods?.();
    setEmailSelected(false);
    setEmailFocused(false);
    setPasswordFocused(false);
    setPasswordVisible(false);
    setValidationAttempted(false);
  }, [actions, onBackToMethods]);
  const stepBack = isEmailLogin
    ? backToMethods
    : isSignup
      ? onCancelSignup
      : undefined;
  useEffect(() => {
    if (Platform.OS !== "android" || !stepBack || state.advancedOpen) return;
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        // Registration can be pushed over the still-mounted method picker.
        if (navigation && !navigation.isFocused()) return false;
        if (!busy) stepBack();
        return true;
      },
    );
    return () => subscription.remove();
  }, [busy, navigation, state.advancedOpen, stepBack]);

  const safeAreaContentStyle = hasBackNavigation
    ? {
        // Balance the 64-point navigation row when centering the form.
        paddingBottom: safeAreaInsets.bottom + 80,
        ...getSafeSidePadding(safeAreaInsets, 24),
        paddingTop: 16,
      }
    : {
        // Keep the safe areas inside the flex layout. On iOS, a top scroll
        // inset offsets the content after centering and pushes the form down.
        paddingBottom: Math.max(32, safeAreaInsets.bottom + 16),
        ...getSafeSidePadding(safeAreaInsets, 24),
        paddingTop: Math.max(32, safeAreaInsets.top + 16),
      };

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

  const configuredServerHost = state.backendOverrideEnabled
    ? getServerHostLabel(
        state.backendBaseUrl,
        t("auth:login.options.customServer"),
      )
    : null;
  const ServerIcon = configuredServerHost ? Server : Cloud;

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
              ...getSafeSidePadding(safeAreaInsets, 24),
              paddingTop: safeAreaInsets.top + 8,
            },
          ]}
        >
          <StyledPressable
            accessibilityLabel={t(
              isEmailLogin
                ? "auth:login.actions.allMethods"
                : isReauthenticationMode
                  ? "common:actions.back"
                  : "auth:login.actions.backToAccounts",
            )}
            accessibilityRole="button"
            disabled={isEmailLogin && busy}
            onPress={isEmailLogin ? backToMethods : actions.openAccountManager}
            style={({ pressed }) => [
              themedStyles.backButton,
              pressed && themedStyles.disabled,
            ]}
            testID="login-back-button"
          >
            <BackChevronIcon color={colors.text.secondary} size={23} />
            {isEmailLogin ? (
              <Text style={themedStyles.backButtonText}>
                {t("auth:login.actions.allMethods")}
              </Text>
            ) : null}
          </StyledPressable>
        </View>
      ) : null}
      <KeyboardAvoidingView
        behavior="padding"
        enabled={!state.advancedOpen}
        style={themedStyles.keyboardAvoider}
      >
        <ScrollView
          contentContainerStyle={[
            themedStyles.scrollContent,
            safeAreaContentStyle,
          ]}
          contentInsetAdjustmentBehavior="never"
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          style={themedStyles.scrollView}
        >
          {androidWelcome ? welcomeArtwork : null}
          <View
            style={[
              themedStyles.contentWrap,
              androidWelcome && themedStyles.welcome,
            ]}
          >
            <View
              style={[
                themedStyles.header,
                androidWelcome && themedStyles.welcomeHeader,
              ]}
            >
              {!isReauthenticationMode ? (
                <AuthBrand stacked={androidWelcome} />
              ) : null}
              <Text
                accessibilityRole="header"
                style={themedStyles.titleText}
                testID={`login-${state.mode}-heading`}
              >
                {t(heading)}
              </Text>
              {isReauthenticationMode ? (
                <Text style={themedStyles.subtitleText}>
                  {t("auth:session.localAccessKept")}
                </Text>
              ) : null}
            </View>

            {showForm ? (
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
            ) : (
              <View style={themedStyles.methodStack}>
                <SignInMethodGroup leadingIcons={androidWelcome}>
                  {providerButtons}
                  {!providerOnly && (!isSignup || allowEmailSignup) ? (
                    <SignInMethodButton
                      method="email"
                      label={t(
                        isSignup
                          ? "auth:login.actions.continueEmail"
                          : "auth:login.actions.signInEmail",
                      )}
                      disabled={busy}
                      onPress={
                        isSignup
                          ? actions.openRegistration
                          : () => setEmailSelected(true)
                      }
                    />
                  ) : null}
                </SignInMethodGroup>
                {signupNotice}
              </View>
            )}

            {!isReauthenticationMode ? (
              <View
                style={[
                  themedStyles.secondaryActions,
                  androidWelcome && themedStyles.welcomeFooter,
                ]}
              >
                {isSignup ? (
                  <StyledPressable
                    accessibilityRole="link"
                    disabled={busy}
                    onPress={onCancelSignup}
                    style={({ pressed }) => [
                      themedStyles.registerLink,
                      (pressed || busy) && themedStyles.disabled,
                    ]}
                  >
                    <Text style={themedStyles.registerText}>
                      {t("auth:login.actions.alreadyMember")}{" "}
                      <Text style={themedStyles.registerAction}>
                        {t("auth:login.actions.signIn")}
                      </Text>
                    </Text>
                  </StyledPressable>
                ) : showCreateAccount && !isEmailLogin && !androidWelcome ? (
                  <View style={themedStyles.newAccount}>
                    <View style={themedStyles.divider}>
                      <View style={themedStyles.rule} />
                      <Text style={themedStyles.dividerText}>
                        {t(newAccountPrompt)}
                      </Text>
                      <View style={themedStyles.rule} />
                    </View>
                    <StyledPressable
                      accessibilityRole="button"
                      disabled={busy}
                      onPress={actions.openRegistration}
                      style={({ pressed }) => [
                        actionStyles.button,
                        themedStyles.createAccountButton,
                        (pressed || busy) && actionStyles.dimmed,
                      ]}
                    >
                      <Text
                        style={[
                          actionStyles.label,
                          themedStyles.createAccountText,
                        ]}
                      >
                        {t("auth:login.actions.createAccount")}
                      </Text>
                      <ForwardArrowIcon color={colors.text.primary} size={18} />
                    </StyledPressable>
                  </View>
                ) : null}

                {!isSignup ? (
                  <StyledPressable
                    accessibilityHint={t("auth:login.options.description")}
                    accessibilityLabel={
                      configuredServerHost
                        ? t("auth:login.options.openSelfHostedAccessibility", {
                            server: configuredServerHost,
                          })
                        : t("auth:login.options.openDefaultAccessibility")
                    }
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={actions.openAdvanced}
                    style={({ pressed }) => [
                      themedStyles.advancedLink,
                      (pressed || busy) && themedStyles.disabled,
                    ]}
                  >
                    <ServerIcon color={colors.text.secondary} size={17} />
                    <Text
                      numberOfLines={1}
                      style={themedStyles.advancedLinkText}
                    >
                      {configuredServerHost ?? t("auth:login.actions.cloud")}
                    </Text>
                    <ChevronDown color={colors.text.secondary} size={15} />
                  </StyledPressable>
                ) : null}

                {androidWelcome && showCreateAccount ? (
                  <StyledPressable
                    accessibilityRole="link"
                    disabled={busy}
                    onPress={actions.openRegistration}
                    style={({ pressed }) => [
                      themedStyles.registerLink,
                      (pressed || busy) && themedStyles.disabled,
                    ]}
                  >
                    <Text style={themedStyles.welcomePrompt}>
                      {t(newAccountPrompt)}{" "}
                      <Text style={themedStyles.welcomeLink}>
                        {t("auth:login.actions.createAccount")}
                      </Text>
                    </Text>
                  </StyledPressable>
                ) : null}
              </View>
            ) : null}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
      {!isReauthenticationMode ? (
        <AdvancedSignInModal
          actions={actions}
          state={state}
          onSelectAccount={async (id) => {
            if ((await actions.useSavedAccount(id)) !== "sign-in") return;
            setPasswordVisible(false);
            setValidationAttempted(false);
            setEmailSelected(true);
          }}
        />
      ) : null}
    </View>
  );
}

const isAndroid = Platform.OS === "android";
const sheetPadding = isAndroid ? 16 : 20;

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
  },
  contentWrap: {
    alignSelf: "center",
    gap: 24,
    maxWidth: 400,
    width: "100%",
  },
  welcome: {
    flexGrow: 1,
    gap: 12,
  },
  welcomeHeader: {
    flexGrow: 4,
    justifyContent: "center",
    paddingTop: 32,
    paddingBottom: 20,
  },
  welcomeBrand: {
    alignItems: "center",
    gap: 12,
  },
  welcomeMark: {
    width: 64,
    height: 64,
    borderRadius: 15,
  },
  welcomeFooter: {
    flexGrow: 1,
    gap: 16,
    justifyContent: "space-between",
  },
  welcomePrompt: {
    color: colors.text.secondary,
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
  },
  welcomeLink: {
    color: colors.text.link,
    fontWeight: "500",
  },
  navigationRow: {
    alignItems: "flex-start",
    paddingBottom: 8,
  },
  backButton: {
    alignItems: "center",
    borderCurve: "continuous",
    borderRadius: 24,
    flexDirection: "row",
    gap: 4,
    justifyContent: "center",
    marginStart: -10,
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: 8,
  },
  backButtonText: {
    color: colors.text.secondary,
    flexShrink: 1,
    fontFamily: "Inter",
    fontSize: 14,
  },
  header: {
    alignItems: "center",
    gap: 7,
  },
  brand: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    marginBottom: 12,
  },
  brandMark: {
    height: 36,
    width: 36,
    borderRadius: 8,
    borderCurve: "continuous",
  },
  wordmark: {
    color: colors.text.primary,
    flexShrink: 1,
    fontFamily: "Inter-Bold",
    fontSize: 18,
    letterSpacing: -0.6,
  },
  titleText: {
    color: colors.text.primary,
    fontFamily: "Merriweather-Bold",
    fontSize: 31,
    letterSpacing: -0.8,
    lineHeight: 42,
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
  choiceDescription: {
    color: colors.text.secondary,
    fontFamily: "Inter",
    fontSize: 15,
    lineHeight: 23,
    marginTop: 5,
    maxWidth: 316,
    textAlign: "center",
  },
  choiceActions: {
    gap: 8,
    marginTop: 4,
  },
  choicePrimary: {
    color: colors.action.primaryFg,
    fontFamily: "Inter-Bold",
    fontSize: 16,
    lineHeight: 22,
    textAlign: "center",
  },
  choiceSecondary: {
    color: colors.text.secondary,
    fontFamily: "Inter",
    fontSize: 15,
    lineHeight: 22,
    textAlign: "center",
  },
  methodStack: {
    gap: 16,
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
  newAccount: {
    alignSelf: "stretch",
    gap: 16,
    marginBottom: 12,
  },
  divider: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  rule: {
    backgroundColor: colors.border.default,
    height: StyleSheet.hairlineWidth,
    flex: 1,
  },
  dividerText: {
    color: colors.text.secondary,
    fontFamily: "Inter",
    fontSize: 14,
    lineHeight: 20,
    maxWidth: "80%",
    textAlign: "center",
  },
  createAccountButton: { gap: 8 },
  createAccountText: { textAlign: "center" },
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
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
  },
  registerAction: {
    color: colors.text.link,
    fontFamily: "Inter-Bold",
  },
  secondaryActions: {
    alignItems: "center",
  },
  advancedLink: {
    alignItems: "center",
    flexDirection: "row",
    gap: 7,
    justifyContent: "center",
    maxWidth: "100%",
    minHeight: 44,
    paddingHorizontal: 10,
  },
  advancedLinkText: {
    color: colors.text.secondary,
    flexShrink: 1,
    fontFamily: "Inter",
    fontSize: 13,
    writingDirection: "ltr",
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
    paddingHorizontal: isAndroid ? 0 : 12,
  },
  modalSheet: {
    backgroundColor: colors.surface.raised,
    borderColor: colors.border.subtle,
    borderCurve: "continuous",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderWidth: isAndroid ? 0 : 1,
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
    paddingHorizontal: sheetPadding,
    paddingTop: sheetPadding,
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
    gap: isAndroid ? 16 : 24,
    paddingBottom: isAndroid ? 16 : 28,
    paddingHorizontal: sheetPadding,
    paddingTop: sheetPadding,
  },
  modalSection: {
    gap: 13,
  },
  sectionTitle: {
    color: colors.text.primary,
    fontFamily: "Inter-Bold",
    fontSize: 15,
    lineHeight: 20,
    paddingHorizontal: 2,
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
    gap: 12,
    minHeight: isAndroid ? 48 : 56,
    paddingHorizontal: 15,
    paddingVertical: 12,
  },
  optionRowLast: {
    borderBottomWidth: 0,
  },
  optionTitle: {
    color: colors.text.primary,
    flex: 1,
    fontSize: isAndroid ? 14 : 16,
    fontWeight: "500",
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
    lineHeight: 18,
    ...(isAndroid
      ? { fontSize: 14, fontWeight: "500" }
      : { fontSize: 13, fontFamily: "Inter-Bold" }),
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
