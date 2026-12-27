import React from "react";
import {
  ActivityIndicator,
  ScrollView,
  Text,
  View,
  StyleSheet,
} from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { useDownloadStore, usePodcastStore } from "@noquitlingo/store";

import { colorTokensByTheme } from "../../styles/tokens";
import {
  dismissActiveNativeDialog,
  getActiveNativeDialog,
  resetNativeDialogsForTests,
} from "../ui/nativeDialog";
import { downloadService } from "../../services/DownloadService";
import { PodcastDetailView, PodcastEpisodeRow } from "./PodcastDetailView";

jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    AlertCircle: Icon,
    BookOpen: Icon,
    BookOpenText: Icon,
    Check: Icon,
    CheckCircle2: Icon,
    Icon: ({ icon }: { icon: { name: string } }) => {
      const ReactRuntime = require("react");
      const { View } = require("react-native");
      return ReactRuntime.createElement(View, {
        testID: icon.name,
      });
    },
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

const mockArtworkRender = jest.fn();
jest.mock("../../features/podcast/PodcastArtworkImage", () => {
  const ReactRuntime = require("react");
  const { View } = require("react-native");
  return {
    PodcastArtworkImage: (props: unknown) => {
      mockArtworkRender(props);
      return ReactRuntime.createElement(View, props);
    },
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

describe("PodcastEpisodeRow isolated download action", () => {
  it("does not rebuild row artwork on live progress ticks, but keeps replaced actions current", () => {
    const oldPlay = jest.fn();
    const nextPlay = jest.fn();
    const props = {
      item: episode as never,
      currentEpisodeId: episode.id,
      isCurrentEpisode: true,
      isCurrentEpisodePlaying: true,
      isCurrentEpisodeBuffering: false,
      isOffline: false,
    };
    const priorPlayback = usePodcastStore.getState();
    usePodcastStore.setState({
      currentEpisode: episode as never,
      position: 0,
      duration: 600000,
    });
    const view = render(
      <PodcastEpisodeRow {...props} onPlayEpisode={oldPlay} />,
    );
    const work = mockArtworkRender.mock.calls.length;
    expect(work).toBeGreaterThan(0);
    act(() => {
      usePodcastStore.setState({ position: 12000, duration: 600000 });
    });
    act(() => {
      usePodcastStore.setState({ position: 15000 });
    });
    expect(mockArtworkRender).toHaveBeenCalledTimes(work);
    expect(
      view
        .UNSAFE_getAllByType(View)
        .some((node) => StyleSheet.flatten(node.props.style)?.width === "2.5%"),
    ).toBe(true);
    view.rerender(<PodcastEpisodeRow {...props} onPlayEpisode={nextPlay} />);
    fireEvent.press(
      screen.getByTestId(
        `podcast-detail-episode-row-${episode.id}-artwork-action`,
      ),
    );
    expect(oldPlay).not.toHaveBeenCalled();
    expect(nextPlay).toHaveBeenCalledWith(episode);
    act(() => {
      usePodcastStore.setState(priorPlayback);
    });
  });
  it("cancels an active transfer immediately without asking to delete saved audio", () => {
    render(
      <PodcastEpisodeRow
        item={episode as never}
        isOffline={false}
        isCurrentEpisode={false}
        isCurrentEpisodePlaying={false}
        isCurrentEpisodeBuffering={false}
        activeDownload={{ status: "downloading" }}
        onPlayEpisode={jest.fn()}
      />,
    );
    fireEvent.press(
      screen.getByLabelText(`Cancel download for ${episode.title}`),
    );
    expect(downloadService.cancelDownload).toHaveBeenCalledWith(42);
    expect(getActiveNativeDialog()).toBeNull();
  });
  it("refreshes the preview icon and handler without invoking the download service", () => {
    const onPress = jest.fn();
    const props = {
      item: episode as never,
      isOffline: true,
      isCurrentEpisode: false,
      isCurrentEpisodePlaying: false,
      isCurrentEpisodeBuffering: false,
      onPlayEpisode: jest.fn(),
    };
    const view = render(
      <PodcastEpisodeRow
        {...props}
        downloadActionOverride={{
          key: "preview",
          accessibilityLabel: "Preview saved state",
          icon: <Text>Candidate A</Text>,
          onPress,
        }}
      />,
    );
    fireEvent.press(
      screen.getByRole("button", { name: "Preview saved state" }),
    );
    expect(onPress).toHaveBeenCalledTimes(1);
    view.rerender(
      <PodcastEpisodeRow
        {...props}
        downloadActionOverride={{
          key: "preview",
          accessibilityLabel: "Preview saved state",
          icon: <Text>Candidate B</Text>,
          onPress,
        }}
      />,
    );
    expect(screen.queryByText("Candidate A")).toBeNull();
    expect(screen.getByText("Candidate B")).toBeTruthy();
    expect(getActiveNativeDialog()).toBeNull();
    expect(downloadService.deleteDownload).not.toHaveBeenCalled();
    expect(downloadService.downloadEpisode).not.toHaveBeenCalled();
  });
});

describe("PodcastDetailView download hydration", () => {
  beforeEach(() => {
    useDownloadStore.setState({ downloads: {}, activeDownloads: {} });
  });

  afterEach(() => {
    act(() => {
      resetNativeDialogsForTests();
      useDownloadStore.setState({ downloads: {}, activeDownloads: {} });
    });
  });

  it("keeps finished styling and actions without completion or transcript labels", () => {
    const finishedDetail = {
      ...detail,
      episodes: [{ ...episode, is_finished: true }],
    };
    const props = {
      data: finishedDetail as never,
      onPlayEpisode: jest.fn(),
      onIntensiveEpisode: jest.fn(),
      canTranscribe: true,
      onProgressFilterChange: jest.fn(),
    };
    const view = render(<PodcastDetailView {...props} progressFilter="all" />);
    fireEvent(view.UNSAFE_getByType(ScrollView), "layout", {
      nativeEvent: {
        layout: { height: 800, width: 390, x: 0, y: 0 },
      },
    });

    for (const state of [
      { progressFilter: "all", transcript: "none" },
      {
        progressFilter: "finished",
        transcript: "processing",
        isUpdating: true,
      },
      { progressFilter: "finished", transcript: "failed" },
      { progressFilter: "all", transcript: "completed" },
    ] as const) {
      view.rerender(
        <PodcastDetailView
          {...props}
          progressFilter={state.progressFilter}
          isUpdating={"isUpdating" in state && state.isUpdating}
          transcriptStatus={{ [episode.id]: state.transcript }}
        />,
      );
      expect(
        screen.getByText(episode.title, { includeHiddenElements: true }),
      ).toHaveStyle({ color: colorTokensByTheme.light.text.muted });
      expect(
        screen.queryByText(
          /Completed|No Transcript|Transcript Failed|Transcript Ready|Transcribing/i,
          { includeHiddenElements: true },
        ),
      ).toBeNull();
    }

    expect(screen.getByText("10 min")).toBeOnTheScreen();
    fireEvent.press(
      screen.getByTestId(
        `podcast-detail-episode-row-${episode.id}-action-intensive`,
      ),
    );
    expect(props.onIntensiveEpisode).toHaveBeenCalledWith(
      finishedDetail.episodes[0],
    );
  });

  it("shows preparation only on the targeted episode and hands off to job status", () => {
    const other = {
      ...episode,
      id: 43,
      guid: "episode-43",
      title: "Other episode",
    };
    const props = {
      data: { ...detail, episodes: [episode, other] } as never,
      onPlayEpisode: jest.fn(),
      onIntensiveEpisode: jest.fn(),
      canTranscribe: true,
      progressFilter: "all" as const,
      onProgressFilterChange: jest.fn(),
    };
    const view = render(<PodcastDetailView {...props} />);
    fireEvent(view.UNSAFE_getByType(ScrollView), "layout", {
      nativeEvent: {
        layout: { height: 800, width: 390, x: 0, y: 0 },
      },
    });

    view.rerender(
      <PodcastDetailView
        {...props}
        preparingTranscriptEpisodeIds={new Set([episode.id])}
      />,
    );
    const action = { name: `Open ${episode.title} in Intensive Listening` };
    const preparing = screen.getByRole("button", {
      ...action,
      busy: true,
      disabled: true,
    });
    expect(within(preparing).UNSAFE_getByType(ActivityIndicator)).toBeTruthy();
    fireEvent.press(
      screen.getByRole("button", {
        name: `Open ${other.title} in Intensive Listening`,
        busy: false,
      }),
    );
    expect(props.onIntensiveEpisode).toHaveBeenCalledWith(other);

    view.rerender(
      <PodcastDetailView
        {...props}
        canTranscribe={false}
        transcriptStatus={{ [episode.id]: "processing" }}
      />,
    );
    expect(
      screen.queryByRole("button", {
        name: `Open ${other.title} in Intensive Listening`,
      }),
    ).toBeNull();
    const processing = screen.getByRole("button", {
      ...action,
      busy: true,
      disabled: false,
    });
    expect(within(processing).UNSAFE_getByType(ActivityIndicator)).toBeTruthy();
    fireEvent.press(processing);
    expect(props.onIntensiveEpisode).toHaveBeenLastCalledWith(episode);
  });

  it("switches from immediate download to confirmed removal when offline status hydrates in Finished", async () => {
    const onDownloadEpisode = jest.fn();
    const view = render(
      <PodcastDetailView
        data={
          {
            ...detail,
            feed: { ...detail.feed, image_url: "https://media.test/feed.jpg" },
            episodes: [
              {
                ...episode,
                image_url: "https://media.test/episode.jpg",
                is_finished: true,
              },
            ],
          } as never
        }
        onPlayEpisode={jest.fn()}
        onDownloadEpisode={onDownloadEpisode}
        progressFilter="finished"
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
    fireEvent.press(screen.getByLabelText(`Download ${episode.title}`));
    expect(onDownloadEpisode).toHaveBeenCalledTimes(1);
    expect(getActiveNativeDialog()).toBeNull();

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

    expect(screen.queryByText("1 offline")).toBeNull();
    expect(screen.queryByText("Episodes")).toBeNull();
    expect(screen.queryByText("Feed limit")).toBeNull();
    expect(screen.getByText(/Offline/)).toBeTruthy();
    expect(screen.getAllByTestId("download-check")).toHaveLength(1);
    fireEvent.press(
      screen.getByRole("button", {
        name: "Delete download for Hydrated offline episode",
      }),
    );
    expect(downloadService.deleteDownload).not.toHaveBeenCalled();
    expect(getActiveNativeDialog()).toMatchObject({
      role: "destructive",
      message: { values: { title: episode.title } },
      coverUri: "https://media.test/episode.jpg",
      coverFallbackUris: ["https://media.test/feed.jpg"],
    });
    await act(async () => dismissActiveNativeDialog(true));
    expect(downloadService.deleteDownload).toHaveBeenCalledTimes(1);
    expect(downloadService.deleteDownload).toHaveBeenCalledWith(42);
    expect(onDownloadEpisode).toHaveBeenCalledTimes(1);
  });
});
