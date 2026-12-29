import { useFocusEffect, useNavigation } from "expo-router";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  ActivityIndicator,
  BackHandler,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ApiError, authService, type SocialProvider } from "@noquitlingo/api";
import { message, type MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { signupInviteErrorKey } from "@noquitlingo/shared";
import { useSettingsStore } from "@noquitlingo/store";

import { showNativeNotice } from "../../components/ui/nativeNotice";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { ProviderSignupChoice } from "./LoginSurface";
import { SignupLegalNotice } from "./SignupLegalNotice";
import { resolveSignInServer } from "./signInServer";

type SignupInvitation = { origin: string; addAccount: boolean; code: string };

type InvitationState = {
  draft: SignupInvitation | null;
  setDraft: Dispatch<SetStateAction<SignupInvitation | null>>;
};

// The code is shared only within this auth stack, never route params or storage.
const SignupInvitationDraft = createContext<InvitationState | null>(null);

export function SignupInvitationDraftProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [draft, setDraft] = useState<SignupInvitation | null>(null);
  const origin = useSettingsStore((settings) => {
    const server = resolveSignInServer(
      settings.backendOverrideEnabled,
      settings.backendBaseUrl,
    );
    return server.ok ? server.origin : "";
  });
  useEffect(() => {
    setDraft((draft) => (draft?.origin === origin ? draft : null));
  }, [origin]);

  return (
    <SignupInvitationDraft.Provider value={{ draft, setDraft }}>
      {children}
    </SignupInvitationDraft.Provider>
  );
}

export function useSignupInvitationDraft(origin: string, addAccount: boolean) {
  const { draft, setDraft } = useContext(SignupInvitationDraft) ?? {};
  const code =
    draft?.origin === origin && draft.addAccount === addAccount
      ? draft.code
      : undefined;
  const setCode = useCallback(
    (next?: string) => {
      if (!origin) return;
      setDraft?.((current) => {
        if (next) return { origin, addAccount, code: next };
        return current?.origin === origin && current.addAccount === addAccount
          ? null
          : current;
      });
    },
    [addAccount, origin, setDraft],
  );
  return [code, setCode] as const;
}

export function SignupInvitationEntry({
  origin,
  provider,
  onSubmit,
  onCancel,
  rejected = false,
}: {
  origin: string;
  provider?: SocialProvider;
  onSubmit: (code: string) => void | Promise<void>;
  onCancel: () => void;
  rejected?: boolean;
}) {
  const { t } = useI18n();
  const { surfaces, colors } = useMobileTheme();
  const navigation = useNavigation();
  // A rejected code is already part of a signup. For a new provider sign-in,
  // let the user choose to create an account before showing the code field.
  const [creating, setCreating] = useState(rejected);
  const [value, setValue] = useState("");
  const [error, setError] = useState<MessageKey | null>(
    rejected ? "auth:register.errors.invalidInvitation" : null,
  );
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useFocusEffect(
    useCallback(() => {
      setBusy(false);
      return () => {
        request.current?.abort();
        request.current = null;
      };
    }, [origin]),
  );
  useFocusEffect(
    useCallback(() => {
      const back = BackHandler.addEventListener("hardwareBackPress", () => {
        if (!request.current) onCancel();
        return true;
      });
      return () => back.remove();
    }, [onCancel]),
  );

  const submit = async () => {
    const code = value.trim();
    if (!code || request.current || !navigation.isFocused()) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    const current = authService.captureRuntimeGuard();
    setError(null);
    setBusy(true);
    try {
      // A provider continuation validates and spends the code in one transaction.
      // A code-first signup only checks it; the eventual signup must still redeem it.
      if (!provider)
        await authService.checkSignupInvitation(
          origin,
          { invitation_code: code },
          signal,
        );
      if (!signal.aborted && current() && navigation.isFocused())
        await onSubmit(code);
    } catch (failure) {
      if (signal.aborted || !current() || !navigation.isFocused()) return;
      const key = signupInviteErrorKey(failure);
      if (key) {
        setError(key);
        setValue("");
      } else {
        const seconds =
          failure instanceof ApiError
            ? Number(failure.params?.retry_after_seconds)
            : 0;
        showNativeNotice({
          tone: "warning",
          placement: "top",
          message:
            seconds > 0
              ? message("auth:verification.wait", { seconds })
              : message("auth:register.errors.statusMessage"),
        });
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  };
  if (provider && !creating) {
    return (
      <ProviderSignupChoice
        provider={provider}
        onCreate={() => setCreating(true)}
        onCancel={onCancel}
      />
    );
  }

  const disabled = busy || !value.trim();
  const label = t("auth:register.invitationLabel");
  return (
    <SafeAreaView style={[surfaces.page, { flex: 1 }]}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: "center",
            padding: 28,
          }}
        >
          <View
            style={{
              alignSelf: "center",
              width: "100%",
              maxWidth: 400,
              gap: 20,
            }}
          >
            <Text
              accessibilityRole="header"
              style={{
                fontFamily: "Merriweather-Bold",
                fontSize: 28,
                lineHeight: 37,
                textAlign: "center",
                color: colors.text.primary,
              }}
            >
              {t("auth:social.inviteTitle")}
            </Text>
            {provider ? (
              <Text
                style={{
                  fontSize: 15,
                  lineHeight: 22,
                  textAlign: "center",
                  color: colors.text.secondary,
                }}
              >
                {t("auth:social.inviteDetail", {
                  provider: provider === "apple" ? "Apple" : "Google",
                })}
              </Text>
            ) : null}
            <View style={{ gap: 8 }}>
              <TextInput
                autoFocus
                accessibilityLabel={label}
                placeholder={label}
                placeholderTextColor={colors.text.muted}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                textContentType="none"
                secureTextEntry
                maxLength={64}
                editable={!busy}
                value={value}
                onChangeText={(text) => {
                  setValue(text);
                  setError(null);
                }}
                returnKeyType="go"
                onSubmitEditing={() => void submit()}
                style={{
                  minHeight: 54,
                  borderWidth: 1,
                  borderRadius: 14,
                  borderCurve: "continuous",
                  paddingHorizontal: 16,
                  fontSize: 16,
                  color: colors.text.primary,
                  borderColor: error
                    ? colors.status.error
                    : colors.border.default,
                  backgroundColor: colors.surface.raised,
                }}
              />
              {error ? (
                <Text
                  accessibilityLiveRegion="polite"
                  accessibilityRole="alert"
                  style={{ color: colors.status.error, fontSize: 14 }}
                >
                  {t(error)}
                </Text>
              ) : null}
            </View>
            <StyledPressable
              accessibilityRole="button"
              accessibilityState={{ disabled, busy }}
              disabled={disabled}
              onPress={() => void submit()}
              style={({ pressed }) => ({
                minHeight: 52,
                alignItems: "center",
                justifyContent: "center",
                padding: 12,
                borderRadius: 14,
                borderCurve: "continuous",
                backgroundColor: colors.action.primaryBg,
                opacity: pressed ? 0.75 : disabled && !busy ? 0.48 : 1,
              })}
            >
              {busy ? (
                <ActivityIndicator color={colors.action.primaryFg} />
              ) : (
                <Text
                  style={{
                    fontFamily: "Inter-Bold",
                    fontSize: 16,
                    color: colors.action.primaryFg,
                  }}
                >
                  {t(
                    provider
                      ? "auth:login.actions.createAccount"
                      : "common:actions.continue",
                  )}
                </Text>
              )}
            </StyledPressable>
            {provider ? <SignupLegalNotice /> : null}
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={onCancel}
              style={{ paddingVertical: 12, alignItems: "center" }}
            >
              <Text
                style={{
                  fontSize: 15,
                  fontFamily: "Inter",
                  color: colors.text.secondary,
                }}
              >
                {t(
                  provider
                    ? "auth:social.tryAnotherMethod"
                    : "common:actions.cancel",
                )}
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
