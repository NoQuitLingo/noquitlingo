import { StyleSheet, View } from "react-native";

import { colorTokens } from "../../styles/tokens";

export const mobileNavBackdropStyles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colorTokens.surface.canvas,
  },
});

export function MobileNavBackdrop() {
  return (
    <View
      pointerEvents="none"
      style={mobileNavBackdropStyles.container}
      testID="mobile-nav-backdrop"
    />
  );
}
