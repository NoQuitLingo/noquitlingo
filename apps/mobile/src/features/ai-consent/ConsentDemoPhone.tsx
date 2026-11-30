import {
  useCallback,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { View, type LayoutChangeEvent } from "react-native";
import Animated from "react-native-reanimated";

import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

const PHONE_MAX_WIDTH = 460;

type AnimatedViewStyle = ComponentProps<typeof Animated.View>["style"];

export function useConsentDemoViewport() {
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const onScreenLayout = useCallback(
    ({
      nativeEvent: {
        layout: { width, height },
      },
    }: LayoutChangeEvent) => {
      setViewport((current) =>
        current.width === width && current.height === height
          ? current
          : { width, height },
      );
    },
    [],
  );
  return { viewport, onScreenLayout };
}

export function ConsentDemoPhone({
  children,
  style,
  onScreenLayout,
  testID,
}: {
  children: ReactNode;
  style?: AnimatedViewStyle;
  onScreenLayout: (event: LayoutChangeEvent) => void;
  testID: string;
}) {
  const themed = useThemedStyles(styles);
  return (
    <Animated.View testID={testID} style={[themed.frame, style]}>
      <View onLayout={onScreenLayout} style={themed.screen}>
        {children}
        <View
          pointerEvents="none"
          accessible={false}
          style={themed.homeIndicator}
        />
      </View>
    </Animated.View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  frame: {
    flex: 1,
    alignSelf: "center",
    width: "100%",
    maxWidth: PHONE_MAX_WIDTH,
    maxHeight: 900,
    borderWidth: 2,
    borderRadius: 40,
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
