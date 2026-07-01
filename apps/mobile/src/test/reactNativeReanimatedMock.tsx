import { useRef } from "react";
import { FlatList, Image, ScrollView, Text, View } from "react-native";

export const useSharedValue = <T,>(initialValue: T) =>
  useRef({ value: initialValue }).current;

export const useAnimatedStyle = (factory: () => Record<string, unknown>) => ({
  ...factory(),
  __animatedStyleFactory: factory,
});

export const useAnimatedReaction = () => undefined;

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

const Animated = {
  FlatList,
  Image,
  ScrollView,
  Text,
  View,
  createAnimatedComponent: <T,>(component: T) => component,
};

export default Animated;
