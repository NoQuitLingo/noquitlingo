import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { PodcastTranscriptActionButton } from "./PodcastTranscriptActionButton";
import { getPodcastTranscriptAction } from "./transcriptionAction";

jest.mock("lucide-react-native", () => ({
  BookOpen: () => null,
  BookOpenCheck: () => null,
}));

describe("PodcastTranscriptActionButton", () => {
  it.each([
    ["none", "Generate for Intensive Listening", "AI", false],
    ["pending", "Generating transcript", "Working", true],
    ["failed", "Retry generation", null, false],
    ["completed", "Open Intensive Listening", null, false],
  ])(
    "presents the %s transcript state",
    (status, description, stateLabel, disabled) => {
      render(
        <PodcastTranscriptActionButton
          action={getPodcastTranscriptAction(status)}
          onPress={jest.fn()}
        />,
      );

      const accessibilityLabel = `Transcript: ${description}${
        stateLabel ? `. ${stateLabel}` : ""
      }`;
      const action = screen.getByRole("button", { name: accessibilityLabel });
      expect(screen.getByText("Transcript")).toBeTruthy();
      if (stateLabel) {
        expect(screen.getByText(stateLabel)).toBeTruthy();
      } else {
        expect(screen.queryByText(/^(Ready|Retry)$/)).toBeNull();
      }
      expect(action.props.accessibilityState).toEqual({
        disabled,
        busy: disabled,
      });
    },
  );

  it("runs the provided handler for an enabled transcript action", () => {
    const onPress = jest.fn();
    render(
      <PodcastTranscriptActionButton
        action={getPodcastTranscriptAction("failed")}
        onPress={onPress}
      />,
    );

    fireEvent.press(
      screen.getByRole("button", {
        name: "Transcript: Retry generation",
      }),
    );

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("disables the transcript action while startup is in progress", () => {
    const onPress = jest.fn();
    render(
      <PodcastTranscriptActionButton
        action={getPodcastTranscriptAction("none")}
        isStarting
        onPress={onPress}
      />,
    );
    const action = screen.getByRole("button", {
      name: "Transcript: Generate for Intensive Listening. AI",
    });

    expect(action.props.accessibilityState).toEqual({
      disabled: true,
      busy: true,
    });
    fireEvent.press(action);
    expect(onPress).not.toHaveBeenCalled();
  });
});
