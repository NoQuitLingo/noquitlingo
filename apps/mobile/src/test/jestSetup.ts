import React from "react";

const mockLocalStorageData = new Map<string, string>();

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    clear: () => mockLocalStorageData.clear(),
    getItem: (key: string) => mockLocalStorageData.get(key) ?? null,
    removeItem: (key: string) => {
      mockLocalStorageData.delete(key);
    },
    setItem: (key: string, value: string) => {
      mockLocalStorageData.set(key, value);
    },
  },
});

(globalThis as typeof globalThis & { React?: typeof React }).React = React;

jest.doMock("@gorhom/bottom-sheet", () => {
  const React = require("react");

  const createHostComponent = (name) => {
    const Component = React.forwardRef((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  const BottomSheet = createHostComponent("BottomSheet");
  const BottomSheetBackdrop = createHostComponent("BottomSheetBackdrop");
  const BottomSheetScrollView = createHostComponent("BottomSheetScrollView");
  const BottomSheetView = createHostComponent("BottomSheetView");

  const BottomSheetModal = React.forwardRef(
    (
      {
        backdropComponent: BackdropComponent,
        children,
        handleComponent: HandleComponent,
        onDismiss,
        ...props
      },
      ref,
    ) => {
      React.useImperativeHandle(ref, () => ({
        close: () => onDismiss?.(),
        collapse: () => undefined,
        dismiss: () => onDismiss?.(),
        expand: () => undefined,
        forceClose: () => onDismiss?.(),
        present: () => undefined,
        snapToIndex: () => undefined,
        snapToPosition: () => undefined,
      }));

      return React.createElement(
        "BottomSheetModal",
        props,
        BackdropComponent
          ? React.createElement(BackdropComponent, {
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
        HandleComponent ? React.createElement(HandleComponent) : null,
        children,
      );
    },
  );
  BottomSheetModal.displayName = "BottomSheetModal";

  return {
    __esModule: true,
    default: BottomSheet,
    BottomSheetBackdrop,
    BottomSheetModal,
    BottomSheetScrollView,
    BottomSheetView,
  };
});

jest.mock("expo-image", () => ({
  Image: "ExpoImage",
}));

jest.mock("lucide-react-native", () => ({
  ArrowRight: () => null,
  Compass: () => null,
}));
