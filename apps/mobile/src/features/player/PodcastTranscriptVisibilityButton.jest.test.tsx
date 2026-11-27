import React from "react";
import { StyleSheet } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { PodcastTranscriptVisibilityButton } from "./PodcastTranscriptVisibilityButton";

jest.mock("lucide-react-native", () => ({
  Eye: () => null,
  EyeOff: () => null,
}));

describe("PodcastTranscriptVisibilityButton", () => {
  it("shows the next transcript action in one compact button", () => {
    const onChange = jest.fn();
    const { rerender } = render(
      <PodcastTranscriptVisibilityButton value="mask" onChange={onChange} />,
    );

    const showButton = screen.getByRole("button", {
      name: "Show transcript",
    });
    expect(screen.getByText("Show")).toBeTruthy();
    expect(screen.queryByText("Show transcript")).toBeNull();
    expect(StyleSheet.flatten(showButton.props.style)).toMatchObject({
      minHeight: 44,
      alignSelf: "stretch",
    });

    fireEvent.press(showButton);
    expect(onChange).toHaveBeenLastCalledWith("show");

    rerender(
      <PodcastTranscriptVisibilityButton value="show" onChange={onChange} />,
    );

    const maskButton = screen.getByRole("button", {
      name: "Mask transcript",
    });
    expect(screen.getByText("Mask")).toBeTruthy();
    expect(screen.queryByText("Mask transcript")).toBeNull();

    fireEvent.press(maskButton);
    expect(onChange).toHaveBeenLastCalledWith("mask");
  });
});
