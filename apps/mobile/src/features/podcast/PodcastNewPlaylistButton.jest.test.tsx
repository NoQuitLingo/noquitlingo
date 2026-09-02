import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { colorTokensByTheme } from "../../styles/tokens";
import { PodcastNewPlaylistButton } from "./PodcastNewPlaylistButton";

jest.mock("lucide-react-native", () => {
  const ReactRuntime = require("react");
  const { View } = require("react-native");
  return {
    Plus: (props: object) =>
      ReactRuntime.createElement(View, {
        ...props,
        testID: "new-playlist-plus",
      }),
  };
});

describe("PodcastNewPlaylistButton", () => {
  it("renders a plus-only action and opens playlist creation", () => {
    const onPress = jest.fn();
    render(<PodcastNewPlaylistButton onPress={onPress} />);

    const button = screen.getByLabelText("Create a new playlist");
    expect(StyleSheet.flatten(button.props.style)).toMatchObject({
      height: 36,
      marginRight: 8,
      width: 34,
    });
    expect(
      StyleSheet.flatten(button.props.style).backgroundColor,
    ).toBeUndefined();
    expect(StyleSheet.flatten(button.props.style).borderColor).toBeUndefined();
    expect(screen.getByTestId("new-playlist-plus").props).toMatchObject({
      color: colorTokensByTheme.light.action.secondaryBg,
      size: 20,
      strokeWidth: 1.8,
    });
    expect(screen.queryByText("New Playlist")).toBeNull();

    fireEvent.press(button);
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
