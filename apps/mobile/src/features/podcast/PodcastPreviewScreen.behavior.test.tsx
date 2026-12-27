import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
} from "@testing-library/react-native/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";

import PodcastPreviewScreen from "../../../app/podcast/preview";

const fixture = vi.hoisted(() => ({
  addFavorite: vi.fn(),
  removeFavorite: vi.fn(),
  favoriteIds: [] as number[],
  failure: null as unknown,
  focusEffects: new Set<() => void | (() => void)>(),
  hasError: false,
  refetch: vi.fn(),
}));

const previewData = {
  feed: {
    id: 7,
    title: "Preview feed",
    rss_url: "https://example.com/feed.xml",
  },
  is_subscribed: false,
  total_episodes: 2,
  episodes: [
    {
      id: 41,
      guid: "unfinished-episode",
      title: "Unfinished episode",
      audio_url: "https://example.com/unfinished.mp3",
      is_finished: false,
    },
    {
      id: 42,
      guid: "finished-episode",
      title: "Finished episode",
      audio_url: "https://example.com/finished.mp3",
      is_finished: true,
    },
  ],
};

vi.mock("@noquitlingo/shared", () => ({
  useFavoriteEpisodeIds: () => ({ ids: fixture.favoriteIds }),
  usePodcastMutations: () => ({
    addFavorite: fixture.addFavorite,
    removeFavorite: fixture.removeFavorite,
  }),
  usePodcastPreview: () => ({
    data: previewData,
    isLoading: false,
    hasError: fixture.hasError,
    failure: fixture.failure,
    refetch: fixture.refetch,
  }),
}));

vi.mock("expo-router", async () => {
  const ReactModule = await import("react");
  return {
    useIsFocused: () => true,
    useFocusEffect: (callback: () => void | (() => void)) => {
      const callbackRef = ReactModule.useRef(callback);
      callbackRef.current = callback;
      ReactModule.useEffect(() => {
        const invoke = () => callbackRef.current();
        fixture.focusEffects.add(invoke);
        const cleanup = invoke();
        return () => {
          fixture.focusEffects.delete(invoke);
          if (typeof cleanup === "function") cleanup();
        };
      }, []);
    },
    useLocalSearchParams: () => ({ rss_url: previewData.feed.rss_url }),
    useRouter: () => ({ back: vi.fn(), push: vi.fn() }),
    Stack: { Screen: () => null },
  };
});

vi.mock("lucide-react-native", () => ({ ChevronLeft: () => null }));

vi.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => "preview-scope",
}));

vi.mock("../../components/podcast/podcastStyles", () => ({
  usePodcastStyles: () => ({ STYLE_BORDER_BOTTOM_DEFAULT: {} }),
}));

vi.mock("../../theme/mobileThemeContext", () => ({
  useMobileTheme: () => ({
    colors: { text: { primary: "#000000" } },
    surfaces: { page: {} },
    nativeWindFallbacks: { borderDefault: {} },
  }),
}));

vi.mock("../../components/podcast/PodcastDetailView", async () => {
  const { Text, TouchableOpacity, View } = await import("react-native");
  return {
    PodcastDetailView: (props: any) => (
      <View>
        <Text>{`filter:${props.progressFilter}`}</Text>
        {(["all", "unfinished", "finished"] as const).map((filter) => (
          <TouchableOpacity
            key={filter}
            accessibilityRole="tab"
            accessibilityLabel={filter}
            onPress={() => props.onProgressFilterChange(filter)}
          >
            <Text>{filter}</Text>
          </TouchableOpacity>
        ))}
        {props.data.episodes.map((episode: { id: number; title: string }) => {
          const saved = props.favoriteEpisodeIds?.has(episode.id);
          return (
            <View key={episode.id}>
              <Text>{episode.title}</Text>
              {props.onToggleFavorite ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={
                    saved
                      ? `Remove ${episode.title} from Favorites`
                      : `Add ${episode.title} to Favorites`
                  }
                  disabled={props.favoriteLoading?.[episode.id]}
                  onPress={() => props.onToggleFavorite(episode.id, !saved)}
                />
              ) : null}
            </View>
          );
        })}
      </View>
    ),
  };
});

vi.mock("./PodcastPlaylistModal", () => ({ PodcastPlaylistModal: () => null }));
vi.mock("./PodcastSubscribeButton", () => ({
  PodcastSubscribeButton: () => null,
}));

vi.mock("../../utils/podcastPlaylists", () => ({
  addEpisodeToPlaylist: vi.fn(),
  createPlaylistWithEpisode: vi.fn(),
  getPlaylists: vi.fn(),
}));

vi.mock("../../components/ui/nativeDialog", () => ({
  showNativeAlert: vi.fn(),
}));
vi.mock("../../lib/mobileHaptics", () => ({ playMobileHaptic: vi.fn() }));

vi.mock("../../utils/mobileActionFailure", () => ({
  getMobileActionFailureFeedback: vi.fn(),
  reportMobileActionFailure: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  fixture.addFavorite.mockReset().mockResolvedValue(undefined);
  fixture.removeFavorite.mockReset().mockResolvedValue(undefined);
  fixture.favoriteIds = [];
  fixture.failure = null;
  fixture.focusEffects.clear();
  fixture.hasError = false;
  fixture.refetch.mockResolvedValue(undefined);
});

describe("mobile podcast search preview", () => {
  it("saves and removes individual episodes without subscribing to the feed", async () => {
    fixture.favoriteIds = [41];
    let finishAdd!: () => void;
    fixture.addFavorite.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishAdd = resolve;
      }),
    );
    const { rerender } = render(<PodcastPreviewScreen />);
    const add = () =>
      screen.getByLabelText("Add Finished episode to Favorites");
    const remove = () =>
      screen.getByLabelText("Remove Unfinished episode from Favorites");

    fireEvent.press(add());
    expect(fixture.addFavorite).toHaveBeenCalledWith(42, {
      title: "Finished episode",
      feedId: 7,
      feedTitle: "Preview feed",
      record: { episode: previewData.episodes[1], feed: previewData.feed },
    });
    expect(add().props.disabled).toBe(true);
    await act(async () => fireEvent.press(remove()));
    expect(fixture.removeFavorite).toHaveBeenCalledWith(41, {
      title: "Unfinished episode",
      feedId: 7,
      feedTitle: "Preview feed",
    });

    await act(async () => finishAdd());
    fixture.favoriteIds = [42];
    rerender(<PodcastPreviewScreen />);
    expect(
      screen.getByLabelText("Remove Finished episode from Favorites"),
    ).toBeTruthy();
    expect(
      screen.getByLabelText("Add Unfinished episode to Favorites"),
    ).toBeTruthy();
  });

  it("changes the visible episode set for finished, unfinished, and all", () => {
    render(<PodcastPreviewScreen />);

    expect(screen.getByText("Unfinished episode")).toBeTruthy();
    expect(screen.getByText("Finished episode")).toBeTruthy();

    fireEvent.press(screen.getByLabelText("finished"));
    expect(screen.getByText("filter:finished")).toBeTruthy();
    expect(screen.queryByText("Unfinished episode")).toBeNull();
    expect(screen.getByText("Finished episode")).toBeTruthy();

    fireEvent.press(screen.getByLabelText("unfinished"));
    expect(screen.getByText("filter:unfinished")).toBeTruthy();
    expect(screen.getByText("Unfinished episode")).toBeTruthy();
    expect(screen.queryByText("Finished episode")).toBeNull();

    fireEvent.press(screen.getByLabelText("all"));
    expect(screen.getByText("filter:all")).toBeTruthy();
    expect(screen.getByText("Unfinished episode")).toBeTruthy();
    expect(screen.getByText("Finished episode")).toBeTruthy();
  });

  it("refreshes progress after returning from episode playback", async () => {
    render(<PodcastPreviewScreen />);

    expect(fixture.refetch).not.toHaveBeenCalled();
    expect(fixture.focusEffects.size).toBe(1);

    await act(async () => {
      for (const focus of fixture.focusEffects) focus();
    });

    expect(fixture.refetch).toHaveBeenCalledTimes(1);
  });

  it("retains preview episodes when a return refresh fails", () => {
    fixture.hasError = true;
    fixture.failure = new TypeError("offline");

    render(<PodcastPreviewScreen />);

    expect(screen.getByText("Unfinished episode")).toBeTruthy();
    expect(screen.getByText("Finished episode")).toBeTruthy();
    expect(screen.getByLabelText("finished")).toBeTruthy();
  });
});
