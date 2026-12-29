import { Platform, StyleSheet } from "react-native";
import {
  appleOnBlackColors,
  appleOnWhiteColors,
  providerBrandColors,
} from "../../../../../packages/ui-tokens/assets/provider-sign-in/brandColors";
import { createThemedStyles } from "../../theme/mobileTheme";

const isAndroid = Platform.OS === "android";

export const loginActionStyles = createThemedStyles(
  ({ colors, colorScheme }) => ({
    button: {
      alignItems: "center",
      backgroundColor: colors.surface.raised,
      borderColor: isAndroid
        ? providerBrandColors.google[colorScheme].border
        : colors.border.strong,
      borderCurve: "continuous",
      borderRadius: isAndroid ? 8 : 14,
      borderWidth: 1,
      flexDirection: "row",
      justifyContent: "center",
      minHeight: 52,
      overflow: "hidden",
      paddingHorizontal: 12,
    },
    label: {
      color: colors.text.primary,
      flexShrink: 1,
      fontSize: isAndroid ? 14 : 17,
      fontWeight: "500",
      // Google Sans's extra Android font padding would exceed the 52 dp row.
      includeFontPadding: false,
      marginVertical: 8,
    },
    dimmed: { opacity: 0.65 },
    googleLabel: { color: providerBrandColors.google[colorScheme].text },
    appleLightOutline: {
      borderColor: appleOnWhiteColors.text,
      borderWidth: StyleSheet.hairlineWidth,
    },
    appleLabel: {
      color:
        colorScheme === "light"
          ? appleOnWhiteColors.text
          : appleOnBlackColors.text,
    },
  }),
);
