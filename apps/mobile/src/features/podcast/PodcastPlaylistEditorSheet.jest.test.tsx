import React from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";

import { PodcastPlaylistEditorSheet } from "./PodcastPlaylistEditorSheet";

jest.mock("lucide-react-native", () => ({ X: "X" }));

jest.mock("../../components/ui/NativeBottomSheet", () => {
  const { View } = jest.requireActual("react-native");
  return {
    NativeBottomSheet: ({ children }: { children: React.ReactNode }) => (
      <View>{children}</View>
    ),
  };
});

describe("PodcastPlaylistEditorSheet", () => {
  it("trims the shared form value and closes after creation", async () => {
    const onClose = jest.fn();
    const onCreate = jest.fn().mockResolvedValue(undefined);
    render(
      <PodcastPlaylistEditorSheet
        visible
        onClose={onClose}
        onCreate={onCreate}
      />,
    );

    fireEvent.changeText(
      screen.getByTestId("playlist-editor-name-input"),
      "  Morning news  ",
    );
    fireEvent.press(screen.getByTestId("playlist-editor-create-button"));

    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith("Morning news");
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps the form open and shows a creation error", async () => {
    const onClose = jest.fn();
    render(
      <PodcastPlaylistEditorSheet
        visible
        onClose={onClose}
        onCreate={jest.fn().mockRejectedValue(new Error("Name already exists"))}
      />,
    );

    fireEvent.changeText(
      screen.getByTestId("playlist-editor-name-input"),
      "Morning news",
    );
    fireEvent.press(screen.getByTestId("playlist-editor-create-button"));

    expect(
      await screen.findByText("A playlist with this name already exists."),
    ).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});
