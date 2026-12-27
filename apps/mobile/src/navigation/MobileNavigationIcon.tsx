import { useEffect } from "react";
import type { ColorValue } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedProps,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import {
  getNavigationIconFrame,
  NAVIGATION_ICON_DURATION,
  NAVIGATION_ICON_PARTS,
  type NavigationIconId,
} from "@noquitlingo/shared/navigation-icon-motion";

const AnimatedPath = Animated.createAnimatedComponent(Path);

interface MobileNavigationIconProps {
  icon: NavigationIconId;
  color: ColorValue;
  size: number;
  active?: boolean;
  animationKey?: number;
}

function IconPart({
  icon,
  index,
  elapsed,
  active,
  color,
}: {
  icon: NavigationIconId;
  index: number;
  elapsed: SharedValue<number>;
  active: boolean;
  color: ColorValue;
}) {
  const part = NAVIGATION_ICON_PARTS[icon][index];
  const animatedProps = useAnimatedProps(() =>
    getNavigationIconFrame(icon, index, elapsed.get()),
  );

  return (
    <AnimatedPath
      d={part.d}
      opacity={part.opacity ?? 1}
      strokeDashoffset={0}
      animatedProps={animatedProps}
      fill={part.filled && active ? color : "none"}
      stroke={part.filled ? "none" : color}
      strokeWidth={part.strokeWidth ?? 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeDasharray={
        part.dashLength ? [part.dashLength, part.dashLength] : undefined
      }
    />
  );
}

export function MobileNavigationIcon({
  icon,
  color,
  size,
  active = false,
  animationKey = 0,
}: MobileNavigationIconProps) {
  const duration = NAVIGATION_ICON_DURATION[icon];
  const elapsed = useSharedValue(duration);

  useEffect(() => {
    cancelAnimation(elapsed);
    elapsed.set(duration);
    // The navigator supplies an explicit selection key, not mount/focus alone.
    // Tab bars may render both active and inactive icon layers simultaneously.
    if (active && animationKey > 0) {
      elapsed.set(0);
      elapsed.set(
        withTiming(duration, {
          duration,
          easing: Easing.linear,
          reduceMotion: ReduceMotion.System,
        }),
      );
    }
    return () => {
      cancelAnimation(elapsed);
      elapsed.set(duration);
    };
  }, [active, animationKey, duration, elapsed]);

  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
    >
      {NAVIGATION_ICON_PARTS[icon].map((_, index) => (
        <IconPart
          key={index}
          icon={icon}
          index={index}
          elapsed={elapsed}
          active={active}
          color={color}
        />
      ))}
    </Svg>
  );
}
