import { createRef } from "react";
import { StyleSheet, Text, View } from "react-native";
import { fireEvent, screen, within } from "@testing-library/react-native";
import { renderWithProviders } from "../../test/renderWithProviders";
import {
  PodcastArtworkTitleStage,
  PodcastListenBody,
} from "./PodcastListenLayout";

it("measures the image face, not the full player's decorative frame", () => {
  const artworkRef = createRef<View>();
  renderWithProviders(
    <PodcastArtworkTitleStage
      artwork={<View />}
      artworkRef={artworkRef}
      title="Current episode"
      subtitle="Podcast episode"
    />,
  );

  expect(
    StyleSheet.flatten(screen.getByTestId("normal-player-artwork").props.style),
  ).toMatchObject({ borderRadius: 20, borderWidth: 1 });
  expect(
    StyleSheet.flatten(
      screen.getByTestId("normal-player-artwork-face").props.style,
    ),
  ).toMatchObject({ flex: 1, borderRadius: 19, overflow: "hidden" });
  expect(artworkRef.current?.props.testID).toBe("normal-player-artwork-face");
  expect(screen.getByText("Podcast episode")).toBeTruthy();
});

it("fits the cover around wrapped text without making playback controls scroll", () => {
  const title = "The very long episode title displayed on a compact phone";
  renderWithProviders(
    <PodcastListenBody
      pinPlayback
      stage={(artworkHeightBudget) => (
        <PodcastArtworkTitleStage
          artwork={<View />}
          artworkViewport={{ width: 360, height: 804 }}
          artworkHeightBudget={artworkHeightBudget}
          title={title}
        />
      )}
      actions={<Text>Speed</Text>}
      progress={<Text>Playback progress</Text>}
      transport={<Text>Pause</Text>}
    />,
  );

  const scroll = screen.getByTestId("normal-player-stage-scroll");
  const footer = within(screen.getByTestId("normal-player-footer"));
  const titleText = within(scroll).getByText(title);
  fireEvent(scroll, "layout", { nativeEvent: { layout: { height: 315 } } });
  fireEvent(titleText, "layout", { nativeEvent: { layout: { height: 84 } } });
  expect(
    StyleSheet.flatten(screen.getByTestId("normal-player-artwork").props.style),
  ).toMatchObject({ width: 163, height: 163 });

  expect(footer.getByText("Playback progress")).toBeTruthy();
  expect(footer.getByText("Pause")).toBeTruthy();
  expect(within(scroll).queryByText("Pause")).toBeNull();
});
