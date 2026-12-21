import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import {
  colorTokensByTheme,
  rgbaToken,
  themeVariablesByTheme,
} from "../../styles/tokens";
import {
  PodcastHomeDownloadedEpisodeRow,
  PodcastHomeFavoriteEpisodeRow,
} from "./PodcastHomeSurfaces";

jest.mock("lucide-react-native", () => {
  const ReactRuntime = require("react");
  const { View } = require("react-native");
  const Icon = (props: object) => ReactRuntime.createElement(View, props);
  const iconWithTestId = (testID: string) => (props: object) =>
    ReactRuntime.createElement(View, { ...props, testID });

  return {
    BookOpen: iconWithTestId("intensive-icon"),
    BookOpenText: iconWithTestId("intensive-ready-icon"),
    Check: iconWithTestId("finished-check"),
    CheckCircle: Icon,
    Icon: ({ icon }: { icon: { name: string } }) =>
      ReactRuntime.createElement(View, { testID: icon.name }),
    CloudOff: Icon,
    Download: Icon,
    Heart: Icon,
    ListMusic: Icon,
    ListPlus: iconWithTestId("playlist-icon"),
    Pause: iconWithTestId("pause-icon"),
    Play: iconWithTestId("play-icon"),
    PlayCircle: Icon,
    RefreshCw: Icon,
    Rss: Icon,
    Search: Icon,
    Trash2: Icon,
    XCircle: Icon,
  };
});

jest.mock("./PodcastArtworkImage", () => {
  const ReactRuntime = require("react");
  const { View } = require("react-native");

  return {
    PodcastArtworkImage: ({
      style,
      testID,
    }: {
      style?: object;
      testID?: string;
    }) => ReactRuntime.createElement(View, { style, testID }),
  };
});

const title = "Connected speech in daily questions";

function renderRow(
  overrides: Partial<
    React.ComponentProps<typeof PodcastHomeFavoriteEpisodeRow>
  > = {},
) {
  const props: React.ComponentProps<typeof PodcastHomeFavoriteEpisodeRow> = {
    artworkUris: ["https://media.test/episode.jpg"],
    feedTitle: "Clear Speech Lab",
    onAddToPlaylist: jest.fn(),
    onOpenIntensive: jest.fn(),
    onPress: jest.fn(),
    onRemoveFavorite: jest.fn(),
    onToggleDownload: jest.fn(),
    testID: "favorite-row",
    title,
    ...overrides,
  };

  return { props, ...render(<PodcastHomeFavoriteEpisodeRow {...props} />) };
}

describe("PodcastHomeDownloadedEpisodeRow", () => {
  it("dims finished titles without completion badges or replacing playback controls", () => {
    const onPress = jest.fn();
    const row = (isFinished: boolean, isPlaying = false) => (
      <PodcastHomeDownloadedEpisodeRow
        title={title}
        metadata="24 MB • 12m"
        testID="downloaded-row"
        isFinished={isFinished}
        isActive={isPlaying}
        isPlaying={isPlaying}
        onPress={onPress}
      />
    );
    const { rerender } = render(row(false));
    expect(screen.getByText(title)).toHaveStyle({
      color: colorTokensByTheme.light.text.primary,
    });
    expect(screen.queryByTestId("finished-check")).toBeNull();

    rerender(row(true));
    expect(screen.getByText(title)).toHaveStyle({
      color: colorTokensByTheme.light.text.muted,
    });
    expect(screen.queryByTestId("finished-check")).toBeNull();
    expect(screen.queryByText("Completed")).toBeNull();
    expect(screen.getByText("24 MB • 12m")).toBeVisible();
    expect(
      screen.getByRole("button", { name: `Play downloaded episode ${title}` }),
    ).toHaveAccessibilityValue({ text: "Completed" });
    expect(screen.getByTestId("play-icon")).toBeOnTheScreen();
    fireEvent.press(screen.getByTestId("downloaded-row-artwork-action"));

    rerender(row(true, true));
    expect(screen.getByTestId("pause-icon")).toBeOnTheScreen();
    expect(screen.queryByTestId("play-icon")).toBeNull();
    expect(screen.getByText(title)).toHaveStyle({
      color: colorTokensByTheme.light.text.muted,
    });
    fireEvent.press(
      screen.getByRole("button", { name: `Play downloaded episode ${title}` }),
    );
    expect(onPress).toHaveBeenCalledTimes(2);

    rerender(row(false));
    expect(screen.queryByTestId("finished-check")).toBeNull();
    expect(screen.getByText(title)).toHaveStyle({
      color: colorTokensByTheme.light.text.primary,
    });
  });
});

describe("PodcastHomeFavoriteEpisodeRow", () => {
  it("uses a compact cover, bounded copy, and bottom-right actions", () => {
    renderRow({ isCurrent: true, isCurrentAndPlaying: true });

    const row = screen.getByTestId("favorite-row");
    const artworkAction = screen.getByTestId("favorite-row-artwork-action");
    const artwork = screen.getByTestId("favorite-row-artwork");
    const playBadge = screen.getByTestId("favorite-row-play-badge");
    const actions = screen.getByTestId("favorite-row-actions");
    const favoriteAction = screen.getByLabelText(
      `Remove ${title} from favorites`,
    );

    expect(row.props.accessibilityState.selected).toBe(true);
    expect(StyleSheet.flatten(row.props.style)).toMatchObject({
      backgroundColor: rgbaToken(
        colorTokensByTheme.light.action.primaryBgRgb,
        0.1,
      ),
      borderBottomColor: colorTokensByTheme.light.border.subtle,
      borderBottomWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      minHeight: 96,
    });
    expect(StyleSheet.flatten(artworkAction.props.style)).toMatchObject({
      height: 80,
      width: 80,
    });
    expect(StyleSheet.flatten(artwork.props.style)).toMatchObject({
      height: 80,
      width: 80,
    });
    expect(StyleSheet.flatten(playBadge.props.style)).toMatchObject({
      bottom: 5,
      height: 24,
      end: 5,
      width: 24,
    });
    expect(StyleSheet.flatten(actions.props.style)).toMatchObject({
      alignSelf: "flex-end",
      flexDirection: "row",
    });
    expect(screen.getByText(title).props.numberOfLines).toBe(2);
    expect(screen.getByText("Clear Speech Lab").props.numberOfLines).toBe(1);
    expect(StyleSheet.flatten(favoriteAction.props.style)).toMatchObject({
      height: 30,
      width: 32,
    });
    expect(
      StyleSheet.flatten(favoriteAction.props.style).backgroundColor,
    ).toBeUndefined();
    expect(
      StyleSheet.flatten(favoriteAction.props.style).borderColor,
    ).toBeUndefined();
    expect(screen.queryByLabelText(`Reorder ${title}`)).toBeNull();
  });

  it("shows a pause state instead of a loading spinner for the playing favorite", () => {
    renderRow({ isCurrent: true, isCurrentAndPlaying: true });

    expect(screen.getByTestId("pause-icon")).toBeOnTheScreen();
    expect(screen.queryByTestId("play-icon")).toBeNull();
  });

  it("keeps playback and all four favorite actions independent", () => {
    const { props } = renderRow();

    fireEvent.press(screen.getByTestId("favorite-row-artwork-action"));
    fireEvent.press(screen.getByLabelText(`Play episode ${title}`));
    fireEvent.press(screen.getByLabelText(`Remove ${title} from favorites`));
    fireEvent.press(screen.getByLabelText(`Add ${title} to playlist`));
    fireEvent.press(
      screen.getByLabelText(`Open ${title} in Intensive Listening`),
    );
    fireEvent.press(screen.getByLabelText(`Download ${title}`));

    expect(props.onPress).toHaveBeenCalledTimes(2);
    expect(props.onRemoveFavorite).toHaveBeenCalledTimes(1);
    expect(props.onAddToPlaylist).toHaveBeenCalledTimes(1);
    expect(props.onOpenIntensive).toHaveBeenCalledTimes(1);
    expect(props.onToggleDownload).toHaveBeenCalledTimes(1);
  });

  it.each(["favorites", "downloads"])(
    "shows the right transcript indicator for each state on %s",
    (surface) => {
      const onOpenIntensive = jest.fn();
      const row = (transcriptStatus?: string) =>
        surface === "favorites" ? (
          <PodcastHomeFavoriteEpisodeRow
            title={title}
            transcriptStatus={transcriptStatus}
            onOpenIntensive={onOpenIntensive}
          />
        ) : (
          <PodcastHomeDownloadedEpisodeRow
            title={title}
            metadata="24 MB"
            testID="downloaded-row"
            transcriptStatus={transcriptStatus}
            onOpenIntensive={onOpenIntensive}
          />
        );
      const { rerender } = render(row());
      expect(screen.getByTestId("intensive-icon").props.color).toBe(
        colorTokensByTheme.light.text.muted,
      );
      expect(screen.getByTestId("intensive-icon").props.color).toBe(
        screen.getByTestId("playlist-icon").props.color,
      );
      fireEvent.press(
        screen.getByRole("button", {
          name: `Open ${title} in Intensive Listening`,
        }),
      );
      expect(onOpenIntensive).toHaveBeenCalledTimes(1);
      rerender(row("completed"));
      expect(screen.getByTestId("intensive-ready-icon").props.color).toBe(
        themeVariablesByTheme.light[
          "--component-podcast-transcriptIcon-readyFg"
        ],
      );
      rerender(row("processing"));
      expect(screen.queryByTestId("intensive-ready-icon")).toBeNull();
      if (surface === "downloads") {
        expect(screen.queryByTestId("intensive-icon")).toBeNull();
        expect(
          screen.getByTestId("downloaded-row-transcript-spinner"),
        ).toBeOnTheScreen();
      } else {
        expect(screen.getByTestId("intensive-icon").props.color).toBe(
          colorTokensByTheme.light.text.muted,
        );
      }
    },
  );

  it("shows a retry action for a paused download rather than an idle download button", () => {
    const { props } = renderRow({
      downloadStatus: "paused",
      downloadProgress: 0.25,
    });
    expect(screen.getByText("Download paused")).toBeVisible();
    const retry = screen.getByRole("button", {
      name: `Retry download for ${title}`,
    });
    expect(retry).toBeEnabled();
    fireEvent.press(retry);
    expect(props.onToggleDownload).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("button", { name: `Download ${title}` }),
    ).toBeNull();
  });

  it("shows the delete-download action offline and disables favorite removal while busy", () => {
    const onRemoveFavorite = jest.fn();
    const onToggleDownload = jest.fn();
    renderRow({
      favoriteBusy: true,
      isOffline: true,
      onRemoveFavorite,
      onToggleDownload,
    });

    const favoriteAction = screen.getByLabelText(
      `Remove ${title} from favorites`,
    );
    expect(favoriteAction.props.accessibilityState.disabled).toBe(true);
    fireEvent.press(favoriteAction);
    expect(onRemoveFavorite).not.toHaveBeenCalled();

    expect(screen.queryByLabelText(`Download ${title}`)).toBeNull();
    expect(screen.getByTestId("download-check")).toBeOnTheScreen();
    fireEvent.press(screen.getByLabelText(`Delete download for ${title}`));
    expect(onToggleDownload).toHaveBeenCalledTimes(1);
  });
});
