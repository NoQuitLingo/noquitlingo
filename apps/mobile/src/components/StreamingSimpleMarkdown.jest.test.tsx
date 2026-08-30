import React from "react";
import { render, screen } from "@testing-library/react-native";
import { FadeIn, ReduceMotion } from "react-native-reanimated";

import { motionTokens } from "../styles/tokens";
import { StreamingSimpleMarkdown } from "./StreamingSimpleMarkdown";

describe("StreamingSimpleMarkdown", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("uses the shared native motion contract for complete stream words", () => {
    const durationSpy = jest.spyOn(FadeIn, "duration");
    const delaySpy = jest.spyOn(FadeIn, "delay");
    const reduceMotionSpy = jest.spyOn(FadeIn, "reduceMotion");

    render(
      <StreamingSimpleMarkdown isStreaming revealKey="answer-1">
        {"One two "}
      </StreamingSimpleMarkdown>,
    );

    expect(screen.getByText("One ")).toBeTruthy();
    expect(screen.getByText("two ")).toBeTruthy();
    expect(screen.getAllByTestId("streaming-word-reveal")).toHaveLength(2);
    expect(durationSpy).toHaveBeenCalledWith(motionTokens.duration.standard);
    expect(delaySpy).toHaveBeenCalledWith(0);
    expect(delaySpy).toHaveBeenCalledWith(motionTokens.stagger.streamWord);
    expect(reduceMotionSpy).toHaveBeenCalledWith(ReduceMotion.System);
  });

  it("withholds a partial word and releases it when streaming completes", () => {
    const { rerender } = render(
      <StreamingSimpleMarkdown isStreaming revealKey="answer-2">
        Partial
      </StreamingSimpleMarkdown>,
    );

    expect(screen.queryByText("Partial")).toBeNull();

    rerender(
      <StreamingSimpleMarkdown isStreaming={false} revealKey="answer-2">
        Partial
      </StreamingSimpleMarkdown>,
    );
    expect(screen.getByText("Partial")).toBeTruthy();
    expect(screen.getByTestId("streaming-word-reveal")).toBeTruthy();
  });

  it("keeps prior reveal nodes mounted when another word arrives", () => {
    const durationSpy = jest.spyOn(FadeIn, "duration");
    const { rerender } = render(
      <StreamingSimpleMarkdown isStreaming revealKey="answer-3">
        {"First "}
      </StreamingSimpleMarkdown>,
    );
    expect(durationSpy).toHaveBeenCalledTimes(1);
    durationSpy.mockClear();

    rerender(
      <StreamingSimpleMarkdown isStreaming revealKey="answer-3">
        {"First second "}
      </StreamingSimpleMarkdown>,
    );

    expect(screen.getByText("First ")).toBeTruthy();
    expect(screen.getByText("second ")).toBeTruthy();
    expect(screen.getAllByTestId("streaming-word-reveal")).toHaveLength(2);
    expect(durationSpy).toHaveBeenCalledTimes(1);
  });
});
