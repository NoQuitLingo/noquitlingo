import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { PodcastPlayerMoreActionsModal } from "./PodcastPlayerMoreActionsModal";

jest.mock("lucide-react-native", () => ({
  Download: "Download",
  ListPlus: "ListPlus",
  MoreHorizontal: "MoreHorizontal",
  X: "X",
}));

describe("PodcastPlayerMoreActionsModal under Jest", () => {
  it("combines download and add-to-playlist actions", () => {
    const onDownload = jest.fn();
    const onAddToPlaylist = jest.fn();

    render(
      <PodcastPlayerMoreActionsModal
        visible
        onClose={jest.fn()}
        downloadLabel="Download"
        onDownload={onDownload}
        onAddToPlaylist={onAddToPlaylist}
      />,
    );

    expect(screen.queryByText("Current list")).toBeNull();
    fireEvent.press(screen.getByText("Download"));
    fireEvent.press(screen.getByText("Add to playlist"));

    expect(onDownload).toHaveBeenCalledTimes(1);
    expect(onAddToPlaylist).toHaveBeenCalledTimes(1);
  });
});
