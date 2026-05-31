import React from "react";
import { act, render } from "@testing-library/react-native/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";

const navBackState = vi.hoisted(() => ({
  focusCallbacks: [] as Array<() => void | (() => void)>,
  backPressHandler: null as null | (() => boolean),
  remove: vi.fn(),
  addEventListener: vi.fn((eventName: string, handler: () => boolean) => {
    navBackState.backPressHandler = handler;
    return {
      remove: navBackState.remove,
    };
  }),
}));

vi.mock("expo-router", () => ({
  useFocusEffect: (callback: () => void | (() => void)) => {
    navBackState.focusCallbacks.push(callback);
  },
}));

vi.mock("react-native", () => ({
  BackHandler: {
    addEventListener: navBackState.addEventListener,
  },
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

import { useNavBackHandler } from "./useNavBackHandler";

describe("useNavBackHandler", () => {
  beforeEach(() => {
    navBackState.focusCallbacks = [];
    navBackState.backPressHandler = null;
    navBackState.remove.mockReset();
    navBackState.addEventListener.mockClear();
  });

  it("consumes hardware back presses for nested dashboard views", () => {
    const onBack = vi.fn();

    function Harness() {
      useNavBackHandler({
        enabled: true,
        onBack,
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    expect(navBackState.focusCallbacks).toHaveLength(1);

    let cleanup: (() => void) | undefined;
    act(() => {
      const maybeCleanup = navBackState.focusCallbacks[0]?.();
      cleanup = typeof maybeCleanup === "function" ? maybeCleanup : undefined;
    });

    expect(navBackState.addEventListener).toHaveBeenCalledWith(
      "hardwareBackPress",
      expect.any(Function),
    );

    let consumed = false;
    act(() => {
      consumed = navBackState.backPressHandler?.() ?? false;
    });

    expect(consumed).toBe(true);
    expect(onBack).toHaveBeenCalledTimes(1);

    act(() => {
      cleanup?.();
    });

    expect(navBackState.remove).toHaveBeenCalledTimes(1);
  });

  it("skips hardware back handling while the dashboard home is active", () => {
    const onBack = vi.fn();

    function Harness() {
      useNavBackHandler({
        enabled: false,
        onBack,
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    act(() => {
      navBackState.focusCallbacks[0]?.();
    });

    expect(navBackState.addEventListener).not.toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();
  });
});
