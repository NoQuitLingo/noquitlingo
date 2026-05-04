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
    Modal: createHostComponent("Modal"),
    View: createHostComponent("View"),
    Text: createHostComponent("Text"),
    TouchableOpacity: createHostComponent("TouchableOpacity"),
    StyleSheet: {
      absoluteFillObject: { position: "absolute" },
      create: (styles: unknown) => styles,
      hairlineWidth: 1,
    },
  };
});

vi.mock("lucide-react-native", () => ({
  Gauge: (props: unknown) => React.createElement("Gauge", props),
  Minus: (props: unknown) => React.createElement("Minus", props),
  Plus: (props: unknown) => React.createElement("Plus", props),
  Radio: (props: unknown) => React.createElement("Radio", props),
  X: (props: unknown) => React.createElement("X", props),
}));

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

import { PodcastPlayerAdjustmentModal } from "./PodcastPlayerAdjustmentModal";

const renderTree = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(element);
  });
  return tree;
};

const baseProps = {
  visible: true,
  playbackRateLabel: "1.0x",
  canDecreaseSpeed: true,
  canIncreaseSpeed: true,
  captionLookaheadLabel: "+4.0s",
  canDecreaseCaptionLookahead: true,
  canIncreaseCaptionLookahead: true,
  liveCaptionsOpen: true,
  liveCaptionStatus: "listening",
  onClose: vi.fn(),
  onDecreaseSpeed: vi.fn(),
  onIncreaseSpeed: vi.fn(),
  onDecreaseCaptionLookahead: vi.fn(),
  onIncreaseCaptionLookahead: vi.fn(),
  onStopLiveCaptions: vi.fn(),
};

describe("PodcastPlayerAdjustmentModal", () => {
  it("renders as an in-page overlay without a native Modal backdrop", () => {
    const tree = renderTree(
      <PodcastPlayerAdjustmentModal {...baseProps} mode="speed" />,
    );

    expect(tree.root.findAllByType("Modal")).toHaveLength(0);
    expect(
      tree.root.find(
        (instance) => instance.props.testID === "player-adjustment-overlay",
      ),
    ).toBeTruthy();
  });

  it("uses one stepper for playback speed without duplicate presets", () => {
    const onDecreaseSpeed = vi.fn();
    const onIncreaseSpeed = vi.fn();
    const tree = renderTree(
      <PodcastPlayerAdjustmentModal
        {...baseProps}
        mode="speed"
        onDecreaseSpeed={onDecreaseSpeed}
        onIncreaseSpeed={onIncreaseSpeed}
      />,
    );

    expect(tree.root.findAllByProps({ testID: "player-speed-option-1.25" })).toHaveLength(0);

    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "playback-speed-decrease")
        .props.onPress();
    });
    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "playback-speed-increase")
        .props.onPress();
    });

    expect(onDecreaseSpeed).toHaveBeenCalledTimes(1);
    expect(onIncreaseSpeed).toHaveBeenCalledTimes(1);
  });

  it("adjusts and stops Live CC from the bottom sheet", () => {
    const onIncreaseCaptionLookahead = vi.fn();
    const onStopLiveCaptions = vi.fn();
    const tree = renderTree(
      <PodcastPlayerAdjustmentModal
        {...baseProps}
        mode="caption-offset"
        onIncreaseCaptionLookahead={onIncreaseCaptionLookahead}
        onStopLiveCaptions={onStopLiveCaptions}
      />,
    );

    expect(
      tree.root.findAll(
        (instance) => instance.props.testID === "live-caption-status-pill",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      tree.root.findAll((instance) =>
        instance.children.includes("Captions late? Tap +. Early? Tap -."),
      ),
    ).toHaveLength(1);

    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "caption-offset-increase")
        .props.onPress();
    });
    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "live-caption-stop-button")
        .props.onPress();
    });

    expect(onIncreaseCaptionLookahead).toHaveBeenCalledTimes(1);
    expect(onStopLiveCaptions).toHaveBeenCalledTimes(1);
  });
});
