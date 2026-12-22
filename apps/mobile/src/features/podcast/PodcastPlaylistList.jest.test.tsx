import React from "react";
import { FlatList } from "react-native-gesture-handler";
import "react-native-gesture-handler/jestSetup";
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { setupUser } from "../../test/renderWithProviders";

import { podcastApi } from "@noquitlingo/api";
import { audioService } from "../../services/AudioService";
import { resolvePodcastReadAction } from "./resolvePodcastReadAction";
import { CacheReadError } from "@noquitlingo/shared/client-cache";
jest.mock("./resolvePodcastReadAction", () => ({
  resolvePodcastReadAction: jest.fn(),
}));
jest.mock("./libraryQueries", () => ({
  readMobilePodcastLibraryEpisodes: async (ids: number[]) => ({
    data: await require("@noquitlingo/api").podcastApi.getEpisodesBatch(ids),
    source: "disk",
    refreshFailed: true,
  }),
}));
import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import { confirmNativeDialog } from "../../components/ui/nativeDialog";
import {
  PodcastPlaylistList,
  PodcastPlaylistListSurface,
} from "./PodcastPlaylistList";

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

jest.mock("lucide-react-native", () => ({
  ListMusic: () => null,
  MoreHorizontal: () => null,
  Play: () => null,
  Trash2: () => null,
}));

jest.mock("../../components/ui/nativeDialog", () => ({
  confirmNativeDialog: jest.fn(async () => false),
  showNativeAlert: jest.fn(),
}));

jest.mock("@noquitlingo/api", () => ({
  authService: { captureRuntimeGuard: () => () => true },
  podcastApi: {
    getEpisodesBatch: jest.fn(),
  },
}));

jest.mock("../../lib/mobileClientCache", () => {
  const admission = { scope: "test-scope", epoch: 1 };
  const cache = {
    subscribe: () => () => {},
    getAdmission: () => admission,
    getScope: () => admission.scope,
  };
  return { getMobileClientCache: () => cache };
});

jest.mock("../../services/AudioService", () => ({
  audioService: { playEpisode: jest.fn() },
}));

jest.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (url: string) => url,
}));

jest.mock("./PodcastArtworkImage", () => {
  const ReactRuntime = require("react");
  const { View } = require("react-native");
  return {
    PodcastArtworkImage: ({ testID }: { testID?: string }) =>
      ReactRuntime.createElement(View, { testID }),
  };
});

const playlist: PodcastPlaylist = {
  id: "pl_focus",
  name: "Focus",
  createdAt: "2026-07-01T00:00:00Z",
  updatedAt: "2026-07-01T00:00:00Z",
  items: [{ episodeId: 42, addedAt: "2026-07-01T00:00:00Z" }],
};

describe("PodcastPlaylistList", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("keeps vertical drags owned by the list without claiming card touches on touch-down", async () => {
    const user = setupUser();
    const onOpenPlaylist = jest.fn();
    const onPlayFromTop = jest.fn();
    const { UNSAFE_getByType } = render(
      <PodcastPlaylistListSurface
        playlists={[playlist]}
        onOpenPlaylist={onOpenPlaylist}
        onPlayFromTop={onPlayFromTop}
        onDeletePlaylist={jest.fn()}
      />,
    );

    // Native adapter contract: JS scroll events cannot exercise Android's
    // interception of a diagonal drag by the surrounding horizontal pager.
    expect(UNSAFE_getByType(FlatList).props).toMatchObject({
      disallowInterruption: true,
      shouldActivateOnStart: false,
    });
    await user.press(screen.getByLabelText("Focus"));
    expect(onOpenPlaylist).toHaveBeenCalledWith(playlist);
    await user.press(
      screen.getByRole("button", { name: "Play playlist Focus from top" }),
    );
    expect(onPlayFromTop).toHaveBeenCalledWith(playlist);

    await user.press(
      screen.getByRole("button", { name: "More options for Focus" }),
    );
    expect(
      screen.getByRole("button", { name: "Delete playlist Focus" }),
    ).toBeEnabled();
    fireEvent(screen.getByTestId("playlist-grid"), "scrollBeginDrag");
    expect(
      screen.queryByRole("button", { name: "Delete playlist Focus" }),
    ).toBeNull();
    expect(onOpenPlaylist).toHaveBeenCalledTimes(1);
    expect(onPlayFromTop).toHaveBeenCalledTimes(1);
  });

  it("plays a downloaded first episode even if the complete playlist batch is unavailable offline", async () => {
    const episode = {
      id: 42,
      title: "Downloaded",
      audio_url: "https://media.test/episode.mp3",
    };
    jest
      .mocked(resolvePodcastReadAction)
      .mockResolvedValueOnce(episode as never);
    jest
      .mocked(podcastApi.getEpisodesBatch)
      .mockRejectedValueOnce(new CacheReadError("unavailable"));
    render(<PodcastPlaylistList playlists={[playlist]} coverImageUrls={{}} />);
    fireEvent.press(
      screen.getByRole("button", { name: "Play playlist Focus from top" }),
    );
    await waitFor(() =>
      expect(audioService.playEpisode).toHaveBeenCalledWith(
        episode,
        0,
        "normal",
        expect.objectContaining({ playlistId: playlist.id }),
      ),
    );
    expect(resolvePodcastReadAction).toHaveBeenCalledWith(
      42,
      expect.objectContaining({ allowDownloadedAudio: true }),
    );
  });

  it("keeps loaded covers while an equivalent playlist refresh settles", async () => {
    jest
      .mocked(podcastApi.getEpisodesBatch)
      .mockResolvedValueOnce([
        {
          episode: { id: 42, image_url: "https://media.test/cover.jpg" },
          feed: { id: 7, title: "Feed" },
        },
      ] as never)
      .mockReturnValueOnce(new Promise(() => {}) as never);

    const view = render(<PodcastPlaylistList playlists={[playlist]} />);
    await waitFor(() => {
      expect(
        screen.getByTestId("playlist-cover-https://media.test/cover.jpg", {
          includeHiddenElements: true,
        }),
      ).toBeTruthy();
    });

    view.rerender(
      <PodcastPlaylistList
        playlists={[{ ...playlist, items: [...playlist.items] }]}
      />,
    );

    expect(
      screen.getByTestId("playlist-cover-https://media.test/cover.jpg", {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
    expect(podcastApi.getEpisodesBatch).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it.each(["playlist-grid", "playlist-card-pl_focus"])(
    "dismisses deletion from blank space in %s without activating a card",
    async (testID) => {
      const user = setupUser();
      const onOpenPlaylist = jest.fn();
      const onPlayFromTop = jest.fn();
      const onDeletePlaylist = jest.fn();
      render(
        <PodcastPlaylistListSurface
          playlists={[playlist]}
          onOpenPlaylist={onOpenPlaylist}
          onPlayFromTop={onPlayFromTop}
          onDeletePlaylist={onDeletePlaylist}
        />,
      );

      await user.longPress(screen.getByLabelText("Focus"));
      expect(
        screen.getByRole("button", { name: "Delete playlist Focus" }),
      ).toBeEnabled();
      // Non-accessible blank list/card space has no userEvent press target.
      fireEvent.press(screen.getByTestId(testID));
      expect(
        screen.queryByRole("button", { name: "Delete playlist Focus" }),
      ).toBeNull();
      expect(onOpenPlaylist).not.toHaveBeenCalled();
      expect(onPlayFromTop).not.toHaveBeenCalled();
      expect(onDeletePlaylist).not.toHaveBeenCalled();
      expect(confirmNativeDialog).not.toHaveBeenCalled();

      await user.longPress(screen.getByLabelText("Focus"));
      await user.press(
        screen.getByRole("button", { name: "Delete playlist Focus" }),
      );
      expect(confirmNativeDialog).toHaveBeenCalledTimes(1);
      expect(onOpenPlaylist).not.toHaveBeenCalled();
    },
  );

  it("reveals deletion only for the long-pressed card and dismisses it on tap or scroll", async () => {
    const user = setupUser();
    const onOpenPlaylist = jest.fn();
    const onPlayFromTop = jest.fn();
    const onDeletePlaylist = jest.fn();
    const secondPlaylist = { ...playlist, id: "pl_weekend", name: "Weekend" };
    render(
      <PodcastPlaylistListSurface
        playlists={[playlist, secondPlaylist]}
        onOpenPlaylist={onOpenPlaylist}
        onPlayFromTop={onPlayFromTop}
        onDeletePlaylist={onDeletePlaylist}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Delete playlist Focus" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete playlist Weekend" }),
    ).toBeNull();

    await user.longPress(screen.getByLabelText("Focus"));
    expect(
      screen.getByRole("button", { name: "Delete playlist Focus" }),
    ).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Delete playlist Weekend" }),
    ).toBeNull();
    expect(onOpenPlaylist).not.toHaveBeenCalled();
    expect(onPlayFromTop).not.toHaveBeenCalled();
    expect(onDeletePlaylist).not.toHaveBeenCalled();

    await user.longPress(screen.getByLabelText("Open playlist Weekend"));
    expect(
      screen.queryByRole("button", { name: "Delete playlist Focus" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Delete playlist Weekend" }),
    ).toBeEnabled();
    await user.press(screen.getByLabelText("Weekend"));
    expect(
      screen.queryByRole("button", { name: "Delete playlist Weekend" }),
    ).toBeNull();
    expect(onOpenPlaylist).not.toHaveBeenCalled();
    await user.press(screen.getByLabelText("Weekend"));
    expect(onOpenPlaylist).toHaveBeenCalledWith(secondPlaylist);

    await user.longPress(screen.getByLabelText("Focus"));
    fireEvent(screen.getByTestId("playlist-grid"), "scrollBeginDrag");
    expect(
      screen.queryByRole("button", { name: "Delete playlist Focus" }),
    ).toBeNull();
  });
});
