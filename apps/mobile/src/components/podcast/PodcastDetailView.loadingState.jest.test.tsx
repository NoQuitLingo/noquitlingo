import React from "react";
import { ActivityIndicator, StyleSheet } from "react-native";
import { fireEvent, render } from "@testing-library/react-native";
import { createI18nRuntime } from "@noquitlingo/i18n";
import { I18nProvider } from "@noquitlingo/i18n/react";
import type { PodcastEpisode } from "@noquitlingo/api";

import { PodcastEpisodeRow } from "./PodcastDetailView";
import { colorTokensByTheme, rgbaToken } from "../../styles/tokens";

jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    AlertCircle: Icon,
    BookOpen: Icon,
    Check: Icon,
    CheckCircle2: Icon,
    CheckCheck: Icon,
    Download: Icon,
    ExternalLink: Icon,
    Heart: Icon,
    Headphones: Icon,
    Info: Icon,
    ListPlus: Icon,
    MinusCircle: Icon,
    Pause: Icon,
    Play: Icon,
    RefreshCw: Icon,
    RotateCcw: Icon,
    Search: Icon,
    Trash2: Icon,
  };
});

jest.mock("expo-linking", () => ({
  openURL: jest.fn(),
}));

jest.mock("../../features/podcast/PodcastArtworkImage", () => {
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

jest.mock("@noquitlingo/store", () => ({
  useDownloadStore: (selector: any) =>
    selector({ downloads: {}, activeDownloads: {} }),
  usePodcastStore: (selector: any) =>
    selector({
      currentEpisode: { id: 42 },
      duration: 600000,
      position: 0,
    }),
}));

jest.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => "test-scope",
}));

jest.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => value || undefined,
}));

jest.mock("../../services/DownloadService", () => ({
  downloadService: {
    cancelDownload: jest.fn(),
    deleteDownload: jest.fn(),
    downloadEpisode: jest.fn(),
    retryDownload: jest.fn(),
  },
}));

const episode = {
  id: 42,
  guid: "episode-42",
  title: "Loading episode",
  audio_url: "https://example.com/audio.mp3",
  duration_seconds: 600,
  transcript_status: "none",
};

const renderPodcastEpisodeRow = (props?: Record<string, unknown>) =>
  render(
    <PodcastEpisodeRow
      {...({
        item: episode,
        currentEpisodeId: episode.id,
        isCurrentEpisode: true,
        isCurrentEpisodeBuffering: false,
        isCurrentEpisodePlaying: false,
        onPlayEpisode: jest.fn(),
        isOffline: false,
        ...props,
      } as any)}
    />,
  );

describe("PodcastDetailView compact episode row", () => {
  it("separates the date, duration, and playback progress in Chinese", async () => {
    const runtime = await createI18nRuntime({ locale: "zh-CN" });
    const item = {
      ...episode,
      published_at: new Date(2026, 10, 20, 12).toISOString(),
      duration_seconds: 5340,
      position_seconds: 4486,
    } as PodcastEpisode;
    const view = render(
      <I18nProvider runtime={runtime}>
        <PodcastEpisodeRow
          item={item}
          isCurrentEpisode={false}
          isCurrentEpisodeBuffering={false}
          isCurrentEpisodePlaying={false}
          isOffline={false}
          onPlayEpisode={jest.fn()}
        />
      </I18nProvider>,
    );

    expect(
      view.getByText("2026年11月20日 · 1小时29分钟 · 已播放 84%"),
    ).toBeOnTheScreen();
  });

  it("uses the favorites row treatment at a smaller size", () => {
    const view = renderPodcastEpisodeRow({
      onAddToPlaylist: jest.fn(),
      onIntensiveEpisode: jest.fn(),
      onToggleFavorite: jest.fn(),
    });
    const rowTestID = `podcast-detail-episode-row-${episode.id}`;
    const row = view.getByTestId(rowTestID);
    const artworkAction = view.getByTestId(`${rowTestID}-artwork-action`);
    const artwork = view.getByTestId(`${rowTestID}-artwork`);
    const playBadge = view.getByTestId(`${rowTestID}-play-badge`);
    const actions = view.getByTestId(`${rowTestID}-actions`);
    const favoriteAction = view.getByLabelText(
      `Add ${episode.title} to favorites`,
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
      marginHorizontal: 16,
      minHeight: 80,
    });
    expect(StyleSheet.flatten(artworkAction.props.style)).toMatchObject({
      height: 64,
      width: 64,
    });
    expect(StyleSheet.flatten(artwork.props.style)).toMatchObject({
      height: 64,
      width: 64,
    });
    expect(StyleSheet.flatten(playBadge.props.style)).toMatchObject({
      bottom: 4,
      height: 22,
      end: 4,
      width: 22,
    });
    expect(StyleSheet.flatten(actions.props.style)).toMatchObject({
      alignSelf: "flex-end",
      flexDirection: "row",
    });
    expect(view.getByText(episode.title).props.numberOfLines).toBe(2);
    expect(StyleSheet.flatten(favoriteAction.props.style)).toMatchObject({
      height: 28,
      width: 30,
    });
    expect(
      StyleSheet.flatten(favoriteAction.props.style).backgroundColor,
    ).toBeUndefined();
    expect(
      StyleSheet.flatten(favoriteAction.props.style).borderColor,
    ).toBeUndefined();
  });

  it("keeps playback and row actions independent", () => {
    const onAddToPlaylist = jest.fn();
    const onIntensiveEpisode = jest.fn();
    const onPlayEpisode = jest.fn();
    const onToggleFavorite = jest.fn();
    const view = renderPodcastEpisodeRow({
      onAddToPlaylist,
      onIntensiveEpisode,
      onPlayEpisode,
      onToggleFavorite,
    });
    const rowTestID = `podcast-detail-episode-row-${episode.id}`;

    fireEvent.press(view.getByTestId(`${rowTestID}-artwork-action`));
    fireEvent.press(view.getByLabelText(`Play episode ${episode.title}`));
    fireEvent.press(view.getByLabelText(`Add ${episode.title} to favorites`));
    fireEvent.press(view.getByLabelText(`Add ${episode.title} to playlist`));
    fireEvent.press(
      view.getByLabelText(`Open ${episode.title} in Intensive Listening`),
    );

    expect(onPlayEpisode).toHaveBeenCalledTimes(2);
    expect(onToggleFavorite).toHaveBeenCalledWith(episode.id, true);
    expect(onAddToPlaylist).toHaveBeenCalledWith(episode.id);
    expect(onIntensiveEpisode).toHaveBeenCalledWith(episode);
  });
});

describe("PodcastDetailView loading playback state", () => {
  it("shows a spinner only on the current episode cover while buffering", () => {
    const bufferingView = renderPodcastEpisodeRow({
      isCurrentEpisodeBuffering: true,
    });
    expect(bufferingView.UNSAFE_getAllByType(ActivityIndicator).length).toBe(1);

    bufferingView.unmount();

    const nonBufferingView = renderPodcastEpisodeRow({
      isCurrentEpisodeBuffering: false,
    });
    expect(
      nonBufferingView.UNSAFE_queryAllByType(ActivityIndicator),
    ).toHaveLength(0);

    nonBufferingView.unmount();

    const nonCurrentView = renderPodcastEpisodeRow({
      isCurrentEpisode: false,
      isCurrentEpisodeBuffering: true,
    });
    expect(
      nonCurrentView.UNSAFE_queryAllByType(ActivityIndicator),
    ).toHaveLength(0);
  });

  it("shows a spinner without fading the favorite action while saving", () => {
    const view = renderPodcastEpisodeRow({
      isFavorite: true,
      isFavoriteLoading: true,
      onToggleFavorite: jest.fn(),
    });

    expect(view.UNSAFE_getAllByType(ActivityIndicator)).toHaveLength(1);
    const favoriteAction = view.getByLabelText(
      `Remove ${episode.title} from favorites`,
    );

    expect(favoriteAction.props.accessibilityState.disabled).toBe(true);
    expect(
      StyleSheet.flatten(favoriteAction.props.style).opacity,
    ).toBeUndefined();
  });
});
