import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (globalThis as typeof globalThis & { __DEV__?: boolean }).__DEV__ = true;
});

vi.stubGlobal("React", React);
vi.stubGlobal("__DEV__", true);

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  const FlatList = React.forwardRef<any, any>((props, ref) =>
    React.createElement(
      "FlatList",
      { ...props, ref },
      typeof props.ListHeaderComponent === "function"
        ? React.createElement(props.ListHeaderComponent)
        : props.ListHeaderComponent,
      (props.data || []).map((item: any, index: number) =>
        React.createElement(
          React.Fragment,
          { key: item.id || index },
          props.renderItem({ item, index }),
        ),
      ),
      typeof props.ListFooterComponent === "function"
        ? React.createElement(props.ListFooterComponent)
        : props.ListFooterComponent,
    ),
  );
  FlatList.displayName = "FlatList";

  return {
    ActivityIndicator: createHostComponent("ActivityIndicator"),
    FlatList,
    Image: createHostComponent("Image"),
    StyleSheet: { create: (styles: unknown) => styles },
    Text: createHostComponent("Text"),
    TextInput: createHostComponent("TextInput"),
    TouchableOpacity: createHostComponent("TouchableOpacity"),
    View: createHostComponent("View"),
  };
});

vi.mock("lucide-react-native", () => ({
  AlertCircle: (props: unknown) => React.createElement("AlertCircle", props),
  BookOpen: (props: unknown) => React.createElement("BookOpen", props),
  Check: (props: unknown) => React.createElement("Check", props),
  CheckCircle2: (props: unknown) => React.createElement("CheckCircle2", props),
  CloudOff: (props: unknown) => React.createElement("CloudOff", props),
  Download: (props: unknown) => React.createElement("Download", props),
  ExternalLink: (props: unknown) => React.createElement("ExternalLink", props),
  Heart: (props: unknown) => React.createElement("Heart", props),
  Info: (props: unknown) => React.createElement("Info", props),
  ListPlus: (props: unknown) => React.createElement("ListPlus", props),
  MinusCircle: (props: unknown) => React.createElement("MinusCircle", props),
  Music: (props: unknown) => React.createElement("Music", props),
  Pause: (props: unknown) => React.createElement("Pause", props),
  Play: (props: unknown) => React.createElement("Play", props),
  Plus: (props: unknown) => React.createElement("Plus", props),
  RefreshCw: (props: unknown) => React.createElement("RefreshCw", props),
  RotateCcw: (props: unknown) => React.createElement("RotateCcw", props),
  Search: (props: unknown) => React.createElement("Search", props),
  Trash2: (props: unknown) => React.createElement("Trash2", props),
}));

vi.mock("expo-linking", () => ({
  openURL: vi.fn(),
}));

vi.mock("@lumoralingo/store", () => ({
  useDownloadStore: (selector: any) =>
    selector({ downloads: {}, activeDownloads: {} }),
}));

vi.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => "test-scope",
}));

vi.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => value || undefined,
}));

vi.mock("../../services/DownloadService", () => ({
  downloadService: {
    cancelDownload: vi.fn(),
    deleteDownload: vi.fn(),
    downloadEpisode: vi.fn(),
    retryDownload: vi.fn(),
  },
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const originalConsoleError = console.error;
const consoleErrorSpy = vi
  .spyOn(console, "error")
  .mockImplementation((...args: Parameters<typeof console.error>) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("react-test-renderer is deprecated")
    ) {
      return;
    }
    originalConsoleError(...args);
  });

afterAll(() => {
  consoleErrorSpy.mockRestore();
});

import { PodcastDetailView } from "./PodcastDetailView";

const renderTree = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(element);
  });
  return tree;
};

describe("PodcastDetailView loading playback state", () => {
  it("shows a spinner on the current episode cover while playback is buffering", () => {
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

    const tree = renderTree(
      <PodcastDetailView
        {...({
          data,
          isCurrentEpisodeBuffering: true,
          isCurrentEpisodePlaying: false,
          currentEpisodeId: episode.id,
          onPlayEpisode: vi.fn(),
          onProgressFilterChange: vi.fn(),
          progressFilter: "all",
        } as any)}
      />,
    );

    expect(tree.root.findAllByType("ActivityIndicator").length).toBeGreaterThan(
      0,
    );
  });
});
