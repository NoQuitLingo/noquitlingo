import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { PodcastPlaylistModal } from "./PodcastPlaylistModal";

jest.mock("lucide-react-native", () => ({
  Check: "Check",
  ListMusic: "ListMusic",
  Plus: "Plus",
  X: "X",
}));

type ModalProps = React.ComponentProps<typeof PodcastPlaylistModal>;
type Playlist = ModalProps["playlists"][number];

const makePlaylist = (overrides: Partial<Playlist> = {}): Playlist => ({
  id: "commute",
  name: "Commute Practice",
  createdAt: "2026-04-28T00:00:00.000Z",
  updatedAt: "2026-04-28T00:00:00.000Z",
  items: [],
  ...overrides,
});

const makeProps = (overrides: Partial<ModalProps> = {}): ModalProps => ({
  visible: true,
  playlists: [],
  onClose: jest.fn(),
  onCreatePlaylist: jest.fn(),
  onSelectPlaylist: jest.fn(),
  ...overrides,
});

describe("PodcastPlaylistModal under Jest", () => {
  it("guides first-time users to create a playlist and add the episode", () => {
    const onCreatePlaylist = jest.fn();

    render(
      <PodcastPlaylistModal {...makeProps({ onCreatePlaylist })} />,
    );

    expect(screen.getByText("Create your first playlist")).toBeTruthy();
    expect(screen.getByTestId("playlist-empty-state")).toBeTruthy();

    fireEvent.changeText(
      screen.getByTestId("playlist-name-input"),
      "  Commute Practice  ",
    );
    fireEvent.press(screen.getByTestId("playlist-create-button"));

    expect(onCreatePlaylist).toHaveBeenCalledWith("Commute Practice");
  });

  it("marks playlists that already contain the episode with only an icon", () => {
    const onSelectPlaylist = jest.fn();

    render(
      <PodcastPlaylistModal
        {...makeProps({
          episodeId: 42,
          playlists: [
            makePlaylist({
              id: "test",
              name: "Listening Queue",
              items: [{ episodeId: 42, addedAt: "2026-04-28T00:00:00.000Z" }],
            }),
          ],
          onSelectPlaylist,
        })}
      />,
    );

    expect(screen.getByText("Add to playlist")).toBeTruthy();
    expect(screen.queryByText("Added")).toBeNull();

    const option = screen.getByTestId("playlist-option-test");
    expect(option.props.accessibilityState).toMatchObject({ disabled: true });

    fireEvent.press(option);

    expect(onSelectPlaylist).not.toHaveBeenCalled();
  });

  it("closes when the backdrop is pressed", () => {
    const onClose = jest.fn();

    render(
      <PodcastPlaylistModal
        {...makeProps({
          playlists: [makePlaylist()],
          onClose,
        })}
      />,
    );

    fireEvent.press(screen.getByTestId("playlist-modal-backdrop"));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not render success feedback messages", () => {
    render(
      <PodcastPlaylistModal
        {...makeProps({
          playlists: [makePlaylist()],
          feedbackMessage: "Added to playlist",
          feedbackTone: "success",
        })}
      />,
    );

    expect(screen.queryByText("Added to playlist")).toBeNull();
  });
});
