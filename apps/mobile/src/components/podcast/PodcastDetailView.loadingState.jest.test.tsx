import React from "react";
import { ActivityIndicator } from "react-native";
import { render } from "@testing-library/react-native";

import { PodcastDetailView } from "./PodcastDetailView";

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

const data = {
  feed: {
    id: 7,
    title: "Test Feed",
    image_url: "https://example.com/feed.jpg",
  },
  episodes: [episode],
  is_subscribed: true,
  total_episodes: 1,
};

const renderPodcastDetail = (props?: Record<string, unknown>) =>
  render(
    <PodcastDetailView
      {...({
        data,
        currentEpisodeId: episode.id,
        isCurrentEpisodeBuffering: false,
        isCurrentEpisodePlaying: false,
        onPlayEpisode: jest.fn(),
        onProgressFilterChange: jest.fn(),
        progressFilter: "all",
        ...props,
      } as any)}
    />,
  );

describe("PodcastDetailView loading playback state", () => {
  it("shows a spinner only on the current episode cover while buffering", () => {
    const bufferingView = renderPodcastDetail({
      isCurrentEpisodeBuffering: true,
    });
    expect(bufferingView.UNSAFE_getAllByType(ActivityIndicator).length).toBe(1);

    bufferingView.unmount();

    const nonBufferingView = renderPodcastDetail({
      isCurrentEpisodeBuffering: false,
    });
    expect(nonBufferingView.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(
      0,
    );

    nonBufferingView.unmount();

    const nonCurrentView = renderPodcastDetail({
      currentEpisodeId: 99,
      isCurrentEpisodeBuffering: true,
    });
    expect(nonCurrentView.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);
  });
});
