import { useRef } from "react";
import * as ReactNative from "react-native";

const View = ReactNative.View;
const FlatList = ReactNative.FlatList ?? View;
const Image = ReactNative.Image ?? View;
const ScrollView = ReactNative.ScrollView ?? View;
const Text = ReactNative.Text ?? View;

export const useSharedValue = <T,>(initialValue: T) =>
  useRef({ value: initialValue }).current;

export const useAnimatedStyle = (factory: () => Record<string, unknown>) => ({
  ...factory(),
  __animatedStyleFactory: factory,
});

export const useDerivedValue = <T,>(factory: () => T) => {
  const currentFactory = useRef(factory);
  currentFactory.current = factory;
  return useRef({
    get value() {
      return currentFactory.current();
    },
  }).current;
};

export const useAnimatedReaction = () => undefined;

export const useReducedMotion = () => false;

export const withRepeat = <T,>(animation: T) => animation;

export const useAnimatedProps = (factory: () => Record<string, unknown>) => ({
  ...factory(),
  __animatedPropsFactory: factory,
});

export const withTiming = <T,>(
  toValue: T,
  _config?: unknown,
  callback?: (finished?: boolean) => void,
) => {
  callback?.(true);
  return toValue;
};

export const withSpring = <T,>(
  toValue: T,
  _config?: unknown,
  callback?: (finished?: boolean) => void,
) => {
  callback?.(true);
  return toValue;
};

export const cancelAnimation = () => undefined;

export const isWorkletFunction = () => false;

export const isSharedValue = (value: unknown) =>
  Boolean(value && typeof value === "object" && "value" in value);

export const runOnJS = <T extends (...args: never[]) => unknown>(fn: T) => fn;

export const runOnUI = <T extends (...args: never[]) => unknown>(fn: T) => fn;

const layoutAnimationBuilder = {
  delay: () => layoutAnimationBuilder,
  duration: () => layoutAnimationBuilder,
  easing: () => layoutAnimationBuilder,
  reduceMotion: () => layoutAnimationBuilder,
  withInitialValues: () => layoutAnimationBuilder,
};

export const Easing = {
  cubic: (value: number) => value,
  linear: (value: number) => value,
  inOut: <T,>(easing: T) => easing,
  out: <T,>(easing: T) => easing,
};

export const FadeInDown = layoutAnimationBuilder;

export const ReduceMotion = {
  Always: "always",
  Never: "never",
  System: "system",
};

const Animated = {
  FlatList,
  Image,
  ScrollView,
  Text,
  View,
  createAnimatedComponent: <T,>(component: T) => component,
};

export default Animated;
