import type React from "react";

type ReactModule = typeof React;
type HostComponentProps = { children?: React.ReactNode } & Record<
  string,
  unknown
>;

export function createHostComponent(ReactModule: ReactModule, name: string) {
  const Component = ReactModule.forwardRef<unknown, HostComponentProps>(
    (props, ref) => {
      const { children, ...rest } = props;
      return ReactModule.createElement(
        name,
        { ...rest, ref },
        children as React.ReactNode,
      );
    },
  );
  Component.displayName = name;
  return Component;
}

export function createReactNativeMock(ReactModule: ReactModule) {
  const View = createHostComponent(ReactModule, "View");
  const Text = createHostComponent(ReactModule, "Text");
  const TextInput = createHostComponent(ReactModule, "TextInput");
  const Pressable = createHostComponent(ReactModule, "Pressable");
  const ScrollView = createHostComponent(ReactModule, "ScrollView");

  class AnimatedValue {
    value: number;

    constructor(value: number) {
      this.value = value;
    }

    setValue(value: number) {
      this.value = value;
    }

    interpolate(config: unknown) {
      return { type: "interpolation", config };
    }
  }

  return {
    ActivityIndicator: createHostComponent(ReactModule, "ActivityIndicator"),
    Animated: {
      View: createHostComponent(ReactModule, "Animated.View"),
      Value: AnimatedValue,
      parallel: () => ({
        start: (callback?: () => void) => callback?.(),
        stop: () => undefined,
      }),
      spring: () => ({ start: (callback?: () => void) => callback?.() }),
      timing: () => ({ start: (callback?: () => void) => callback?.() }),
    },
    Dimensions: {
      get: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
    },
    KeyboardAvoidingView: createHostComponent(ReactModule, "KeyboardAvoidingView"),
    Easing: {
      cubic: (value: number) => value,
      out: (easing: unknown) => easing,
    },
    Modal: createHostComponent(ReactModule, "Modal"),
    PanResponder: {
      create: () => ({ panHandlers: {} }),
    },
    Platform: {
      OS: "ios",
      select: (options: Record<string, unknown>) => options.ios ?? options.default,
    },
    Pressable,
    ScrollView,
    StyleSheet: {
      create: (styles: unknown) => styles,
      flatten: (style: unknown) => style,
    },
    Switch: createHostComponent(ReactModule, "Switch"),
    Text,
    TextInput,
    TouchableOpacity: createHostComponent(ReactModule, "TouchableOpacity"),
    View,
  };
}

export function createSafeAreaContextMock(ReactModule: ReactModule) {
  return {
    SafeAreaProvider: ({ children }: { children: React.ReactNode }) =>
      ReactModule.createElement(ReactModule.Fragment, null, children),
    SafeAreaView: createHostComponent(ReactModule, "SafeAreaView"),
    useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
  };
}
