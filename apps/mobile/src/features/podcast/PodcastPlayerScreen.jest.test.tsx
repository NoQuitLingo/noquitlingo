import React from "react";
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { podcastApi, type PodcastEpisode } from "@lumoralingo/api";

import PodcastPlayerScreen from "../../../app/podcast/player";
import { audioService } from "../../services/AudioService";
import { mapBackendRouteToMobile } from "../../utils/mobileRouteMapper";
import { refreshMobileQueryConnectivity } from "../../lib/queryLifecycle";

const mockRouter = {
  back: jest.fn(),
  canGoBack: jest.fn(() => true),
  replace: jest.fn(),
};
let mockParams: Record<string, string>;
const mockPodcastState = {
  currentEpisode: null as PodcastEpisode | null,
  playbackRate: 1,
};
const mockDownloadState = { downloads: {}, activeDownloads: {} };

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => mockRouter,
}));
jest.mock("@lumoralingo/api", () => ({
  podcastApi: { getEpisode: jest.fn() },
  buildPodcastEpisodeArtworkPath: (id: number, variant: string) =>
    `/api/podcast/episode/${id}/artwork?variant=${variant}`,
}));
jest.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (uri?: string | null) =>
    uri?.startsWith("/") ? `https://api.test${uri}` : uri || undefined,
}));
jest.mock("@lumoralingo/shared", () => ({
  ...jest.requireActual("@lumoralingo/shared/utils/podcastTranscriptStatus"),
  useFavoriteEpisodeIds: () => ({ ids: [] }),
  usePodcastMutations: () => ({
    addFavorite: jest.fn(),
    removeFavorite: jest.fn(),
  }),
  formatPodcastSkipSeconds: (seconds: number) => String(seconds),
  getPodcastSkipStepsForPlaybackRate: () => ({
    backwardSeconds: 10,
    forwardSeconds: 30,
  }),
}));
jest.mock("@lumoralingo/store", () => ({
  usePodcastStore: (selector: (state: typeof mockPodcastState) => unknown) =>
    selector(mockPodcastState),
  selectCurrentEpisode: (state: typeof mockPodcastState) =>
    state.currentEpisode,
  useDownloadStore: (selector: (state: typeof mockDownloadState) => unknown) =>
    selector(mockDownloadState),
  useSettingsStore: (selector: (state: object) => unknown) => selector({}),
}));
jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return Object.fromEntries(
    [
      "Headphones",
      "ChevronDown",
      "SkipBack",
      "SkipForward",
      "Gauge",
      "Heart",
      "ListMusic",
      "Download",
      "CircleCheck",
      "ListPlus",
      "Minus",
      "Plus",
    ].map((name) => [name, Icon]),
  );
});
jest.mock("../../services/AudioService", () => ({
  audioService: {
    playEpisode: jest.fn(),
    isLiveCaptionSamplingAvailable: () => false,
  },
}));
jest.mock("../../services/DownloadService", () => ({ downloadService: {} }));
jest.mock("../../utils/podcastPlaylists", () => ({}));
jest.mock("../../utils/mobileActionFailure", () => ({
  getMobileActionFailureFeedback: jest.fn(),
}));
jest.mock("../../lib/queryLifecycle", () => ({
  refreshMobileQueryConnectivity: jest.fn(),
}));
jest.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => "scope-a",
}));
jest.mock("../../currentActivity/useFocusedActivitySource", () => ({
  useFocusedActivitySource: jest.fn(),
}));
jest.mock("../../currentActivity/mobilePodcastActivityMetadata", () => ({
  usePublishMobilePodcastActivityMetadata: jest.fn(),
}));
jest.mock("./usePodcastIntensiveListeningAction", () => ({
  usePodcastIntensiveListeningAction: () => ({
    openIntensiveListening: jest.fn(),
  }),
}));
jest.mock("./mobileLiveCaptionController", () => ({
  getMobileLiveCaptionAvailability: () => ({ canStartLiveCaptions: false }),
}));
jest.mock("../../components/CachedCoverImage", () => ({
  CachedCoverImage: require("expo-image").Image,
}));
jest.mock("./PodcastPlayerPlaybackSurface", () => ({
  PodcastPlayerStatus: () => null,
  PodcastPlayerProgress: () => null,
  PodcastPlayerPlayButton: () => null,
}));
jest.mock("./PodcastCurrentListModal", () => ({
  PodcastCurrentListModal: () => null,
}));
jest.mock("./PodcastPlaylistModal", () => ({
  PodcastPlaylistModal: () => null,
}));
jest.mock("./PodcastPlayerAdjustmentModal", () => ({
  PodcastPlayerAdjustmentModal: () => null,
}));
jest.mock("./PodcastTranscriptActionButton", () => ({
  PodcastTranscriptActionButton: () => null,
}));

const episode = {
  id: 42,
  title: "Resume episode",
  audio_url: "https://example.com/episode.mp3",
  duration_seconds: 600,
  position_seconds: 120,
} as PodcastEpisode;

function createClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
}

function renderPlayer(client = createClient()) {
  const view = render(
    <QueryClientProvider client={client}>
      <PodcastPlayerScreen />
    </QueryClientProvider>,
  );
  return { ...view, client };
}

describe("PodcastPlayerScreen Home resume", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(refreshMobileQueryConnectivity).mockReset();
    onlineManager.setOnline(true);
    mockRouter.canGoBack.mockReturnValue(true);
    mockPodcastState.currentEpisode = null;
    mockDownloadState.downloads = {};
    const route = mapBackendRouteToMobile("/podcast/feed/7?resume_episode=42");
    mockParams = Object.fromEntries(new URLSearchParams(route.split("?")[1]));
    jest.mocked(podcastApi.getEpisode).mockResolvedValue(episode);
  });

  afterEach(() => {
    cleanup();
    onlineManager.setOnline(true);
  });

  it("shows recovery instead of a blank screen after the episode request fails", async () => {
    jest
      .mocked(podcastApi.getEpisode)
      .mockRejectedValueOnce(new Error("https://private.example?token=secret"));
    renderPlayer();

    await waitFor(() => expect(podcastApi.getEpisode).toHaveBeenCalledWith(42));
    await screen.findByText("Episode unavailable");
    expect(screen.queryByText(/private\.example|secret/)).toBeNull();
    expect(audioService.playEpisode).not.toHaveBeenCalled();
    fireEvent.press(screen.getByRole("button", { name: "Try Again" }));
    await screen.findByText("Resume episode");
    expect(audioService.playEpisode).toHaveBeenCalledWith(
      episode,
      undefined,
      "normal",
      undefined,
    );
    expect(podcastApi.getEpisode).toHaveBeenCalledTimes(2);
  });

  it("keeps a loading screen while cached resume progress is being refreshed", async () => {
    let resolveEpisode!: (value: PodcastEpisode) => void;
    jest.mocked(podcastApi.getEpisode).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveEpisode = resolve;
      }),
    );
    const client = createClient();
    client.setQueryData(["podcast", "episode", 42], {
      ...episode,
      position_seconds: 10,
    });
    renderPlayer(client);

    expect(screen.getByRole("progressbar", { name: "Loading" })).toBeTruthy();
    expect(audioService.playEpisode).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Go Back" })).toBeTruthy();
    await act(async () => resolveEpisode(episode));
    await screen.findByText("Resume episode");
    expect(audioService.playEpisode).toHaveBeenCalledWith(
      episode,
      undefined,
      "normal",
      undefined,
    );
  });

  it("keeps the loaded resume player visible during later background revalidation", async () => {
    const { client } = renderPlayer();
    await screen.findByText("Resume episode");

    let resolveRefresh!: (value: PodcastEpisode) => void;
    jest.mocked(podcastApi.getEpisode).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      }),
    );
    act(() => {
      void client.refetchQueries({
        queryKey: ["podcast", "episode", 42],
        exact: true,
      });
    });
    await waitFor(() => expect(client.isFetching()).toBe(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByText("Resume episode")).toBeTruthy();
    expect(screen.queryByRole("progressbar", { name: "Loading" })).toBeNull();

    await act(async () => resolveRefresh(episode));
  });

  it("shows a safe exit when the initial request is paused offline", () => {
    onlineManager.setOnline(false);
    renderPlayer();

    expect(screen.getByText("Episode unavailable")).toBeTruthy();
    expect(podcastApi.getEpisode).not.toHaveBeenCalled();
    fireEvent.press(screen.getByRole("button", { name: "Go Back" }));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });

  it("rechecks stale offline state on Retry and resumes from Home without restarting the app", async () => {
    onlineManager.setOnline(false);
    renderPlayer();
    expect(screen.getByText("Episode unavailable")).toBeTruthy();
    expect(podcastApi.getEpisode).not.toHaveBeenCalled();

    jest.mocked(refreshMobileQueryConnectivity).mockImplementation(() => {
      onlineManager.setOnline(true);
    });
    fireEvent.press(screen.getByRole("button", { name: "Try Again" }));
    await screen.findByText("Resume episode");
    expect(refreshMobileQueryConnectivity).toHaveBeenCalledTimes(1);
    expect(audioService.playEpisode).toHaveBeenCalledWith(
      episode,
      undefined,
      "normal",
      undefined,
    );
  });

  it("uses a safe exit destination when a deep link has no back history", () => {
    onlineManager.setOnline(false);
    mockRouter.canGoBack.mockReturnValue(false);
    mockParams.returnTo = "/nav";
    renderPlayer();

    fireEvent.press(screen.getByRole("button", { name: "Go Back" }));
    expect(mockRouter.replace).toHaveBeenCalledWith("/nav");
  });

  it("keeps a matching active episode visible when metadata fails", async () => {
    mockPodcastState.currentEpisode = episode;
    jest
      .mocked(podcastApi.getEpisode)
      .mockRejectedValueOnce(new Error("offline"));
    const { client } = renderPlayer();

    await waitFor(() =>
      expect(client.getQueryState(["podcast", "episode", 42])?.status).toBe(
        "error",
      ),
    );
    expect(screen.getByText("Resume episode")).toBeTruthy();
    expect(screen.queryByText("Episode unavailable")).toBeNull();
    expect(audioService.playEpisode).not.toHaveBeenCalled();
  });

  it("keeps the working cover through the fetched-to-active episode handoff", async () => {
    const withArtwork = {
      ...episode,
      image_url: "https://api.test/episode/42/thumb.jpg",
    };
    jest.mocked(podcastApi.getEpisode).mockResolvedValueOnce(withArtwork);
    const view = renderPlayer();
    await screen.findByText("Resume episode");
    fireEvent(screen.getByTestId("podcast-artwork-image"), "error");
    fireEvent(screen.getByTestId("podcast-artwork-image"), "load");
    const source = screen.getByTestId("podcast-artwork-image").props.source;
    expect(source.uri).toBe(withArtwork.image_url);

    mockPodcastState.currentEpisode = {
      ...withArtwork,
      feed: { image_url: "https://provider.test/feed.jpg" },
    } as PodcastEpisode;
    view.rerender(
      <QueryClientProvider client={view.client}>
        <PodcastPlayerScreen />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("podcast-artwork-image").props.source).toEqual(
      source,
    );
    expect(audioService.playEpisode).toHaveBeenCalledTimes(1);
  });

  it("keeps a scoped download playable while its metadata request is paused", async () => {
    mockDownloadState.downloads = {
      downloaded: {
        episode,
        scopeId: "scope-a",
        localPath: "file:///episode.mp3",
      },
    };
    onlineManager.setOnline(false);
    renderPlayer();

    expect(screen.getByText("Resume episode")).toBeTruthy();
    expect(audioService.playEpisode).toHaveBeenCalledWith(
      episode,
      undefined,
      "normal",
      undefined,
    );
    expect(podcastApi.getEpisode).not.toHaveBeenCalled();
  });
});
