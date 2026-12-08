import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";

import { setupUser } from "../../test/renderWithProviders";
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import { PodcastPlaylistCard } from "./PodcastPlaylistCard";

const mockHaptic = jest.fn();
jest.mock("../../lib/mobileHaptics", () => ({
  playMobileHaptic: (...args: unknown[]) => mockHaptic(...args),
}));

const mockConfirmNativeDialog = jest.fn();

jest.mock("../../components/ui/nativeDialog", () => ({
  confirmNativeDialog: (...args: unknown[]) => mockConfirmNativeDialog(...args),
}));

jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    ListMusic: Icon,
    MoreHorizontal: Icon,
    Play: Icon,
    Trash2: Icon,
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

function renderCard(
  overrides: Partial<React.ComponentProps<typeof PodcastPlaylistCard>> = {},
) {
  const props: React.ComponentProps<typeof PodcastPlaylistCard> = {
    isDeleteVisible: false,
    onShowDelete: jest.fn(),
    onDismissDelete: jest.fn(),
    isPlaybackDisabled: false,
    isPlaying: false,
    onDeletePlaylist: jest.fn(),
    onOpenPlaylist: jest.fn(),
    onPlayFromTop: jest.fn(),
    playlist,
    ...overrides,
  };
  return { props, ...render(<PodcastPlaylistCard {...props} />) };
}

describe("PodcastPlaylistCard", () => {
  beforeEach(() => {
    mockHaptic.mockClear();
    mockConfirmNativeDialog.mockReset();
    mockConfirmNativeDialog.mockResolvedValue(true);
  });

  it("opens details from the cover and title, and plays only from the play button", async () => {
    const user = setupUser();
    const { props } = renderCard();

    await user.press(screen.getByLabelText("Daily Shadowing"));
    await user.press(
      screen.getByRole("button", { name: "Open playlist Daily Shadowing" }),
    );
    expect(props.onOpenPlaylist).toHaveBeenCalledTimes(2);
    expect(props.onOpenPlaylist).toHaveBeenCalledWith(playlist);
    expect(props.onPlayFromTop).not.toHaveBeenCalled();

    await user.press(
      screen.getByRole("button", {
        name: "Play playlist Daily Shadowing from top",
      }),
    );
    expect(props.onPlayFromTop).toHaveBeenCalledTimes(1);
    expect(props.onPlayFromTop).toHaveBeenCalledWith(playlist);
    expect(props.onOpenPlaylist).toHaveBeenCalledTimes(2);
    expect(screen.getByText("2 episodes")).toBeTruthy();
  });

  it("keeps empty playlists openable while disabling playback", () => {
    const emptyPlaylist = { ...playlist, items: [] };
    const { props } = renderCard({ playlist: emptyPlaylist });
    const playButton = screen.getByRole("button", {
      name: "No episodes in playlist Daily Shadowing",
    });

    expect(playButton).toBeDisabled();
    expect(screen.getByText("0 episodes")).toBeTruthy();
    fireEvent.press(playButton);
    expect(props.onPlayFromTop).not.toHaveBeenCalled();
    fireEvent.press(screen.getByLabelText("Daily Shadowing"));
    expect(props.onOpenPlaylist).toHaveBeenCalledWith(emptyPlaylist);
  });

  it.each([true, false])(
    "disables playback while a playlist starts (this card busy: %s)",
    (isPlaying) => {
      const { props } = renderCard({ isPlaybackDisabled: true, isPlaying });
      const playButton = screen.getByRole("button", {
        name: "Play playlist Daily Shadowing from top",
        busy: isPlaying,
      });

      expect(playButton).toBeDisabled();
      fireEvent.press(playButton);
      expect(props.onPlayFromTop).not.toHaveBeenCalled();
      fireEvent.press(screen.getByLabelText("Daily Shadowing"));
      expect(props.onOpenPlaylist).toHaveBeenCalledWith(playlist);
    },
  );

  it("requires native confirmation before deleting without opening or playing", async () => {
    const { props } = renderCard({ isDeleteVisible: true });

    fireEvent.press(
      screen.getByRole("button", { name: "Delete playlist Daily Shadowing" }),
    );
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
    expect(props.onPlayFromTop).not.toHaveBeenCalled();
  });

  it("preserves the playlist when deletion is cancelled", async () => {
    const user = setupUser();
    mockConfirmNativeDialog.mockResolvedValueOnce(false);
    const { props } = renderCard({ isDeleteVisible: true });

    await user.press(
      screen.getByRole("button", { name: "Delete playlist Daily Shadowing" }),
    );
    expect(mockConfirmNativeDialog).toHaveBeenCalledTimes(1);
    expect(props.onDeletePlaylist).not.toHaveBeenCalled();
    expect(props.onDismissDelete).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Daily Shadowing")).toBeTruthy();
  });

  it("prevents another delete while the accepted request is pending", async () => {
    let finishDelete!: () => void;
    const onDeletePlaylist = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finishDelete = resolve;
        }),
    );
    renderCard({ onDeletePlaylist, isDeleteVisible: true });

    fireEvent.press(
      screen.getByRole("button", { name: "Delete playlist Daily Shadowing" }),
    );
    const deletingButton = await screen.findByRole("button", {
      name: "Deleting playlist Daily Shadowing",
      busy: true,
    });
    expect(deletingButton).toBeDisabled();
    fireEvent.press(deletingButton);
    expect(onDeletePlaylist).toHaveBeenCalledTimes(1);
    expect(mockConfirmNativeDialog).toHaveBeenCalledTimes(1);

    await act(async () => finishDelete());
    expect(
      screen.getByRole("button", { name: "Delete playlist Daily Shadowing" }),
    ).toBeEnabled();
  });

  it("replaces the placeholder with up to three distinct covers as artwork arrives", () => {
    const { rerender, props } = renderCard();
    expect(
      screen.getByTestId("playlist-cover-placeholder", {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();

    rerender(
      <PodcastPlaylistCard
        {...props}
        coverImageUrls={[
          "https://media.test/front.jpg",
          " https://media.test/front.jpg ",
          "",
          "https://media.test/middle.jpg",
          "https://media.test/back.jpg",
          "https://media.test/extra.jpg",
        ]}
      />,
    );
    expect(
      screen.queryByTestId("playlist-cover-placeholder", {
        includeHiddenElements: true,
      }),
    ).toBeNull();
    for (const name of ["front", "middle", "back"]) {
      expect(
        screen.getAllByTestId(`playlist-cover-https://media.test/${name}.jpg`, {
          includeHiddenElements: true,
        }),
      ).toHaveLength(1);
    }
    expect(
      screen.queryByTestId("playlist-cover-https://media.test/extra.jpg", {
        includeHiddenElements: true,
      }),
    ).toBeNull();
  });

  it("requests deletion controls on long press without opening or playing", async () => {
    const user = setupUser();
    const { props, rerender } = renderCard();
    expect(
      screen.queryByRole("button", { name: "Delete playlist Daily Shadowing" }),
    ).toBeNull();

    expect(mockHaptic).not.toHaveBeenCalled();
    await user.longPress(screen.getByLabelText("Daily Shadowing"));
    expect(mockHaptic).toHaveBeenCalledTimes(1);
    expect(mockHaptic).toHaveBeenCalledWith("gesture");
    expect(props.onShowDelete).toHaveBeenCalledWith(playlist);
    expect(props.onOpenPlaylist).not.toHaveBeenCalled();
    expect(props.onPlayFromTop).not.toHaveBeenCalled();
    expect(mockConfirmNativeDialog).not.toHaveBeenCalled();

    rerender(<PodcastPlaylistCard {...props} isDeleteVisible />);
    fireEvent(screen.getByLabelText("Daily Shadowing"), "longPress");
    expect(mockHaptic).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: "Delete playlist Daily Shadowing" }),
    ).toBeEnabled();
    await user.press(screen.getByLabelText("Daily Shadowing"));
    expect(props.onDismissDelete).toHaveBeenCalledTimes(1);
    expect(props.onOpenPlaylist).not.toHaveBeenCalled();
  });

  it("exposes long-press actions for screen readers and the title", () => {
    const { props } = renderCard();
    fireEvent(screen.getByLabelText("Daily Shadowing"), "accessibilityAction", {
      nativeEvent: { actionName: "longpress" },
    });
    fireEvent(
      screen.getByLabelText("Open playlist Daily Shadowing"),
      "longPress",
    );
    expect(props.onShowDelete).toHaveBeenCalledTimes(2);
    expect(props.onOpenPlaylist).not.toHaveBeenCalled();
  });

  it("omits deletion when unavailable and keeps renaming in details", () => {
    renderCard({ onDeletePlaylist: undefined });
    expect(
      screen.queryByRole("button", { name: "Delete playlist Daily Shadowing" }),
    ).toBeNull();
    expect(
      screen.queryByLabelText("Rename playlist Daily Shadowing"),
    ).toBeNull();
  });
});
