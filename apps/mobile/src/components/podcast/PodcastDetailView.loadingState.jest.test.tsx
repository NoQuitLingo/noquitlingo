import React from "react";
import { ActivityIndicator, TouchableOpacity } from "react-native";
import { fireEvent, render } from "@testing-library/react-native";

import {
  PodcastEpisodeRow,
  PodcastSubscriptionAction,
} from "./PodcastDetailView";
import { STYLE_TINT_DANGER } from "./podcastStyles";

jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    AlertCircle: Icon,
    BookOpen: Icon,
    Check: Icon,
    CheckCircle2: Icon,
    CloudOff: Icon,
    Download: Icon,
    ExternalLink: Icon,
    Heart: Icon,
    Info: Icon,
    ListPlus: Icon,
    MinusCircle: Icon,
    Music: Icon,
    Pause: Icon,
    Play: Icon,
    Plus: Icon,
    RefreshCw: Icon,
    RotateCcw: Icon,
    Search: Icon,
    Trash2: Icon,
  };
});

jest.mock("expo-linking", () => ({
  openURL: jest.fn(),
}));

jest.mock("@lumoralingo/store", () => ({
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
    expect(nonBufferingView.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(
      0,
    );

    nonBufferingView.unmount();

    const nonCurrentView = renderPodcastEpisodeRow({
      isCurrentEpisode: false,
      isCurrentEpisodeBuffering: true,
    });
    expect(nonCurrentView.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);
  });

  it("shows a spinner without fading the favorite action while saving", () => {
    const view = renderPodcastEpisodeRow({
      isFavorite: true,
      isFavoriteLoading: true,
      onToggleFavorite: jest.fn(),
    });

    expect(view.UNSAFE_getAllByType(ActivityIndicator)).toHaveLength(1);
    const favoriteAction = view
      .UNSAFE_getAllByType(TouchableOpacity)
      .find((node) => node.props.disabled === true);

    expect(favoriteAction).toBeDefined();
    expect(favoriteAction?.props.className).not.toContain("opacity-50");
    expect(favoriteAction?.props.activeOpacity).toBe(1);
    expect(favoriteAction?.props.style).not.toContain(STYLE_TINT_DANGER);
  });
});

describe("PodcastDetailView subscription action", () => {
  it("hides the action on an already subscribed podcast", () => {
    const view = render(
      <PodcastSubscriptionAction
        title="Daily English"
        isSubscribed
        onSubscribe={jest.fn()}
      />,
    );

    expect(view.queryByText("Subscribed")).toBeNull();
    expect(view.queryByLabelText("Unsubscribe from Daily English")).toBeNull();
  });

  it("offers subscribe on an unsubscribed podcast", () => {
    const onSubscribe = jest.fn();
    const view = render(
      <PodcastSubscriptionAction
        title="Daily English"
        isSubscribed={false}
        onSubscribe={onSubscribe}
      />,
    );

    fireEvent.press(view.getByLabelText("Subscribe to Daily English"));

    expect(view.getByText("Subscribe")).toBeTruthy();
    expect(onSubscribe).toHaveBeenCalledTimes(1);
  });
});
