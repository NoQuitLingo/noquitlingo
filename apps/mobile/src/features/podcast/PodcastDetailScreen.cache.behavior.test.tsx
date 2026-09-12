import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import PodcastDetailScreen from "../../../app/podcast/[id]";
import { message } from "@lumoralingo/i18n";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "../../components/ui/nativeNotice";

const fixture = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  request: vi.fn(),
  resolve: vi.fn(),
  play: vi.fn(),
  download: vi.fn(),
  intensive: vi.fn(),
  push: vi.fn(),
  subscribe: vi.fn(),
  refreshFeed: vi.fn(),
  getFeed: vi.fn(),
  alert: vi.fn(),
  nowOffset: 0,
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => fixture.cache,
}));
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  authFetch: fixture.request,
  podcastApi: { getFeed: fixture.getFeed, refreshFeed: fixture.refreshFeed },
}));
vi.mock("@lumoralingo/shared", async (original) => ({
  ...(await original<typeof import("@lumoralingo/shared")>()),
  useFavoriteEpisodeIds: () => ({ ids: [] }),
  usePodcastMutations: () => ({
    subscribe: fixture.subscribe,
    addFavorite: vi.fn(),
    removeFavorite: vi.fn(),
    isSubscribing: false,
  }),
}));
vi.mock("@lumoralingo/store", () => ({
  usePodcastStore: (selector: (state: object) => unknown) =>
    selector({ currentEpisode: null, isPlaying: false, isBuffering: false }),
  selectCurrentEpisode: (state: { currentEpisode: null }) =>
    state.currentEpisode,
  selectIsPlaying: (state: { isPlaying: false }) => state.isPlaying,
}));
vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "7" }),
  useRouter: () => ({
    push: fixture.push,
    back: vi.fn(),
    canGoBack: () => true,
    replace: vi.fn(),
  }),
  Stack: { Screen: () => null },
}));
vi.mock("lucide-react-native", () => ({ ChevronLeft: () => null }));
vi.mock("../../services/AudioService", () => ({
  audioService: { playEpisode: fixture.play },
}));
vi.mock("../../services/DownloadService", () => ({
  downloadService: { downloadEpisode: fixture.download },
}));
vi.mock("./resolvePodcastReadAction", () => ({
  resolvePodcastReadAction: fixture.resolve,
}));
vi.mock("./usePodcastIntensiveListeningAction", () => ({
  usePodcastIntensiveListeningAction: () => ({
    openIntensiveListening: fixture.intensive,
  }),
}));
vi.mock("./PodcastPlaylistModal", () => ({ PodcastPlaylistModal: () => null }));
vi.mock("../../utils/podcastPlaylists", () => ({
  getPlaylists: vi.fn(),
  addEpisodeToPlaylist: vi.fn(),
  createPlaylistWithEpisode: vi.fn(),
}));
vi.mock("../../utils/podcastFeedAccess", () => ({
  recordPodcastFeedAccess: vi.fn(),
}));
vi.mock("../../components/ui/nativeDialog", () => ({
  showNativeAlert: fixture.alert,
}));
vi.mock("../../utils/mobileActionFailure", () => ({
  getMobileActionFailureFeedback: () => ({
    title: "Unavailable",
    message: "Try again",
  }),
  reportMobileActionFailure: vi.fn(),
}));
vi.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => "download-scope",
}));
vi.mock("../../components/podcast/PodcastDetailView", async () => {
  const { Text, View, TouchableOpacity } = await import("react-native");
  return {
    PodcastDetailView: (props: any) => (
      <View>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Refresh podcast"
          onPress={props.onRefresh}
        >
          <Text>Refresh</Text>
        </TouchableOpacity>
        {props.data.episodes.map((episode: any) => (
          <View key={episode.id}>
            <Text>{episode.title}</Text>
            <Text>{`preview:${episode.position_seconds}`}</Text>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={`Play ${episode.id}`}
              onPress={() => props.onPlayEpisode(episode)}
            >
              <Text>Play</Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={`Download ${episode.id}`}
              onPress={() => props.onDownloadEpisode(episode)}
            >
              <Text>Download</Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={`Intensive ${episode.id}`}
              onPress={() => props.onIntensiveEpisode(episode)}
            >
              <Text>Intensive</Text>
            </TouchableOpacity>
          </View>
        ))}
        {props.onSubscribe ? (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Subscribe"
            onPress={props.onSubscribe}
          >
            <Text>Subscribe</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    ),
  };
});

const scopeA = JSON.stringify(["https://a.test", "account-1"]);
const scopeB = JSON.stringify(["https://b.test", "account-1"]);
const current = {
  id: 1,
  guid: "one",
  title: "Episode one",
  audio_url: "https://audio.test/1?signature=current",
  position_seconds: 90,
  is_finished: false,
  transcript_status: "completed",
};
const body = () => ({
  feed: {
    id: 7,
    title: "Feed seven",
    rss_url: "https://feed.test/rss?token=private",
  },
  total_episodes: 1,
  is_subscribed: false,
  episodes: [{ ...current, position_seconds: 12 }],
});
const clients: QueryClient[] = [];
function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <PodcastDetailScreen />
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  resetNativeNoticesForTests();
  fixture.refreshFeed.mockReset().mockResolvedValue({ new_episodes: 0 });
  fixture.nowOffset = 0;
  notifyManager.setScheduler(queueMicrotask);
  fixture.cache = new ClientReadCache(createMemoryCacheStorage(), {
    now: () => Date.now() + fixture.nowOffset,
  });
  fixture.cache.setScope(scopeA);
  fixture.request.mockImplementation(async (path) =>
    Response.json(
      path.includes("transcription-jobs/batch") ? { jobs: {} } : body(),
    ),
  );
  fixture.resolve.mockResolvedValue(current);
  fixture.getFeed.mockResolvedValue(body());
  fixture.subscribe.mockResolvedValue(undefined);
});
afterEach(() => {
  fixture.cache.dispose();
  clients.splice(0).forEach((client) => client.clear());
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
});

describe("mobile podcast feed read-cache integration", () => {
  it("shows persisted metadata before pending network validation and hides expired state actions", async () => {
    const first = mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    await first.unmountAsync();
    fixture.nowOffset = 16 * 60_000;
    fixture.request.mockImplementation(() => new Promise(() => {}));
    mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    expect(screen.getByText("preview:0")).toBeTruthy();
    expect(screen.queryByLabelText("Subscribe")).toBeNull();
    expect(fixture.request).toHaveBeenCalledTimes(6);
  });
  it("resolves live playback metadata and never seeds autoplay with preview progress", async () => {
    mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    fireEvent.press(screen.getByLabelText("Play 1"));
    await waitFor(() => expect(fixture.play).toHaveBeenCalled());
    expect(fixture.play.mock.calls[0][0]).toEqual(current);
    expect(fixture.play.mock.calls[0][3]).not.toHaveProperty("queue");
    expect(fixture.push.mock.invocationCallOrder[0]).toBeLessThan(
      fixture.play.mock.invocationCallOrder[0],
    );
    fireEvent.press(screen.getByLabelText("Download 1"));
    await waitFor(() => expect(fixture.download).toHaveBeenCalledWith(current));
    expect(fixture.resolve.mock.calls[1][1].allowDownloadedAudio).toBe(false);
  });
  it("opens a cached completed transcript without live episode resolution or media commands", async () => {
    const first = mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    await first.unmountAsync();
    fixture.nowOffset = 16 * 60_000;
    fixture.request.mockRejectedValue(new TypeError("offline"));
    fixture.resolve.mockRejectedValue(new TypeError("offline"));
    mount();
    await waitFor(() =>
      expect(screen.getByLabelText("Intensive 1")).toBeTruthy(),
    );
    expect(screen.queryByText("Try Again")).toBeNull();
    fireEvent.press(screen.getByLabelText("Intensive 1"));
    await waitFor(() =>
      expect(fixture.push).toHaveBeenCalledWith("/player/podcast/1"),
    );
    expect(fixture.resolve).not.toHaveBeenCalled();
    expect(fixture.intensive).not.toHaveBeenCalled();
    expect(fixture.play).not.toHaveBeenCalled();
    expect(fixture.download).not.toHaveBeenCalled();
    expect(fixture.alert).not.toHaveBeenCalled();
  });
  it("resolves current episode data before an incomplete transcript command", async () => {
    fixture.request.mockImplementation(async (path) =>
      Response.json(
        path.includes("transcription-jobs/batch")
          ? { jobs: {} }
          : {
              ...body(),
              episodes: [{ ...current, transcript_status: "none" }],
            },
      ),
    );
    mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    fireEvent.press(screen.getByLabelText("Intensive 1"));
    await waitFor(() =>
      expect(fixture.intensive).toHaveBeenCalledWith(current),
    );
    expect(fixture.resolve).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        expectedScope: scopeA,
        allowDownloadedAudio: true,
        signal: expect.any(AbortSignal),
      }),
    );
    expect(fixture.push).not.toHaveBeenCalled();
  });
  it("does not expose transcript entry after the catalog display lease expires", async () => {
    const first = mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    await first.unmountAsync();
    fixture.nowOffset = 25 * 60 * 60_000;
    fixture.request.mockRejectedValue(new TypeError("offline"));
    mount();
    await waitFor(() => expect(screen.getByText("Try Again")).toBeTruthy());
    expect(screen.queryByLabelText("Intensive 1")).toBeNull();
    expect(fixture.push).not.toHaveBeenCalled();
  });
  it("rejects a late action after account A to B to A even when user IDs match", async () => {
    let finish!: (value: typeof current) => void;
    fixture.resolve.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    fireEvent.press(screen.getByLabelText("Play 1"));
    fixture.request.mockImplementation(() => new Promise(() => {}));
    await act(async () => {
      fixture.cache.setScope(scopeB);
    });
    expect(screen.queryByText("Episode one")).toBeNull();
    await act(async () => {
      fixture.cache.setScope(scopeA);
      finish(current);
    });
    expect(fixture.play).not.toHaveBeenCalled();
    expect(fixture.push).not.toHaveBeenCalled();
  });
  it("keeps only the newest play intent when episode resolution returns out of order", async () => {
    const finish: Array<(value: typeof current) => void> = [];
    fixture.resolve.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish.push(resolve);
        }),
    );
    mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    fireEvent.press(screen.getByLabelText("Play 1"));
    fireEvent.press(screen.getByLabelText("Play 1"));
    await act(async () => {
      finish[1](current);
      finish[0]({ ...current, position_seconds: 4 });
    });
    expect(fixture.play).toHaveBeenCalledTimes(1);
    expect(fixture.play.mock.calls[0][0].position_seconds).toBe(90);
  });
  it("keeps cached rows on transport failure but clears them on a confirmed denial", async () => {
    const first = mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    await first.unmountAsync();
    fixture.nowOffset = 6 * 60_000;
    fixture.request.mockRejectedValue(new TypeError("offline"));
    mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    await waitFor(() =>
      expect(fixture.request.mock.calls.length).toBeGreaterThan(2),
    );
    expect(screen.queryByText("Try Again")).toBeNull();
    expect(getActiveNativeNotice()).toBeNull();
    expect(
      screen.queryByText(
        "We couldn't refresh this podcast. The current episode list is still available. Try again.",
      ),
    ).toBeNull();
    fireEvent.press(screen.getByLabelText("Refresh podcast"));
    await waitFor(() =>
      expect(getActiveNativeNotice()?.message).toEqual(
        message("common:refreshFailures.podcast"),
      ),
    );
    expect(fixture.alert).not.toHaveBeenCalled();
    expect(
      screen.queryByText(
        "We couldn't load this podcast. Check your connection and try again.",
      ),
    ).toBeNull();
    fixture.request.mockImplementation(
      async () => new Response(null, { status: 403 }),
    );
    fireEvent.press(screen.getByLabelText("Refresh podcast"));
    await waitFor(() => expect(screen.queryByText("Episode one")).toBeNull());
    expect(screen.queryByLabelText("Intensive 1")).toBeNull();
    expect(
      screen.getByText(
        "We couldn't load this podcast. Check your connection and try again.",
      ),
    ).toBeTruthy();
  });
});
