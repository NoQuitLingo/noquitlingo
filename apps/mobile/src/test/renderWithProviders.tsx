import React from "react";
import {
  render,
  userEvent,
  type RenderOptions,
} from "@testing-library/react-native/pure";
import { SafeAreaProvider } from "react-native-safe-area-context";

const initialSafeAreaMetrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 24, right: 0, bottom: 24, left: 0 },
};

export function renderWithProviders(
  element: React.ReactElement,
  options?: RenderOptions,
) {
  return render(
    <SafeAreaProvider initialMetrics={initialSafeAreaMetrics}>
      {element}
    </SafeAreaProvider>,
    options,
  );
}

export function setupUser() {
  return userEvent.setup();
}
