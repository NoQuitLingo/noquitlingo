import React from "react";
import { ScrollView } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useDownloadStore } from "@lumoralingo/store";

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
    Headphones: Icon,
    Info: Icon,
    ListPlus: Icon,
    MinusCircle: Icon,
    Pause: Icon,
    Play: Icon,
    Plus: Icon,
    RefreshCw: Icon,
    RotateCcw: Icon,
    Search: Icon,
  };
});

jest.mock("expo-linking", () => ({
  openURL: jest.fn(),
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
  title: "Hydrated offline episode",
  audio_url: "https://example.com/audio.mp3",
  duration_seconds: 600,
  transcript_status: "none",
};

const detail = {
  feed: {
    id: 7,
    title: "Hydration test podcast",
    rss_url: "https://example.com/feed.xml",
  },
  episodes: [episode],
  is_subscribed: false,
};

describe("PodcastDetailView download hydration", () => {
  beforeEach(() => {
    useDownloadStore.setState({ downloads: {}, activeDownloads: {} });
  });

  afterEach(() => {
    act(() => {
      useDownloadStore.setState({ downloads: {}, activeDownloads: {} });
    });
  });

  it("updates an already rendered episode when persisted downloads hydrate", async () => {
    const view = render(
      <PodcastDetailView
        data={detail as never}
        onPlayEpisode={jest.fn()}
        progressFilter="all"
        onProgressFilterChange={jest.fn()}
      />,
    );

    fireEvent(view.UNSAFE_getByType(ScrollView), "layout", {
      nativeEvent: {
        layout: { height: 800, width: 390, x: 0, y: 0 },
      },
    });

    expect(await screen.findByText("Hydrated offline episode")).toBeTruthy();
    expect(screen.queryByText("Offline")).toBeNull();

    await act(async () => {
      useDownloadStore.setState({
        downloads: {
          "test-scope:42": {
            episode: episode as never,
            localPath: "file:///podcasts/42.mp3",
            size: 1024,
            downloadedAt: 1,
            scopeId: "test-scope",
          },
        },
      });
    });

    expect(screen.getByText("1 offline")).toBeTruthy();
    expect(screen.getByText(/Offline/)).toBeTruthy();
  });
});
