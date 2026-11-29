import {
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { ActivityIndicator, StyleSheet } from "react-native";

import { colorTokensByTheme } from "../../styles/tokens";
import { MobileThemeScope } from "../../theme/MobileThemeScope";
import {
  PodcastMarkButton,
  UnifiedPlayerPlayButton,
} from "./UnifiedPlayerPrimaryControls";

jest.mock("lucide-react-native", () => {
  const { Text } = jest.requireActual("react-native");
  const icon =
    (name: string) =>
    ({ color, testID }: { color: string; testID?: string }) => (
      <Text testID={testID} style={{ color }}>
        {name}
      </Text>
    );
  return { Flag: icon("Flag"), Pause: icon("Pause"), Play: icon("Play") };
});

function luminance(hex: string) {
  const channels = [1, 3, 5].map((index) => {
    const value = parseInt(hex.slice(index, index + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function expectLegible(foreground: string, background: string) {
  const high = Math.max(luminance(foreground), luminance(background));
  const low = Math.min(luminance(foreground), luminance(background));
  expect((high + 0.05) / (low + 0.05)).toBeGreaterThanOrEqual(3);
}

it.each(["light", "dark"] as const)(
  "keeps the Mark icon legible in %s theme",
  (theme) => {
    const onPress = jest.fn();
    render(
      <MobileThemeScope theme={theme}>
        <PodcastMarkButton onPress={onPress} />
      </MobileThemeScope>,
    );
    const button = screen.getByRole("button", { name: "Mark unclear" });
    const background = StyleSheet.flatten(button.props.style)
      .backgroundColor as string;
    const foreground = StyleSheet.flatten(
      screen.getByTestId("podcast-mark-icon").props.style,
    ).color as string;
    expectLegible(foreground, background);
    expect(foreground).toBe(colorTokensByTheme[theme].action.primaryFg);
    expect(StyleSheet.flatten(screen.getByText("Mark").props.style).color).toBe(
      foreground,
    );
    fireEvent(button, "pressIn");
    expect(button).toHaveStyle({
      backgroundColor: colorTokensByTheme[theme].action.primaryBgPressed,
    });
    fireEvent(button, "pressOut");
    expect(button).toHaveStyle({ backgroundColor: background });
    fireEvent.press(button);
    expect(onPress).toHaveBeenCalledTimes(1);
  },
);

it.each(["light", "dark"] as const)(
  "keeps Play, Pause and the busy indicator legible in %s theme",
  (theme) => {
    const onPress = jest.fn();
    const control = (isPlaying: boolean, isBusy = false) => (
      <MobileThemeScope theme={theme}>
        <UnifiedPlayerPlayButton
          isPlaying={isPlaying}
          isBusy={isBusy}
          disabled={isBusy}
          onPress={onPress}
        />
      </MobileThemeScope>
    );
    const { rerender } = render(control(false));
    for (const isPlaying of [false, true]) {
      rerender(control(isPlaying));
      const button = screen.getByRole("button", {
        name: isPlaying ? "Pause audio" : "Play audio",
      });
      const background = StyleSheet.flatten(button.props.style)
        .backgroundColor as string;
      const icon = within(button).getByText(isPlaying ? "Pause" : "Play");
      const foreground = StyleSheet.flatten(icon.props.style).color as string;
      expectLegible(foreground, background);
      expect(foreground).toBe(colorTokensByTheme[theme].action.primaryFg);
      fireEvent.press(button);
    }
    expect(onPress).toHaveBeenCalledTimes(2);
    onPress.mockClear();
    rerender(control(false, true));
    const button = screen.getByRole("button", { name: "Play audio" });
    const background = StyleSheet.flatten(button.props.style)
      .backgroundColor as string;
    const foreground = within(button).UNSAFE_getByType(ActivityIndicator).props
      .color as string;
    expectLegible(foreground, background);
    expect(foreground).toBe(colorTokensByTheme[theme].action.primaryFg);
    expect(button.props.accessibilityState).toMatchObject({
      disabled: true,
      busy: true,
    });
    fireEvent.press(button);
    expect(onPress).not.toHaveBeenCalled();
  },
);
