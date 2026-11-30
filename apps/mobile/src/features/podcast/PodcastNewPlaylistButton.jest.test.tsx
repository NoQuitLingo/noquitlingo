import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { colorTokensByTheme } from "../../styles/tokens";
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
    "renders a borderless plus action and opens creation in %s theme",
    (theme) => {
      const onPress = jest.fn();
      const colors = colorTokensByTheme[theme];
      render(
        <MobileThemeScope theme={theme}>
          <PodcastNewPlaylistButton onPress={onPress} />
        </MobileThemeScope>,
      );

      const button = screen.getByRole("button", {
        name: "Create a new playlist",
      });
      const buttonStyle = StyleSheet.flatten(button.props.style);
      expect(buttonStyle).toMatchObject({ height: 36, width: 36 });
      expect(buttonStyle.backgroundColor ?? "transparent").toBe("transparent");
      expect(buttonStyle.borderWidth ?? 0).toBe(0);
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
