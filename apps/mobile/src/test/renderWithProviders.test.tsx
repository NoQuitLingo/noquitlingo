import React, { useEffect } from "react";
import { Text } from "react-native";
import { afterEach, expect, it, vi } from "vitest";
import { cleanupAsync, screen } from "@testing-library/react-native/pure";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { renderWithProviders } from "./renderWithProviders";

afterEach(cleanupAsync);
it("rerenders the subject without remounting its owner or dropping providers", () => {
  const mounted = vi.fn(),
    disposed = vi.fn();
  function Subject({ label }: { label: string }) {
    const insets = useSafeAreaInsets();
    useEffect(() => {
      mounted();
      return disposed;
    }, []);
    return <Text>{`${label}:${insets.top}`}</Text>;
  }
  const view = renderWithProviders(<Subject label="first" />);
  view.rerender(<Subject label="second" />);
  expect(screen.getByText("second:24")).toBeTruthy();
  expect(mounted).toHaveBeenCalledOnce();
  expect(disposed).not.toHaveBeenCalled();
  view.unmount();
  expect(disposed).toHaveBeenCalledOnce();
});
