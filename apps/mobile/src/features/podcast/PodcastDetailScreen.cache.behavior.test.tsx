import React from "react";
import { Platform } from "react-native";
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
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import PodcastDetailScreen from "../../../app/podcast/[id]";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../test/localDataFixture";
let business: MobileLocalFixture;
let cacheStorage: ReturnType<typeof createMemoryCacheStorage>;
async function reopenBusiness() {
  clients.splice(0).forEach((client) => client.clear());
  fixture.cache.dispose();
  fixture.cache = new ClientReadCache(cacheStorage, {
    now: () => Date.now() + fixture.nowOffset,
  });
  fixture.cache.setScope(scopeA);
  await business.reopen(fixture.cache);
}
import { message } from "@noquitlingo/i18n";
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
  getEpisode: vi.fn(),
  alert: vi.fn(),
  nowOffset: 0,
  detailMounted: vi.fn(),
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => fixture.cache,
}));
vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  authFetch: fixture.request,
  podcastApi: {
    ...(await original<typeof import("@noquitlingo/api")>()).podcastApi,
    getFeed: fixture.getFeed,
    getEpisode: fixture.getEpisode,
    refreshFeed: fixture.refreshFeed,
  },
}));
vi.mock("@noquitlingo/shared", async (original) => ({
  ...(await original<typeof import("@noquitlingo/shared")>()),
  useFavoriteEpisodeIds: () => ({ ids: [] }),
  usePodcastMutations: () => ({
    subscribe: fixture.subscribe,
    addFavorite: vi.fn(),
    removeFavorite: vi.fn(),
    isSubscribing: false,
  }),
}));
vi.mock("../../lib/persistenceScope", () => ({
  getActiveMobilePersistenceScope: async () => ({
    scopeId: "download-scope",
    accountId: "account-1",
    backendBaseUrl: "https://a.test",
  }),
}));
vi.mock("@noquitlingo/store", () => ({
  useDownloadStore: { getState: () => ({ downloads: {} }) },
  useSettingsStore: {
    getState: () => ({ podcastProxyPlaybackEnabled: false }),
  },
  usePodcastStore: (selector: (state: object) => unknown) =>
    selector({ currentEpisode: null, isPlaying: false, isBuffering: false }),
  selectCurrentEpisode: (state: { currentEpisode: null }) =>
    state.currentEpisode,
  selectIsPlaying: (state: { isPlaying: false }) => state.isPlaying,
}));
vi.mock("expo-router", () => ({
  useIsFocused: () => true,
  useLocalSearchParams: () => ({ id: "7" }),
  useRouter: () => ({
    push: fixture.push,
    back: vi.fn(),
    canGoBack: () => true,
    replace: vi.fn(),
  }),
  Stack: { Screen: () => null },
}));
vi.mock("lucide-react-native", () => ({
  ChevronLeft: () => null,
  RefreshCw: () => null,
}));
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
  const { useEffect } = await import("react");
  return {
    PodcastDetailView: (props: any) => {
      useEffect(() => {
        fixture.detailMounted();
      }, []);
      return (
        <View>
          <Text>{`filter:${props.progressFilter}:${props.isUpdating ? "pending" : "ready"}`}</Text>
          {["all", "unfinished", "finished"].map((filter) => (
            <TouchableOpacity
              key={filter}
              accessibilityRole="tab"
              accessibilityLabel={filter}
              onPress={() => props.onProgressFilterChange(filter)}
            >
              <Text>{filter}</Text>
            </TouchableOpacity>
          ))}
          {props.updateFailed ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Retry filter"
              onPress={props.onRetryUpdate}
            >
              <Text>Retry filter</Text>
            </TouchableOpacity>
          ) : null}
          {props.channelAction}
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
                accessible
                accessibilityRole="button"
                accessibilityLabel={`Intensive ${episode.id}`}
                accessibilityState={{
                  busy: Boolean(
                    props.preparingTranscriptEpisodeIds?.has(episode.id),
                  ),
                }}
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
      );
    },
  };
});

const scopeA = createCacheScope("https://a.test", "account-1");
const scopeB = createCacheScope("https://b.test", "account-1");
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
  is_subscribed: true,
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
beforeEach(async () => {
  vi.clearAllMocks();
  resetNativeNoticesForTests();
  fixture.refreshFeed.mockReset().mockResolvedValue({ new_episodes: 0 });
  fixture.nowOffset = 0;
  notifyManager.setScheduler(queueMicrotask);
  cacheStorage = createMemoryCacheStorage();
  fixture.cache = new ClientReadCache(cacheStorage, {
    now: () => Date.now() + fixture.nowOffset,
  });
  fixture.cache.setScope(scopeA);
  business = await createMobileLocalFixture(fixture.cache);
  business.runtime.setAvailable(true);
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
  business.dispose();
  fixture.cache.dispose();
  clients.splice(0).forEach((client) => client.clear());
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
});

describe("mobile podcast feed read-cache integration", () => {
  it("retains the detail page during cold filter loads and ignores a late obsolete filter", async () => {
    mount();
    await waitFor(() => expect(screen.getByText("preview:12")).toBeTruthy());
    const waiting: Record<string, Array<(response: Response) => void>> = {};
    fixture.request.mockImplementation((path: string) => {
      const filter = new URL(path, "https://api.test").searchParams.get(
        "progress_filter",
      );
      if (!filter) return Promise.resolve(Response.json({ jobs: {} }));
      return new Promise<Response>((resolve) => {
        (waiting[filter] ??= []).push(resolve);
      });
    });
    fireEvent.press(screen.getByLabelText("finished"));
    expect(screen.getByText("filter:finished:pending")).toBeTruthy();
    expect(screen.getByText("Episode one")).toBeTruthy();
    expect(fixture.detailMounted).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(waiting.finished?.length).toBeGreaterThan(0));
    fireEvent.press(screen.getByLabelText("unfinished"));
    await waitFor(() => expect(waiting.unfinished?.length).toBeGreaterThan(0));
    await act(async () => {
      for (const resolve of waiting.unfinished)
        resolve(
          Response.json({
            ...body(),
            episodes: [{ ...current, title: "Unfinished result" }],
          }),
        );
    });
    await waitFor(() =>
      expect(screen.getByText("Unfinished result")).toBeTruthy(),
    );
    await act(async () => {
      for (const resolve of waiting.finished)
        resolve(
          Response.json({
            ...body(),
            episodes: [
              {
                ...current,
                title: "Obsolete finished result",
                is_finished: true,
              },
            ],
          }),
        );
    });
    expect(screen.queryByText("Obsolete finished result")).toBeNull();
    expect(screen.getByText("filter:unfinished:ready")).toBeTruthy();
    expect(fixture.detailMounted).toHaveBeenCalledTimes(1);
  });

  it("keeps a failed filter retry inside the mounted page but withdraws retained data on denial", async () => {
    mount();
    await waitFor(() => expect(screen.getByText("preview:12")).toBeTruthy());
    fixture.request.mockRejectedValue(new TypeError("offline"));
    fireEvent.press(screen.getByLabelText("finished"));
    await waitFor(() =>
      expect(screen.getByLabelText("Retry filter")).toBeTruthy(),
    );
    expect(screen.getByText("Episode one")).toBeTruthy();
    expect(fixture.detailMounted).toHaveBeenCalledTimes(1);
    fixture.request.mockResolvedValue(Response.json({}, { status: 403 }));
    fireEvent.press(screen.getByLabelText("Retry filter"));
    await waitFor(() => expect(screen.queryByText("Episode one")).toBeNull());
  });

  it("shows durable metadata and committed progress before pending validation after a SQLite reopen", async () => {
    const first = mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    await first.unmountAsync();
    fixture.nowOffset = 16 * 60_000;
    fixture.request.mockImplementation(() => new Promise(() => {}));
    await reopenBusiness();
    const acquired = fixture.request.mock.calls.length;
    expect(
      (
        await (
          await business.runtime.context()
        ).query({ collection: "podcast-episodes", ids: ["1"], limit: 1 })
      ).records,
    ).toHaveLength(1);
    business.runtime.setAvailable(true);
    mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    expect(screen.getByText("preview:12")).toBeTruthy();
    expect(screen.queryByLabelText("Subscribe")).toBeNull();
    await act(async () => business.runtime.setAvailable(true));
    await waitFor(() =>
      expect(
        fixture.request.mock.calls.some(
          ([path], index) =>
            index >= acquired && path.startsWith("/api/podcast/feed/7?"),
        ),
      ).toBe(true),
    );
  });
  it("plays a saved Unfinished match after a restart while the gateway is stalled", async ({
    onTestFinished,
  }) => {
    const previousPlatform = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    onTestFinished(() => {
      Object.assign(Platform, { OS: previousPlatform });
    });
    const { resolvePodcastReadAction } = await vi.importActual<
      typeof import("./resolvePodcastReadAction")
    >("./resolvePodcastReadAction");
    fixture.resolve.mockImplementationOnce(resolvePodcastReadAction);
    const saved = {
      ...current,
      audio_url: "https://publisher.test/episode.mp3",
      position_updated_at_ms: 1767225600000,
    };
    fixture.request.mockImplementation(async (path: string) =>
      Response.json(
        path.includes("transcription-jobs/batch")
          ? { jobs: {} }
          : { ...body(), episodes: [saved] },
      ),
    );
    const first = mount();
    await screen.findByText("Episode one");
    await first.unmountAsync();
    await reopenBusiness();
    fixture.request.mockImplementation(() => new Promise(() => {}));
    fixture.getEpisode.mockImplementation(() => new Promise(() => {}));
    business.runtime.setAvailable(true);
    mount();
    await screen.findByText("Episode one");
    fireEvent.press(screen.getByLabelText("unfinished"));
    await screen.findByText("filter:unfinished:ready");
    fireEvent.press(screen.getByLabelText("Play 1"));
    await waitFor(() => expect(fixture.play).toHaveBeenCalledOnce());
    expect(fixture.play).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 1,
        audio_url: saved.audio_url,
        position_seconds: 90,
      }),
      undefined,
      "normal",
      expect.objectContaining({
        mode: "channel",
        feedId: 7,
        sourceOrder: { progress_filter: "unfinished" },
      }),
    );
    expect(fixture.getEpisode).not.toHaveBeenCalled();
    expect(fixture.alert).not.toHaveBeenCalled();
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
    await waitFor(() =>
      expect(fixture.download).toHaveBeenCalledWith(current, true),
    );
    expect(fixture.resolve.mock.calls[1][1].allowDownloadedAudio).toBe(false);
  });
  it("opens a cached completed transcript without live episode resolution or media commands", async () => {
    const first = mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    await first.unmountAsync();
    fixture.nowOffset = 16 * 60_000;
    fixture.request.mockRejectedValue(new TypeError("offline"));
    fixture.resolve.mockRejectedValue(new TypeError("offline"));
    await reopenBusiness();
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
  it("acknowledges an incomplete transcript tap before resolving episode data", async () => {
    const untranscribed = { ...current, transcript_status: "none" };
    const metadata = Promise.withResolvers<typeof untranscribed>();
    const start = Promise.withResolvers<void>();
    fixture.resolve.mockReturnValueOnce(metadata.promise);
    fixture.intensive.mockReturnValueOnce(start.promise);
    fixture.request.mockImplementation(async (path) =>
      Response.json(
        path.includes("transcription-jobs/batch")
          ? { jobs: {} }
          : {
              ...body(),
              episodes: [untranscribed],
            },
      ),
    );
    mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    const action = (busy: boolean) =>
      screen.getByRole("button", { name: "Intensive 1", busy });
    fireEvent.press(action(false));
    expect(fixture.intensive).not.toHaveBeenCalled();
    fireEvent.press(action(true));
    expect(fixture.resolve).toHaveBeenCalledTimes(1);

    await act(async () => metadata.resolve(untranscribed));
    expect(fixture.intensive).toHaveBeenCalledWith(untranscribed);
    expect(action(true)).toBeTruthy();

    await act(async () => start.resolve());
    expect(action(false)).toBeTruthy();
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
  it("retains the committed transcript after HTTP cache age but withdraws it on account change", async () => {
    const first = mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    await first.unmountAsync();
    fixture.nowOffset = 25 * 60 * 60_000;
    fixture.request.mockRejectedValue(new TypeError("offline"));
    await reopenBusiness();
    mount();
    await waitFor(() =>
      expect(screen.getByLabelText("Intensive 1")).toBeTruthy(),
    );
    expect(screen.getByText("preview:12")).toBeTruthy();
    await act(async () => fixture.cache.setScope(scopeB));
    await waitFor(() =>
      expect(screen.queryByLabelText("Intensive 1")).toBeNull(),
    );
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
    await reopenBusiness();
    mount();
    await waitFor(() => expect(screen.getByText("Episode one")).toBeTruthy());
    await act(async () => business.runtime.setAvailable(true));
    await waitFor(() =>
      expect(fixture.request.mock.calls.length).toBeGreaterThan(2),
    );
    expect(screen.queryByText("Try Again")).toBeNull();
    expect(getActiveNativeNotice()).toBeNull();
    expect(
      screen.queryByText(
        "Podcast could not be refreshed. The current episode list is still available.",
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
