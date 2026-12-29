import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type { SocialProvider } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import { useFonts } from "expo-font";
import { Image } from "expo-image";
import { Mail } from "lucide-react-native";
import {
  I18nManager,
  Keyboard,
  Platform,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { StyledPressable } from "../../components/ui/StyledPressable";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { loginActionStyles } from "./loginActionStyles";

const google = require("../../../../../packages/ui-tokens/assets/provider-sign-in/google.png");
const appleMark =
  Platform.OS === "ios"
    ? {
        light: require("../../../../../packages/ui-tokens/assets/provider-sign-in/apple-44pt-on-white.png"),
        dark: require("../../../../../packages/ui-tokens/assets/provider-sign-in/apple-44pt-white-transparent.png"),
      }
    : {
        light: require("../../../../../packages/ui-tokens/assets/provider-sign-in/apple-on-white.png"),
        dark: require("../../../../../packages/ui-tokens/assets/provider-sign-in/apple-white-transparent.png"),
      };
const googleFonts = {
  GoogleSansMedium: require("../../../../../packages/ui-tokens/assets/provider-sign-in/GoogleSans.ttf"),
};

type SignInMethod = SocialProvider | "email";
const MethodAlignment = createContext<{
  widths: Record<SignInMethod, number>;
  measure: (method: SignInMethod, width: number) => void;
} | null>(null);

export function SignInMethodGroup({ children }: { children: ReactNode }) {
  const [widths, setWidths] = useState({ google: 0, apple: 0, email: 0 });
  const measure = useCallback((method: SignInMethod, width: number) => {
    setWidths((current) =>
      current[method] === width ? current : { ...current, [method]: width },
    );
  }, []);

  return (
    <MethodAlignment.Provider value={{ widths, measure }}>
      <View style={styles.group}>{children}</View>
    </MethodAlignment.Provider>
  );
}

export function SignInMethodButton({
  method,
  label,
  disabled,
  busy = false,
  googleFontReady = false,
  onPress,
}: {
  method: SignInMethod;
  label: string;
  disabled: boolean;
  busy?: boolean;
  googleFontReady?: boolean;
  onPress: () => void;
}) {
  const { themeId, colorScheme } = useMobileTheme();
  const actionStyles = loginActionStyles[themeId];
  const alignment = useContext(MethodAlignment);
  const measure = alignment?.measure;
  useEffect(() => () => measure?.(method, 0), [measure, method]);

  // Center the widest visible method and align every icon and title to it.
  // Move the painted row only, so long translations can still wrap naturally.
  const width = alignment?.widths[method] ?? 0;
  const shift =
    alignment && width > 0
      ? (width - Math.max(...Object.values(alignment.widths))) / 2
      : 0;

  return (
    <StyledPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      needsOffscreenAlphaCompositing
      onPress={onPress}
      testID={`login-${method}`}
      style={({ pressed }) => [
        actionStyles.button,
        method === "apple" &&
          Platform.OS !== "android" &&
          colorScheme === "light" &&
          actionStyles.appleLightOutline,
        (pressed || disabled) && actionStyles.dimmed,
      ]}
    >
      <View
        onLayout={({ nativeEvent }) =>
          measure?.(method, nativeEvent.layout.width)
        }
        style={[
          styles.content,
          shift !== 0 && {
            transform: [{ translateX: I18nManager.isRTL ? -shift : shift }],
          },
        ]}
      >
        <View style={styles.markSlot}>
          {method === "email" ? (
            <Mail color={actionStyles.label.color} size={21} />
          ) : (
            <Image
              accessible={false}
              cachePolicy="memory"
              contentFit="contain"
              source={method === "google" ? google : appleMark[colorScheme]}
              style={method === "google" ? styles.googleMark : styles.appleMark}
            />
          )}
        </View>
        <Text
          style={[
            actionStyles.label,
            method === "google" && actionStyles.googleLabel,
            method === "apple" && actionStyles.appleLabel,
            method === "google" && googleFontReady && styles.googleFont,
          ]}
        >
          {label}
        </Text>
      </View>
    </StyledPressable>
  );
}

export function ProviderSignInButtons({
  providers,
  disabled,
  pending,
  signInOnly,
  onPress,
}: {
  providers: SocialProvider[];
  disabled: boolean;
  pending: SocialProvider | null;
  signInOnly: boolean;
  onPress: (provider: SocialProvider) => void;
}) {
  const { t } = useI18n();
  const [fontReady] = useFonts(googleFonts);
  const submit = (provider: SocialProvider) => {
    if (!disabled) {
      Keyboard.dismiss();
      onPress(provider);
    }
  };

  return (
    <>
      {providers.includes("google") && (
        <SignInMethodButton
          method="google"
          label={t(
            signInOnly ? "auth:social.googleSignIn" : "auth:social.google",
          )}
          disabled={disabled}
          busy={pending === "google"}
          googleFontReady={fontReady}
          onPress={() => submit("google")}
        />
      )}
      {providers.includes("apple") && (
        <SignInMethodButton
          method="apple"
          label={t(
            signInOnly ? "auth:social.appleSignIn" : "auth:social.apple",
          )}
          disabled={disabled}
          busy={pending === "apple"}
          onPress={() => submit("apple")}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  group: { gap: 11 },
  content: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 1,
    paddingEnd: 12,
  },
  markSlot: { width: 44, alignItems: "center", justifyContent: "center" },
  googleMark: { width: 20, height: 20 },
  appleMark: { width: 44, height: 44 },
  googleFont: { fontFamily: "GoogleSansMedium", fontWeight: "normal" },
});
