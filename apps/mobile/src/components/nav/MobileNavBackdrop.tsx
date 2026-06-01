import { StyleSheet, View } from "react-native";

import { colorTokens } from "../../styles/tokens";

export const mobileNavBackdropStyles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colorTokens.surface.canvas,
  },
});

export function MobileNavBackdrop() {
  return <View pointerEvents="none" style={mobileNavBackdropStyles.container} />;
}
