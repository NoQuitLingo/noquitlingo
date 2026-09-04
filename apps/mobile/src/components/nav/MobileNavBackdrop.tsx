import { StyleSheet, View } from "react-native";

import { useThemedStyles } from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";
export const mobileNavBackdropStyles = createThemedStyles(({ colors }) => ({
  container: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.surface.canvas,
  },
}));

export function MobileNavBackdrop() {
  const themedMobileNavBackdropStyles = useThemedStyles(
    mobileNavBackdropStyles,
  );
  return (
    <View
      pointerEvents="none"
      style={themedMobileNavBackdropStyles.container}
      testID="mobile-nav-backdrop"
    />
  );
}
