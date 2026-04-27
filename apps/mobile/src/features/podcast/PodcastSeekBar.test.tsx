import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  return {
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

import { PodcastSeekBar } from "./PodcastSeekBar";

const renderTree = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(element);
  });
  return tree;
};

describe("PodcastSeekBar", () => {
  it("commits the seek position from a horizontal drag", () => {
    const onSeek = vi.fn();
    const tree = renderTree(
      <PodcastSeekBar
        positionMillis={30_000}
        durationMillis={120_000}
        onSeek={onSeek}
      />,
    );

    const target = tree.root.find(
      (instance) => instance.props.testID === "podcast-seek-bar-touch-target",
    );

    act(() => {
      target.props.onLayout({ nativeEvent: { layout: { width: 200 } } });
    });

    expect(target.props.onStartShouldSetResponder()).toBe(true);

    act(() => {
      target.props.onResponderGrant({ nativeEvent: { locationX: 40 } });
      target.props.onResponderMove({ nativeEvent: { locationX: 150 } });
      target.props.onResponderRelease({ nativeEvent: { locationX: 150 } });
    });

    expect(onSeek).toHaveBeenCalledWith(90_000);
  });

  it("does not capture gestures when duration is unavailable", () => {
    const onSeek = vi.fn();
    const tree = renderTree(
      <PodcastSeekBar positionMillis={0} durationMillis={1} onSeek={onSeek} />,
    );

    const target = tree.root.find(
      (instance) => instance.props.testID === "podcast-seek-bar-touch-target",
    );

    act(() => {
      target.props.onLayout({ nativeEvent: { layout: { width: 200 } } });
      target.props.onResponderRelease({ nativeEvent: { locationX: 150 } });
    });

    expect(target.props.onStartShouldSetResponder()).toBe(false);
    expect(onSeek).not.toHaveBeenCalled();
  });
});
