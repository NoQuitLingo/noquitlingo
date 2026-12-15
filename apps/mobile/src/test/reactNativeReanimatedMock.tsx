import { useRef } from "react";
import * as ReactNative from "react-native";
import { Bezier } from "react-native-reanimated/src/Bezier";
import type { FrameInfo } from "react-native-reanimated";

const View = ReactNative.View;

export const useSharedValue = <T,>(initialValue: T) =>
  useRef({
    value: initialValue,
    get(): T {
      return this.value;
    },
    set(nextValue: T | ((value: T) => T)) {
      this.value =
        typeof nextValue === "function"
          ? (nextValue as (value: T) => T)(this.value)
          : nextValue;
    },
  }).current;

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

export const useAnimatedScrollHandler =
  (handler: (event: ReactNative.NativeScrollEvent) => void) =>
  (event: ReactNative.NativeSyntheticEvent<ReactNative.NativeScrollEvent>) =>
    handler(event.nativeEvent);

export const useAnimatedReaction = () => undefined;

export const useReducedMotion = () => false;

export const useFrameCallback = (
  _callback: (frame: FrameInfo) => void,
  autostart = true,
) =>
  useRef({
    callbackId: 0,
    isActive: autostart,
    setActive(active: boolean) {
      this.isActive = active;
    },
  }).current;

// Adapter tests settle animations at an endpoint; native interpolation is not simulated.
export const interpolateColor = (
  value: number,
  input: number[],
  output: string[],
) => (value <= input[0] ? output[0] : output[output.length - 1]);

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
  // Same pure primitive as Easing.bezierFn, without its native type graph.
  bezierFn: Bezier,
  cubic: (value: number) => value,
  linear: (value: number) => value,
  in: <T,>(easing: T) => easing,
  inOut: <T,>(easing: T) => easing,
  out: <T,>(easing: T) => easing,
};

export const FadeInDown = layoutAnimationBuilder;

export class Keyframe {
  constructor(readonly definitions: Record<string, unknown>) {}
  duration(_duration: number) {
    return this;
  }
  reduceMotion(_motion: unknown) {
    return this;
  }
}

export const ReduceMotion = {
  Always: "always",
  Never: "never",
  System: "system",
};

const Animated = {
  // Resolve optional hosts only when used: some source fixtures mock View/Text only.
  get FlatList() {
    return ReactNative.FlatList;
  },
  get Image() {
    return ReactNative.Image;
  },
  get ScrollView() {
    return ReactNative.ScrollView;
  },
  get Text() {
    return ReactNative.Text;
  },
  View,
  createAnimatedComponent: <T,>(component: T) => component,
};

export default Animated;
