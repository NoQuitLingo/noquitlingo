import type { ComponentProps, ReactNode } from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";

import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

export const consentDemoPhoneBezel = { width: 5, radius: 40 } as const;

type AnimatedViewStyle = ComponentProps<typeof Animated.View>["style"];

export function ConsentDemoPhone({
  children,
  style,
  homeIndicatorStyle,
  testID,
}: {
  children: ReactNode;
  style?: AnimatedViewStyle;
  homeIndicatorStyle?: AnimatedViewStyle;
  testID?: string;
}) {
  const themed = useThemedStyles(styles);
  return (
    <Animated.View testID={testID} style={[themed.frame, style]}>
      <View style={themed.screen}>
        {children}
        <Animated.View
          pointerEvents="none"
          accessible={false}
          style={[themed.homeIndicator, homeIndicatorStyle]}
        />
      </View>
    </Animated.View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  frame: {
    flex: 1,
    borderWidth: consentDemoPhoneBezel.width,
    borderRadius: consentDemoPhoneBezel.radius,
    borderColor: colors.surface.inverse,
    backgroundColor: colors.surface.canvas,
    overflow: "hidden",
  },
  screen: { flex: 1, backgroundColor: colors.surface.canvas },
  homeIndicator: {
    position: "absolute",
    alignSelf: "center",
    bottom: 5,
    width: 84,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.surface.inverse,
  },
}));
