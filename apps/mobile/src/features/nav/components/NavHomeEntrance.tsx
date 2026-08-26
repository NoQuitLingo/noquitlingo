import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Easing, type StyleProp, type ViewStyle } from "react-native";

type NavHomeEntranceProps = {
  animate?: boolean;
  children: ReactNode;
  index?: number;
  style?: StyleProp<ViewStyle>;
};

export function NavHomeEntrance({
  animate = true,
  children,
  index = 0,
  style,
}: NavHomeEntranceProps) {
  const shouldAnimate = useRef(animate).current;
  const opacity = useRef(new Animated.Value(shouldAnimate ? 0 : 1)).current;
  const translateY = useRef(
    new Animated.Value(shouldAnimate ? 14 : 0),
  ).current;

  useEffect(() => {
    if (!shouldAnimate) {
      opacity.setValue(1);
      translateY.setValue(0);
      return;
    }

    const delay = index * 60;
    opacity.setValue(0);
    translateY.setValue(14);

    const animation = Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: 340,
        delay,
        easing: Easing.out(Easing.cubic),
        isInteraction: false,
        useNativeDriver: true,
      }),
      Animated.timing(translateY, {
        toValue: 0,
        duration: 420,
        delay,
        easing: Easing.out(Easing.cubic),
        isInteraction: false,
        useNativeDriver: true,
      }),
    ]);

    animation.start();
    return () => animation.stop();
  }, [index, opacity, shouldAnimate, translateY]);

  return (
    <Animated.View style={[{ opacity, transform: [{ translateY }] }, style]}>
      {children}
    </Animated.View>
  );
}
