import { useState, type ReactNode } from "react";
import type { SocialProvider } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { useFonts } from "expo-font";
import {
  I18nManager,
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
const iosAppleOnBlack = require("../../../../../packages/ui-tokens/assets/provider-sign-in/apple-44pt-on-black.png");
const iosAppleOnWhite = require("../../../../../packages/ui-tokens/assets/provider-sign-in/apple-44pt-on-white.png");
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
  const [rowWidths, setRowWidths] = useState({ google: 0, apple: 0 });
  const ios = Platform.OS === "ios";
  const dark = colorScheme === "dark";
  const hasGoogle = providers.includes("google");
  const hasApple = providers.includes("apple");
  const googleColors = providerBrandColors.google[dark ? "dark" : "light"];
  const appleUsesWhiteBackground = ios ? !dark : dark;
  const appleColors =
    providerBrandColors.apple[appleUsesWhiteBackground ? "dark" : "light"];
  const apple = ios
    ? appleUsesWhiteBackground
      ? iosAppleOnWhite
      : iosAppleOnBlack
    : appleUsesWhiteBackground
      ? appleOnWhite
      : appleOnBlack;
  const alignPair = ios && hasGoogle && hasApple;

  const renderContent = (
    provider: SocialProvider,
    icon: ReactNode,
    label: ReactNode,
  ) => {
    if (!ios)
      return (
        <>
          {icon}
          {label}
        </>
      );

    // Center the wider row, then line up the shorter row with its leading edge.
    // Moving the painted row doesn't constrain how its localized title measures.
    const shift =
      alignPair && rowWidths.google > 0 && rowWidths.apple > 0
        ? (rowWidths[provider] - Math.max(rowWidths.google, rowWidths.apple)) /
          2
        : 0;
    return (
      <View
        onLayout={
          alignPair
            ? ({
                nativeEvent: {
                  layout: { width },
                },
              }) =>
                setRowWidths((current) =>
                  width === current[provider]
                    ? current
                    : { ...current, [provider]: width },
                )
            : undefined
        }
        style={[
          styles.iosContent,
          shift !== 0 && {
            transform: [{ translateX: I18nManager.isRTL ? -shift : shift }],
          },
        ]}
      >
        {icon}
        {label}
      </View>
    );
  };
  const submit = (provider: SocialProvider) => {
    if (!disabled) {
      Keyboard.dismiss();
      onPress(provider);
    }
  };
  // On Android, dim each button and its artwork as a single layer.
  return (
    <View style={styles.group}>
      {hasGoogle && (
        <StyledPressable
          accessibilityRole="button"
          accessibilityState={{ disabled, busy: pending === "google" }}
          disabled={disabled}
          needsOffscreenAlphaCompositing
          onPress={() => submit("google")}
          testID="login-google"
          style={({ pressed }) => [
            styles.button,
            ios && styles.iosButton,
            {
              backgroundColor: googleColors.background,
              borderColor: ios ? colors.border.default : googleColors.border,
              borderWidth: 1,
            },
            (pressed || disabled) && styles.dimmed,
          ]}
        >
          {renderContent(
            "google",
            <Image
              source={google}
              style={[styles.googleMark, ios && styles.iosGoogleMark]}
              accessible={false}
            />,
            <Text
              style={[
                ios ? styles.iosLabel : styles.googleText,
                { color: googleColors.text },
                fontReady && styles.googleFont,
              ]}
            >
              {t(
                signInOnly ? "auth:social.googleSignIn" : "auth:social.google",
              )}
            </Text>,
          )}
        </StyledPressable>
      )}
      {hasApple && (
        <StyledPressable
          accessibilityRole="button"
          accessibilityState={{ disabled, busy: pending === "apple" }}
          disabled={disabled}
          needsOffscreenAlphaCompositing
          onPress={() => submit("apple")}
          testID="login-apple"
          style={({ pressed }) => [
            styles.button,
            ios ? styles.iosButton : styles.appleButton,
            {
              backgroundColor: appleColors.background,
              borderColor: ios ? colors.border.default : undefined,
            },
            (pressed || disabled) && styles.dimmed,
          ]}
        >
          {renderContent(
            "apple",
            <Image
              source={apple}
              style={ios ? styles.iosAppleMark : styles.appleMark}
              accessible={false}
            />,
            <Text
              style={[
                ios ? styles.iosLabel : styles.appleText,
                { color: appleColors.text },
              ]}
            >
              {t(signInOnly ? "auth:social.appleSignIn" : "auth:social.apple")}
            </Text>,
          )}
        </StyledPressable>
      )}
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

const IOS_ARTWORK_SIZE = 44;
const GOOGLE_MARK_SIZE = 20;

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
  iosButton: {
    minHeight: IOS_ARTWORK_SIZE + 2,
    paddingHorizontal: "8%",
    paddingVertical: 0,
    borderWidth: 1,
    overflow: "hidden",
  },
  iosContent: { flexDirection: "row", alignItems: "center", flexShrink: 1 },
  iosGoogleMark: {
    marginHorizontal: (IOS_ARTWORK_SIZE - GOOGLE_MARK_SIZE) / 2,
  },
  iosAppleMark: { width: IOS_ARTWORK_SIZE, height: IOS_ARTWORK_SIZE },
  iosLabel: {
    fontSize: 19,
    fontWeight: "500",
    flexShrink: 1,
    marginVertical: 6,
  },
  googleMark: {
    width: GOOGLE_MARK_SIZE,
    height: GOOGLE_MARK_SIZE,
    resizeMode: "contain",
  },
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
  dimmed: { opacity: 0.65 },
  separator: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 3,
  },
  rule: { height: StyleSheet.hairlineWidth, flex: 1 },
});
