import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { PodcastPlayerAdjustmentModal } from "./PodcastPlayerAdjustmentModal";

jest.mock("lucide-react-native", () => ({
  Gauge: "Gauge",
  Minus: "Minus",
  Plus: "Plus",
  Radio: "Radio",
  X: "X",
}));

type ModalProps = React.ComponentProps<typeof PodcastPlayerAdjustmentModal>;

const makeProps = (overrides: Partial<ModalProps> = {}): ModalProps => ({
  visible: true,
  mode: "speed",
  playbackRateLabel: "1.0x",
  canDecreaseSpeed: true,
  canIncreaseSpeed: true,
  captionLookaheadLabel: "+4.0s",
  canDecreaseCaptionLookahead: true,
  canIncreaseCaptionLookahead: true,
  liveCaptionsOpen: true,
  liveCaptionStatus: "listening",
  onClose: jest.fn(),
  onDecreaseSpeed: jest.fn(),
  onIncreaseSpeed: jest.fn(),
  onDecreaseCaptionLookahead: jest.fn(),
  onIncreaseCaptionLookahead: jest.fn(),
  onStopLiveCaptions: jest.fn(),
  ...overrides,
});

describe("PodcastPlayerAdjustmentModal under Jest", () => {
  it("renders as an in-page speed overlay with one compact stepper", () => {
    const onDecreaseSpeed = jest.fn();
    const onIncreaseSpeed = jest.fn();

    render(
      <PodcastPlayerAdjustmentModal
        {...makeProps({ onDecreaseSpeed, onIncreaseSpeed })}
      />,
    );

    expect(screen.getByTestId("player-adjustment-overlay")).toBeTruthy();
    expect(screen.getByText("Playback speed")).toBeTruthy();
    expect(screen.getByText("1.0x")).toBeTruthy();
    expect(screen.queryByTestId("player-speed-option-1.25")).toBeNull();

    fireEvent.press(screen.getByTestId("playback-speed-decrease"));
    fireEvent.press(screen.getByTestId("playback-speed-increase"));

    expect(onDecreaseSpeed).toHaveBeenCalledTimes(1);
    expect(onIncreaseSpeed).toHaveBeenCalledTimes(1);
  });

  it("adjusts and stops Live CC from the timing sheet", () => {
    const onIncreaseCaptionLookahead = jest.fn();
    const onStopLiveCaptions = jest.fn();

    render(
      <PodcastPlayerAdjustmentModal
        {...makeProps({
          mode: "caption-offset",
          onIncreaseCaptionLookahead,
          onStopLiveCaptions,
        })}
      />,
    );

    expect(screen.getByText("Live CC timing")).toBeTruthy();
    expect(screen.getByText("Current lead: +4.0s")).toBeTruthy();
    expect(screen.getByText("Listening")).toBeTruthy();
    expect(screen.getByText("Captions late? Tap +. Early? Tap -.")).toBeTruthy();

    fireEvent.press(screen.getByTestId("caption-offset-increase"));
    fireEvent.press(screen.getByTestId("live-caption-stop-button"));

    expect(onIncreaseCaptionLookahead).toHaveBeenCalledTimes(1);
    expect(onStopLiveCaptions).toHaveBeenCalledTimes(1);
  });

  it("does not mount the adjustment overlay when hidden", () => {
    render(<PodcastPlayerAdjustmentModal {...makeProps({ visible: false })} />);

    expect(screen.queryByTestId("player-adjustment-overlay")).toBeNull();
  });
});
