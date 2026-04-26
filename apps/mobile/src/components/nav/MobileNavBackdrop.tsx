import { StyleSheet, View } from "react-native";

import { colorTokens } from "../../styles/tokens";

export const mobileNavBackdropStyles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colorTokens.bg.base,
  },
  topSurfaceWash: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 260,
    backgroundColor: colorTokens.bg.elevated,
    opacity: 0.72,
  },
  middleSurfaceWash: {
    position: "absolute",
    top: 132,
    left: 0,
    right: 0,
    height: 320,
    backgroundColor: colorTokens.bg.surface,
    opacity: 0.58,
  },
});

export function MobileNavBackdrop() {
  return (
    <View pointerEvents="none" style={mobileNavBackdropStyles.container}>
      <View style={mobileNavBackdropStyles.topSurfaceWash} />
      <View style={mobileNavBackdropStyles.middleSurfaceWash} />
    </View>
  );
}
