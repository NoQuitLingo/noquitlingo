import { useEffect, useRef, useState } from "react";
import {
  Keyboard,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useNavigation, useRouter } from "expo-router";
import { X } from "lucide-react-native";
import { authService } from "@noquitlingo/api";
import { message, type MessageDescriptor } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { useAuthStore } from "@noquitlingo/store";
import { IconButton } from "../../components/ui/IconButton";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { spacingTokens } from "../../styles/tokens";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import {
  SettingsActionButton,
  SettingsTextField,
} from "./ExpoSettingsControls";

export default function ChangePasswordScreen() {
  const user = useAuthStore((state) => state.user);
  const scope = useAuthStore((state) => state.sessionScope);
  return user && scope && !user.passwordless_provider ? (
    <PasswordForm key={scope} />
  ) : null;
}

function PasswordForm() {
  const { t, formatMessage } = useI18n();
  const { colors } = useMobileTheme();
  const { height } = useWindowDimensions();
  const router = useRouter();
  const navigation = useNavigation();
  const changePassword = useAuthStore((state) => state.changePassword);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [validation, setValidation] = useState<MessageDescriptor>();
  const [submitting, setSubmitting] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const back = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/settings/account");
  };
  const submit = async () => {
    if (pending.current) return;
    if (!current || !next) {
      setValidation(message("auth:account.password.bothRequired"));
      return;
    }
    if (next.length < 8) {
      setValidation(message("auth:account.password.tooShort"));
      return;
    }
    pending.current = true;
    setSubmitting(true);
    setValidation(undefined);
    Keyboard.dismiss();
    const isCurrent = authService.captureRuntimeGuard();
    try {
      await changePassword(current, next);
      if (!mounted.current || !isCurrent()) return;
      showNativeNotice({
        message: message("auth:account.password.updated"),
        tone: "success",
      });
      if (navigation.isFocused()) back();
    } catch (error) {
      if (!mounted.current || !isCurrent() || !navigation.isFocused()) return;
      reportMobileActionFailure(error, {
        operation: "settings.password.update",
      });
      showNativeNotice({
        message: message("settings:account.password.changedMessage"),
        tone: "warning",
      });
    } finally {
      pending.current = false;
      if (mounted.current && isCurrent()) setSubmitting(false);
    }
  };

  return (
    <ScrollView
      testID="settings-change-password"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      style={{ maxHeight: height * 0.85 }}
      contentContainerStyle={styles.form}
    >
      <View style={styles.heading}>
        <Text
          accessibilityRole="header"
          className="flex-1 text-xl font-semibold"
          style={{ color: colors.text.primary }}
        >
          {t("auth:account.actions.changePassword")}
        </Text>
        <IconButton
          accessibilityLabel={t("common:actions.close")}
          icon={<X size={18} color={colors.text.secondary} />}
          onPress={back}
        />
      </View>
      <SettingsTextField
        label={t("settings:account.password.current")}
        autoComplete="current-password"
        editable={!submitting}
        onChangeText={(value) => {
          setCurrent(value);
          setValidation(undefined);
        }}
        secureTextEntry
        value={current}
      />
      <SettingsTextField
        label={t("settings:account.password.new")}
        autoComplete="new-password"
        editable={!submitting}
        onChangeText={(value) => {
          setNext(value);
          setValidation(undefined);
        }}
        secureTextEntry
        value={next}
      />
      {validation ? (
        <Text
          accessibilityLiveRegion="polite"
          accessibilityRole="alert"
          style={{ color: colors.status.error }}
        >
          {formatMessage(validation)}
        </Text>
      ) : null}
      <SettingsActionButton
        label={t("auth:account.password.update")}
        loading={submitting}
        disabled={submitting}
        onPress={() => void submit()}
        variant="primary"
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  form: { padding: spacingTokens.xxl, gap: spacingTokens.lg },
  heading: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacingTokens.md,
  },
});
