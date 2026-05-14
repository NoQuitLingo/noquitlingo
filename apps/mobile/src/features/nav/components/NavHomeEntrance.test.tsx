import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, describe, expect, it, vi } from "vitest";
import { Text } from "react-native";

vi.stubGlobal("React", React);

const timingCalls: unknown[] = [];
const parallelStarts: unknown[] = [];

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  class AnimatedValue {
    constructor(public value: number) {}

    setValue(value: number) {
      this.value = value;
    }
  }

  return {
    Animated: {
      View: createHostComponent("Animated.View"),
      Value: AnimatedValue,
      timing: (value: AnimatedValue, config: unknown) => {
        timingCalls.push({ value, config });
        return { start: vi.fn(), stop: vi.fn() };
      },
      parallel: (animations: unknown[]) => ({
        start: () => parallelStarts.push(animations),
        stop: vi.fn(),
      }),
    },
    Easing: {
      cubic: "cubic",
      out: (easing: unknown) => ({ type: "out", easing }),
    },
    StyleSheet: { create: (styles: unknown) => styles },
    Text: createHostComponent("Text"),
    View: createHostComponent("View"),
  };
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const originalConsoleError = console.error;
const consoleErrorSpy = vi
  .spyOn(console, "error")
  .mockImplementation((...args: Parameters<typeof console.error>) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("react-test-renderer is deprecated")
    ) {
      return;
    }
    originalConsoleError(...args);
  });

afterAll(() => {
  consoleErrorSpy.mockRestore();
});

import { NavHomeEntrance } from "./NavHomeEntrance";

const renderTree = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(element);
  });
  return tree;
};

describe("NavHomeEntrance", () => {
  it("animates home content in with native opacity and vertical motion", () => {
    const tree = renderTree(
      <NavHomeEntrance index={2}>
        <Text>Continue Learning</Text>
      </NavHomeEntrance>,
    );
    const animatedView = tree.root.findByType("Animated.View");
    const style = animatedView.props.style as Array<Record<string, unknown>>;

    expect(JSON.stringify(tree.toJSON())).toContain("Continue Learning");
    expect(JSON.stringify(style)).toContain("translateY");
    expect(timingCalls).toHaveLength(2);
    expect(
      timingCalls.every((call) =>
        JSON.stringify(call).includes('"useNativeDriver":true'),
      ),
    ).toBe(true);
    expect(
      timingCalls.every((call) => JSON.stringify(call).includes('"delay":120')),
    ).toBe(true);
    expect(parallelStarts).toHaveLength(1);
  });
});
