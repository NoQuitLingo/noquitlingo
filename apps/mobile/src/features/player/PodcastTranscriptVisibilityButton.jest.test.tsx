import React from "react";
import {
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";

import { PodcastTranscriptVisibilityButton } from "./PodcastTranscriptVisibilityButton";

jest.mock("lucide-react-native", () => {
  const { View } = jest.requireActual("react-native");
  return {
    Eye: () => <View testID="transcript-eye" />,
    EyeOff: () => <View testID="transcript-eye-off" />,
  };
});

describe("PodcastTranscriptVisibilityButton", () => {
  it("shows the next transcript action in one compact icon button", () => {
    const onChange = jest.fn();
    const { rerender } = render(
      <PodcastTranscriptVisibilityButton value="mask" onChange={onChange} />,
    );

    const showButton = screen.getByRole("button", {
      name: "Show transcript",
    });
    expect(within(showButton).getByTestId("transcript-eye")).toBeVisible();
    expect(screen.queryByText(/^Show(?: transcript)?$/)).toBeNull();
    expect(showButton).toHaveStyle({ minHeight: 44, minWidth: 44 });

    fireEvent.press(showButton);
    expect(onChange).toHaveBeenLastCalledWith("show");

    rerender(
      <PodcastTranscriptVisibilityButton value="show" onChange={onChange} />,
    );

    const maskButton = screen.getByRole("button", {
      name: "Mask transcript",
    });
    expect(within(maskButton).getByTestId("transcript-eye-off")).toBeVisible();
    expect(screen.queryByText(/^Mask(?: transcript)?$/)).toBeNull();

    fireEvent.press(maskButton);
    expect(onChange).toHaveBeenLastCalledWith("mask");
  });
});
