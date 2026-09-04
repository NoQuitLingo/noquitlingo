import React from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import { PodcastPlaylistRailRow } from "./PodcastPlaylistRailRow";

const mockConfirmNativeDialog = jest.fn();

jest.mock("../../components/ui/nativeDialog", () => ({
  confirmNativeDialog: (...args: unknown[]) => mockConfirmNativeDialog(...args),
}));

jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    Play: Icon,
    X: Icon,
  };
});

jest.mock("./PodcastArtworkImage", () => {
  const ReactRuntime = require("react");
  const { View } = require("react-native");
  return {
    PodcastArtworkImage: ({ testID }: { testID?: string }) =>
      ReactRuntime.createElement(View, { testID }),
  };
});

const playlist: PodcastPlaylist = {
  id: "daily-shadowing",
  name: "Daily Shadowing",
  createdAt: "2026-07-01T08:00:00Z",
  updatedAt: "2026-07-02T08:00:00Z",
  items: [
    { episodeId: 101, addedAt: "2026-07-01T08:00:00Z" },
    { episodeId: 102, addedAt: "2026-07-01T08:05:00Z" },
  ],
};

function renderRow(
  overrides: Partial<React.ComponentProps<typeof PodcastPlaylistRailRow>> = {},
) {
  const props: React.ComponentProps<typeof PodcastPlaylistRailRow> = {
    isPlaybackDisabled: false,
    isPlaying: false,
    onDeletePlaylist: jest.fn(),
    onOpenPlaylist: jest.fn(),
    onPlayFromTop: jest.fn(),
    playlist,
    ...overrides,
  };
  return { props, ...render(<PodcastPlaylistRailRow {...props} />) };
}

describe("PodcastPlaylistRailRow", () => {
  beforeEach(() => {
    mockConfirmNativeDialog.mockReset();
    mockConfirmNativeDialog.mockResolvedValue(true);
  });

  it("uses static native styles for the horizontal rail geometry", () => {
    renderRow();

    const row = screen.getByTestId("playlist-row-daily-shadowing");
    const playButton = screen.getByLabelText(
      "Play playlist Daily Shadowing from top",
    );
    expect(typeof row.props.style).not.toBe("function");
    expect(StyleSheet.flatten(row.props.style)).toMatchObject({
      flexDirection: "row",
      minHeight: 80,
    });
    expect(typeof playButton.props.style).not.toBe("function");
    expect(StyleSheet.flatten(playButton.props.style)).toMatchObject({
      height: 56,
      width: 64,
    });
  });

  it("opens from the whole row and plays from the cover control", () => {
    const { props } = renderRow();

    fireEvent.press(screen.getByTestId("playlist-row-daily-shadowing"));
    expect(props.onOpenPlaylist).toHaveBeenCalledWith(playlist);

    fireEvent.press(
      screen.getByLabelText("Play playlist Daily Shadowing from top"),
    );
    expect(props.onPlayFromTop).toHaveBeenCalledWith(playlist);
    expect(props.onOpenPlaylist).toHaveBeenCalledTimes(1);
  });

  it("keeps rename controls out of the playlist rail", () => {
    renderRow();

    expect(
      screen.queryByLabelText("Rename playlist Daily Shadowing"),
    ).toBeNull();
  });

  it("requires native confirmation before deleting", async () => {
    const { props } = renderRow();

    fireEvent.press(screen.getByLabelText("Delete playlist Daily Shadowing"));
    await waitFor(() => {
      expect(props.onDeletePlaylist).toHaveBeenCalledWith(playlist);
    });
    expect(mockConfirmNativeDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        title: {
          id: "podcast:playlists.deleteConfirmTitle",
          values: { name: "Daily Shadowing" },
        },
        message: { id: "podcast:playlists.deleteConfirmMessage" },
        confirmLabel: { id: "common:actions.delete" },
        role: "destructive",
      }),
    );
    expect(props.onOpenPlaylist).not.toHaveBeenCalled();
  });

  it("renders the available cover stack and disables empty playback", () => {
    const { rerender, props } = renderRow({
      coverImageUrls: [
        "https://media.test/front.jpg",
        "https://media.test/middle.jpg",
        "https://media.test/back.jpg",
      ],
    });

    expect(
      screen.getByTestId("playlist-cover-https://media.test/front.jpg"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("playlist-cover-https://media.test/middle.jpg"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("playlist-cover-https://media.test/back.jpg"),
    ).toBeTruthy();

    rerender(
      <PodcastPlaylistRailRow
        {...props}
        playlist={{ ...playlist, items: [] }}
      />,
    );
    fireEvent.press(
      screen.getByLabelText("No episodes in playlist Daily Shadowing"),
    );
    expect(props.onPlayFromTop).not.toHaveBeenCalled();
    expect(screen.getByText("0")).toBeTruthy();
  });
});
