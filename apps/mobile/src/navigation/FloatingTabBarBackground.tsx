import { StyleSheet, View } from "react-native";

import { FloatingBarMaterial } from "./FloatingBarMaterial";
import { FloatingTabSelection } from "./FloatingTabSelection";
import { FLOATING_TAB_BAR_RADIUS } from "./tabBarStyle";

export function FloatingTabBarBackground() {
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}
    >
      <FloatingBarMaterial
        cornerRadius={FLOATING_TAB_BAR_RADIUS}
        testID="mobile-tab-bar"
      />
      <FloatingTabSelection />
    </View>
  );
}
