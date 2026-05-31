import React from "react";
import { act, render } from "@testing-library/react-native/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";

const focusEffects = vi.hoisted(() => ({
  callbacks: [] as Array<() => void>,
}));

vi.mock("expo-router", () => ({
  useFocusEffect: (callback: () => void) => {
    focusEffects.callbacks.push(callback);
  },
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

import { useRefreshDashboardOnFocus } from "./useRefreshDashboardOnFocus";

describe("useRefreshDashboardOnFocus", () => {
  beforeEach(() => {
    focusEffects.callbacks = [];
  });

  it("skips the initial focus and refreshes dashboard on later focus events", () => {
    const refetch = vi.fn();

    function Harness() {
      useRefreshDashboardOnFocus({
        enabled: true,
        refetch,
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    expect(focusEffects.callbacks).toHaveLength(1);

    act(() => {
      focusEffects.callbacks[0]?.();
    });
    expect(refetch).not.toHaveBeenCalled();

    act(() => {
      focusEffects.callbacks[0]?.();
    });
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("does not refresh while disabled", () => {
    const refetch = vi.fn();

    function Harness() {
      useRefreshDashboardOnFocus({
        enabled: false,
        refetch,
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    act(() => {
      focusEffects.callbacks[0]?.();
      focusEffects.callbacks[0]?.();
    });

    expect(refetch).not.toHaveBeenCalled();
  });

  it("runs the optional focus callback on every enabled focus", () => {
    const refetch = vi.fn();
    const onFocus = vi.fn();

    function Harness() {
      useRefreshDashboardOnFocus({
        enabled: true,
        refetch,
        onFocus,
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    act(() => {
      focusEffects.callbacks[0]?.();
      focusEffects.callbacks[0]?.();
    });

    expect(onFocus).toHaveBeenCalledTimes(2);
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
