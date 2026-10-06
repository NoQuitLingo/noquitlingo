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
  const CustomWrapper = options?.wrapper;
  const Providers = ({ children }: { children: React.ReactNode }) => (
    <SafeAreaProvider initialMetrics={initialSafeAreaMetrics}>
      {CustomWrapper ? <CustomWrapper>{children}</CustomWrapper> : children}
    </SafeAreaProvider>
  );
  // Keep providers around the rendered subject across rerender(). Wrapping the
  // initial element directly silently replaces the root and remounts owners.
  return render(element, { ...options, wrapper: Providers });
}

export function setupUser() {
  return userEvent.setup();
}
