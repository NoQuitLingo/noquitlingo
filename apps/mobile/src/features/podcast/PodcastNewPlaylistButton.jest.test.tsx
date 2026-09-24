import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { colorTokensByTheme, rgbaToken } from "../../styles/tokens";
import { MobileThemeScope } from "../../theme/MobileThemeScope";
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
  it.each(["light", "dark"] as const)(
    "renders a visible plus action and opens creation in %s theme",
    (theme) => {
      const onPress = jest.fn();
      const colors = colorTokensByTheme[theme];
      render(
        <MobileThemeScope theme={theme}>
          <PodcastNewPlaylistButton onPress={onPress} />
        </MobileThemeScope>,
      );

      const button = screen.getByLabelText("Create a new playlist");
      expect(StyleSheet.flatten(button.props.style)).toMatchObject({
        height: 36,
        width: 36,
        backgroundColor: rgbaToken(colors.surface.raisedRgb, 1),
        borderColor: colors.border.default,
        borderWidth: 1,
      });
      expect(screen.getByTestId("new-playlist-plus").props).toMatchObject({
        color: colors.text.primary,
        size: 20,
        strokeWidth: 1.8,
      });
      expect(screen.queryByText("New Playlist")).toBeNull();

      fireEvent.press(button);
      expect(onPress).toHaveBeenCalledTimes(1);
    },
  );
});
