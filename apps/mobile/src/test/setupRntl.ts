import Module from "node:module";
import React from "react";
import { afterEach, vi } from "vitest";

import {
  createReactNativeMock,
  createSafeAreaContextMock,
} from "./reactNativeTestingMocks";

vi.mock("@gorhom/bottom-sheet", async () => {
  const ReactModule = (await import("react")).default;

  type HostComponentProps = { children?: React.ReactNode } & Record<
    string,
    unknown
  >;

  const createHostComponent = (name: string) => {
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
  };

  type BottomSheetModalMockProps = Record<string, unknown> & {
    backdropComponent?: React.ComponentType<Record<string, unknown>>;
    children?: React.ReactNode;
    handleComponent?: React.ComponentType<Record<string, unknown>>;
    onDismiss?: () => void;
  };

  const BottomSheetModal = ReactModule.forwardRef<unknown, BottomSheetModalMockProps>(
    (props, ref) => {
      const {
        backdropComponent: BackdropComponent,
        children,
        handleComponent: HandleComponent,
        onDismiss,
        ...rest
      } = props;

      const dismiss = typeof onDismiss === "function" ? onDismiss : undefined;
      const Backdrop = BackdropComponent as
        | React.ComponentType<Record<string, unknown>>
        | undefined;
      const Handle = HandleComponent as React.ComponentType | undefined;

      ReactModule.useImperativeHandle(ref, () => ({
        close: () => dismiss?.(),
        collapse: () => undefined,
        dismiss: () => dismiss?.(),
        expand: () => undefined,
        forceClose: () => dismiss?.(),
        present: () => undefined,
        snapToIndex: () => undefined,
        snapToPosition: () => undefined,
      }));

      return ReactModule.createElement(
        "BottomSheetModal",
        { ...rest, onDismiss: dismiss, ref },
        Backdrop
          ? ReactModule.createElement(Backdrop, {
              animatedIndex: { value: 0 },
              animatedPosition: { value: 0 },
              style: {
                bottom: 0,
                left: 0,
                position: "absolute",
                right: 0,
                top: 0,
              },
            })
          : null,
        Handle ? ReactModule.createElement(Handle) : null,
        children as React.ReactNode,
      );
    },
  );
  BottomSheetModal.displayName = "BottomSheetModal";

  return {
    __esModule: true,
    default: createHostComponent("BottomSheet"),
    BottomSheetBackdrop: createHostComponent("BottomSheetBackdrop"),
    BottomSheetModal,
    BottomSheetModalProvider: createHostComponent("BottomSheetModalProvider"),
    BottomSheetScrollView: createHostComponent("ScrollView"),
    BottomSheetView: createHostComponent("View"),
  };
});

type CommonJsModuleLoader = (
  request: string,
  parent: unknown,
  isMain: boolean,
) => unknown;

type ModuleWithLoader = typeof Module & {
  _load: CommonJsModuleLoader;
};

const patchKey = Symbol.for("lumoralingo.mobile.rntlModuleLoaderPatch");
const globalWithPatch = globalThis as typeof globalThis & {
  [patchKey]?: true;
};

if (!globalWithPatch[patchKey]) {
  const reactNativeMock = createReactNativeMock(React);
  const safeAreaContextMock = createSafeAreaContextMock(React);
  // expo-image pulls in react-native NativeEventEmitter + __DEV__ from the
  // native runtime at import time, neither of which exists in vitest. Stub it
  // out for any RNTL test that transitively imports a component using
  // expo-image (NavCards, SourceShelfGrid, podcast artwork, comic screens).
  type ExpoImageMockProps = { children?: React.ReactNode } & Record<
    string,
    unknown
  >;
  const expoImageMock = {
    Image: React.forwardRef<unknown, ExpoImageMockProps>((props, ref) =>
      React.createElement(
        "ExpoImage",
        { ...props, ref },
        props.children as React.ReactNode,
      ),
    ),
  };
  const moduleWithLoader = Module as ModuleWithLoader;
  const originalLoad = moduleWithLoader._load;

  moduleWithLoader._load = function patchedRntlModuleLoad(
    this: unknown,
    request: string,
    parent: unknown,
    isMain: boolean,
  ) {
    if (request === "react-native") {
      return reactNativeMock;
    }
    if (request === "react-native-safe-area-context") {
      return safeAreaContextMock;
    }
    if (request === "expo-image") {
      return expoImageMock;
    }

    return originalLoad.apply(this, [request, parent, isMain]);
  };

  globalWithPatch[patchKey] = true;
}

afterEach(async () => {
  const { cleanup } = await import("@testing-library/react-native/pure");
  cleanup();
});
