import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { PodcastDetailView } from "./PodcastDetailView";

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
    Plus: Icon,
    RefreshCw: Icon,
    RotateCcw: Icon,
    Search: Icon,
  };
});

jest.mock("expo-linking", () => ({
  openURL: jest.fn(),
}));

jest.mock("@noquitlingo/store", () => ({
  useDownloadStore: (selector: (state: unknown) => unknown) =>
    selector({ downloads: {}, activeDownloads: {} }),
  usePodcastStore: (selector: (state: unknown) => unknown) =>
    selector({ currentEpisode: null, duration: 0, position: 0 }),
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

const detail = {
  feed: {
    id: 7,
    title: "Search test podcast",
    rss_url: "https://example.com/feed.xml",
  },
  episodes: [
    {
      id: 42,
      guid: "episode-42",
      title: "First episode",
      audio_url: "https://example.com/audio.mp3",
      duration_seconds: 600,
      transcript_status: "none",
    },
  ],
  is_subscribed: false,
};

function ControlledPodcastDetailView() {
  const [query, setQuery] = useState("");

  return (
    <PodcastDetailView
      data={detail as never}
      query={query}
      onQueryChange={setQuery}
      onPlayEpisode={jest.fn()}
      progressFilter="all"
      onProgressFilterChange={jest.fn()}
    />
  );
}

describe("PodcastDetailView controls", () => {
  it("keeps the native input mounted while typing and deleting", () => {
    render(<ControlledPodcastDetailView />);

    const input = screen.getByPlaceholderText("Search episodes by keyword");

    fireEvent.changeText(input, "a");
    const inputAfterTyping = screen.getByPlaceholderText(
      "Search episodes by keyword",
    );
    expect(inputAfterTyping === input).toBe(true);

    fireEvent.changeText(inputAfterTyping, "");
    expect(
      screen.getByPlaceholderText("Search episodes by keyword") === input,
    ).toBe(true);
  });

  it("exposes progress filters and reports the selected filter", () => {
    const onProgressFilterChange = jest.fn();

    render(
      <PodcastDetailView
        data={detail as never}
        onPlayEpisode={jest.fn()}
        progressFilter="all"
        onProgressFilterChange={onProgressFilterChange}
      />,
    );

    expect(screen.getByText("All")).toBeTruthy();
    expect(screen.getByText("Unfinished")).toBeTruthy();
    fireEvent.press(screen.getByText("Finished"));

    expect(onProgressFilterChange).toHaveBeenCalledWith("finished");
  });
});
