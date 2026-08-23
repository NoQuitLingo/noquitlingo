import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { AudiobookPlaybackControls } from "./AudiobookPlaybackControls";

jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);

jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    Pause: Icon,
    Play: Icon,
    SkipBack: Icon,
    SkipForward: Icon,
  };
});

describe("AudiobookPlaybackControls under Jest", () => {
  it("exposes seeking, playback, transcription, and skip controls", () => {
    const onSeek = jest.fn();
    const onSkipBy = jest.fn();
    const onTogglePlay = jest.fn();
    const onTranscribe = jest.fn();

    render(
      <AudiobookPlaybackControls
        durationMillis={120_000}
        isBuffering={false}
        isPlaying={false}
        isTranscribing={false}
        onSeek={onSeek}
        onSkipBy={onSkipBy}
        onTogglePlay={onTogglePlay}
        onTranscribe={onTranscribe}
        positionMillis={30_000}
      />,
    );

    expect(screen.getByLabelText("Seek audiobook")).toBeTruthy();
    expect(screen.getByText("30s")).toBeTruthy();
    expect(screen.getByText("120s")).toBeTruthy();

    fireEvent.press(screen.getByLabelText("Transcribe audiobook"));
    fireEvent.press(screen.getByLabelText("Skip back 10 seconds"));
    fireEvent.press(screen.getByLabelText("Play audiobook"));
    fireEvent.press(screen.getByLabelText("Skip forward 15 seconds"));

    expect(onTranscribe).toHaveBeenCalledTimes(1);
    expect(onSkipBy).toHaveBeenNthCalledWith(1, -10);
    expect(onSkipBy).toHaveBeenNthCalledWith(2, 15);
    expect(onTogglePlay).toHaveBeenCalledTimes(1);
    expect(onSeek).not.toHaveBeenCalled();
  });
});
