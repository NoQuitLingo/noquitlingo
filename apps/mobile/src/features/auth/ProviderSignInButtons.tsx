import type { SocialProvider } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  AppleAuthenticationButton,
  AppleAuthenticationButtonStyle,
  AppleAuthenticationButtonType,
} from "expo-apple-authentication";
import { useFonts } from "expo-font";
import {
  Image,
  Keyboard,
  Platform,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { providerBrandColors } from "../../../../../packages/ui-tokens/assets/provider-sign-in/brandColors";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const google = require("../../../../../packages/ui-tokens/assets/provider-sign-in/google.png");
const appleOnBlack = require("../../../../../packages/ui-tokens/assets/provider-sign-in/apple-on-black.png");
const appleOnWhite = require("../../../../../packages/ui-tokens/assets/provider-sign-in/apple-on-white.png");
const googleFonts = {
  GoogleSansMedium: require("../../../../../packages/ui-tokens/assets/provider-sign-in/GoogleSans.ttf"),
};

export function ProviderSignInButtons({
  providers,
  disabled,
  pending,
  withPassword,
  signInOnly,
  onPress,
}: {
  providers: SocialProvider[];
  disabled: boolean;
  pending: SocialProvider | null;
  withPassword: boolean;
  signInOnly: boolean;
  onPress: (provider: SocialProvider) => void;
}) {
  const { t } = useI18n();
  const { colorScheme, colors } = useMobileTheme();
  const [fontReady] = useFonts(googleFonts);
  const dark = colorScheme === "dark";
  const googleColors = providerBrandColors.google[dark ? "dark" : "light"];
  const appleColors = providerBrandColors.apple[dark ? "dark" : "light"];
  const submit = (provider: SocialProvider) => {
    if (!disabled) {
      Keyboard.dismiss();
      onPress(provider);
    }
  };
  return (
    <View style={styles.group}>
      {providers.includes("google") && (
        <StyledPressable
          accessibilityRole="button"
          accessibilityState={{ disabled, busy: pending === "google" }}
          disabled={disabled}
          onPress={() => submit("google")}
          testID="login-google"
          style={({ pressed }) => [
            styles.button,
            {
              backgroundColor: googleColors.background,
              borderColor: googleColors.border,
              borderWidth: 1,
            },
            (pressed || disabled) && styles.dimmed,
          ]}
        >
          <Image source={google} style={styles.googleMark} accessible={false} />
          <Text
            style={[
              styles.googleText,
              { color: googleColors.text },
              fontReady && styles.googleFont,
            ]}
          >
            {t("auth:social.google")}
          </Text>
        </StyledPressable>
      )}
      {providers.includes("apple") &&
        (Platform.OS === "ios" ? (
          <View
            pointerEvents={disabled ? "none" : "auto"}
            accessibilityElementsHidden={disabled}
            style={disabled ? styles.dimmed : undefined}
          >
            <AppleAuthenticationButton
              buttonStyle={
                dark
                  ? AppleAuthenticationButtonStyle.WHITE
                  : AppleAuthenticationButtonStyle.BLACK
              }
              buttonType={
                signInOnly
                  ? AppleAuthenticationButtonType.SIGN_IN
                  : AppleAuthenticationButtonType.CONTINUE
              }
              cornerRadius={8}
              style={styles.nativeApple}
              testID="login-apple"
              onPress={() => submit("apple")}
            />
          </View>
        ) : (
          <StyledPressable
            accessibilityRole="button"
            accessibilityState={{ disabled, busy: pending === "apple" }}
            disabled={disabled}
            onPress={() => submit("apple")}
            testID="login-apple"
            style={({ pressed }) => [
              styles.button,
              styles.appleButton,
              { backgroundColor: appleColors.background },
              (pressed || disabled) && styles.dimmed,
            ]}
          >
            <Image
              source={dark ? appleOnWhite : appleOnBlack}
              style={styles.appleMark}
              accessible={false}
            />
            <Text style={[styles.appleText, { color: appleColors.text }]}>
              {t(signInOnly ? "auth:social.appleSignIn" : "auth:social.apple")}
            </Text>
          </StyledPressable>
        ))}
      {withPassword && (
        <View style={styles.separator}>
          <View
            style={[styles.rule, { backgroundColor: colors.border.default }]}
          />
          <Text style={{ color: colors.text.muted, fontSize: 13 }}>
            {t("auth:social.or")}
          </Text>
          <View
            style={[styles.rule, { backgroundColor: colors.border.default }]}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: 10 },
  button: {
    flexDirection: "row",
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 8,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    borderRadius: 8,
  },
  googleMark: { width: 20, height: 20, resizeMode: "contain" },
  googleText: {
    fontSize: 14,
    fontWeight: "500",
    textAlign: "center",
    flexShrink: 1,
  },
  googleFont: { fontFamily: "GoogleSansMedium", fontWeight: "normal" },
  appleButton: { gap: 0, paddingVertical: 0, paddingHorizontal: "8%" },
  appleMark: { width: 52, height: 52 },
  appleText: {
    fontSize: 22,
    fontWeight: "500",
    textAlign: "center",
    flexShrink: 1,
  },
  nativeApple: { height: 52, width: "100%" },
  dimmed: { opacity: 0.65 },
  separator: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 3,
  },
  rule: { height: StyleSheet.hairlineWidth, flex: 1 },
});
