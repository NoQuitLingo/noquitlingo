import type React from "react";

type ReactModule = typeof React;
type HostComponentProps = { children?: React.ReactNode } & Record<
  string,
  unknown
>;

type FlatListProps<ItemT> = {
  data?: readonly ItemT[] | null;
  renderItem?: (info: {
    item: ItemT;
    index: number;
    separators: {
      highlight: () => void;
      unhighlight: () => void;
      updateProps: () => void;
    };
  }) => React.ReactNode;
  keyExtractor?: (item: ItemT, index: number) => string;
  ListHeaderComponent?:
    React.ComponentType<unknown> | React.ReactElement | null;
  ListFooterComponent?:
    React.ComponentType<unknown> | React.ReactElement | null;
  ListEmptyComponent?: React.ComponentType<unknown> | React.ReactElement | null;
  ItemSeparatorComponent?:
    React.ComponentType<unknown> | React.ReactElement | null;
  children?: React.ReactNode;
} & Record<string, any>;

const windowMetrics = { width: 390, height: 844, scale: 3, fontScale: 1 };

const absoluteFillObject = {
  position: "absolute" as const,
  left: 0,
  right: 0,
  top: 0,
  bottom: 0,
};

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

function renderOptionalComponent(
  ReactModule: ReactModule,
  component:
    React.ComponentType<unknown> | React.ReactElement | null | undefined,
) {
  if (!component) {
    return null;
  }

  return typeof component === "function"
    ? ReactModule.createElement(component)
    : component;
}

function createFlatList(ReactModule: ReactModule) {
  const FlatList = ReactModule.forwardRef<unknown, FlatListProps<unknown>>(
    (props, ref) => {
      const {
        children,
        data,
        renderItem,
        keyExtractor,
        ListHeaderComponent,
        ListFooterComponent,
        ListEmptyComponent,
        ItemSeparatorComponent,
        ...rest
      } = props;
      const items = Array.from(data ?? []);
      const separators = {
        highlight: () => undefined,
        unhighlight: () => undefined,
        updateProps: () => undefined,
      };

      ReactModule.useImperativeHandle(ref, () => ({
        flashScrollIndicators: () => undefined,
        recordInteraction: () => undefined,
        scrollToEnd: () => undefined,
        scrollToIndex: () => undefined,
        scrollToItem: () => undefined,
        scrollToOffset: () => undefined,
      }));

      return ReactModule.createElement(
        "FlatList",
        { ...rest, ref },
        renderOptionalComponent(ReactModule, ListHeaderComponent),
        items.length === 0
          ? renderOptionalComponent(ReactModule, ListEmptyComponent)
          : items.map((item, index) =>
              ReactModule.createElement(
                ReactModule.Fragment,
                { key: keyExtractor?.(item, index) ?? index },
                renderItem?.({ item, index, separators }),
                index < items.length - 1
                  ? renderOptionalComponent(ReactModule, ItemSeparatorComponent)
                  : null,
              ),
            ),
        renderOptionalComponent(ReactModule, ListFooterComponent),
        children,
      );
    },
  );
  FlatList.displayName = "FlatList";
  return FlatList;
}

function createImage(ReactModule: ReactModule) {
  const Image = createHostComponent(ReactModule, "Image") as ReturnType<
    typeof createHostComponent
  > & {
    getSize: (
      uri: string,
      success?: (width: number, height: number) => void,
    ) => void;
    prefetch: () => Promise<boolean>;
    resolveAssetSource: (source: unknown) => unknown;
  };
  Image.getSize = (_uri, success) => success?.(0, 0);
  Image.prefetch = () => Promise.resolve(true);
  Image.resolveAssetSource = (source) => source;
  return Image;
}

function createEventSubscription() {
  return { remove: () => undefined };
}

function flattenStyle(style: unknown): unknown {
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.filter(Boolean).map(flattenStyle));
  }

  return style ?? {};
}

export function createReactNativeMock(ReactModule: ReactModule) {
  const View = createHostComponent(ReactModule, "View");
  const Text = createHostComponent(ReactModule, "Text");
  const TextInput = createHostComponent(ReactModule, "TextInput");
  const Pressable = createHostComponent(ReactModule, "Pressable");
  const ScrollView = createHostComponent(ReactModule, "ScrollView");
  const Image = createImage(ReactModule);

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
    AccessibilityInfo: {
      addEventListener: () => createEventSubscription(),
      isReduceMotionEnabled: () => Promise.resolve(false),
      isScreenReaderEnabled: () => Promise.resolve(false),
    },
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
    Alert: {
      alert: () => undefined,
      prompt: () => undefined,
    },
    AppState: {
      addEventListener: () => createEventSubscription(),
      currentState: "active",
    },
    Appearance: {
      addChangeListener: () => createEventSubscription(),
      getColorScheme: () => "light" as const,
      setColorScheme: () => undefined,
    },
    BackHandler: {
      addEventListener: () => createEventSubscription(),
      exitApp: () => undefined,
      removeEventListener: () => undefined,
    },
    Dimensions: {
      addEventListener: () => createEventSubscription(),
      get: () => windowMetrics,
      removeEventListener: () => undefined,
    },
    KeyboardAvoidingView: createHostComponent(
      ReactModule,
      "KeyboardAvoidingView",
    ),
    Easing: {
      cubic: (value: number) => value,
      out: (easing: unknown) => easing,
    },
    Modal: createHostComponent(ReactModule, "Modal"),
    FlatList: createFlatList(ReactModule),
    Image,
    I18nManager: {
      allowRTL: () => undefined,
      forceRTL: () => undefined,
      isRTL: false,
      swapLeftAndRightInRTL: () => undefined,
    },
    InteractionManager: {
      runAfterInteractions: (callback: () => void) => {
        callback();
        return { cancel: () => undefined };
      },
    },
    Keyboard: {
      addListener: () => createEventSubscription(),
      dismiss: () => undefined,
      scheduleLayoutAnimation: () => undefined,
    },
    Linking: {
      addEventListener: () => createEventSubscription(),
      canOpenURL: () => Promise.resolve(true),
      getInitialURL: () => Promise.resolve(null),
      openSettings: () => Promise.resolve(),
      openURL: () => Promise.resolve(),
      removeEventListener: () => undefined,
    },
    NativeEventEmitter: class NativeEventEmitter {
      addListener() {
        return createEventSubscription();
      }

      removeAllListeners() {
        return undefined;
      }

      removeSubscription() {
        return undefined;
      }
    },
    NativeModules: {},
    PanResponder: {
      create: (config: Record<string, unknown>) => ({
        panHandlers: {
          onStartShouldSetResponder: config.onStartShouldSetPanResponder,
          onMoveShouldSetResponder: config.onMoveShouldSetPanResponder,
          onResponderGrant: config.onPanResponderGrant,
          onResponderMove: config.onPanResponderMove,
          onResponderRelease: config.onPanResponderRelease,
          onResponderTerminate: config.onPanResponderTerminate,
        },
      }),
    },
    Platform: {
      OS: "ios",
      select: (options: Record<string, unknown>) =>
        options.ios ?? options.default,
    },
    Pressable,
    ScrollView,
    StyleSheet: {
      absoluteFill: absoluteFillObject,
      absoluteFillObject,
      compose: (style1: unknown, style2: unknown) =>
        style1 && style2 ? [style1, style2] : style1 || style2,
      create: (styles: unknown) => styles,
      flatten: flattenStyle,
      hairlineWidth: 1,
    },
    StatusBar: {
      setHidden: () => undefined,
    },
    Switch: createHostComponent(ReactModule, "Switch"),
    Text,
    TextInput,
    TouchableOpacity: createHostComponent(ReactModule, "TouchableOpacity"),
    useColorScheme: () => "light" as const,
    useWindowDimensions: () => windowMetrics,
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
