import { createRef } from "react";
import { StyleSheet, View } from "react-native";
import { screen } from "@testing-library/react-native";
import { renderWithProviders } from "../../test/renderWithProviders";
import { PodcastArtworkTitleStage } from "./PodcastListenLayout";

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
});
