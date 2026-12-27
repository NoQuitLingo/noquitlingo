import React from "react";
import { StyleSheet } from "react-native";
import { Plus } from "lucide-react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { authService, podcastApi, type PodcastFeed } from "@noquitlingo/api";
import { podcastQueryKeys } from "@noquitlingo/shared";

import { PodcastSubscribeButton } from "./PodcastSubscribeButton";
import PodcastPreviewScreen from "../../../app/podcast/preview";
import PodcastDetailScreen from "../../../app/podcast/[id]";
import { setupUser } from "../../test/renderWithProviders";
import { MobileThemeScope } from "../../theme/MobileThemeScope";
import { getMobileTheme } from "../../theme/mobileTheme";

const feed: PodcastFeed = {
  id: 7,
  title: "Preview feed",
  rss_url: "https://example.com/feed.xml",
};
const mockHaptic = jest.fn();
const mockReplace = jest.fn();
jest.mock("../../lib/mobileHaptics", () => ({
  playMobileHaptic: (...args: unknown[]) => mockHaptic(...args),
}));

const mockShowNativeNotice = jest.fn();
const mockReportFailure = jest.fn();
let mockScopeKey: string | null = "podcast-scope";
let mockIsSubscribed = false;
let mockFeedLoading = false;
let mockEpisodeImportStatus: PodcastFeed["episode_import_status"];
const mockReloadFeed = jest.fn(async () => ({ isSuccess: true }));
let runtimeEpoch = 0;
const mockCacheScope = {};
const mockAdmission = {};
const mockCache = {
  getScope: () => mockCacheScope,
  getAdmission: () => mockAdmission,
  subscribe: () => () => undefined,
};

jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    BookOpen: Icon,
    Check: Icon,
    CheckCheck: Icon,
    ChevronLeft: Icon,
    Download: Icon,
    ExternalLink: Icon,
    Heart: Icon,
    Info: Icon,
    ListPlus: Icon,
    Plus: jest.fn(Icon),
    RefreshCw: Icon,
    RotateCcw: Icon,
    Search: Icon,
  };
});
jest.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => mockScopeKey,
}));
jest.mock("../../components/ui/nativeNotice", () => ({
  showNativeNotice: (...args: unknown[]) => mockShowNativeNotice(...args),
}));
jest.mock("../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: (...args: unknown[]) => mockReportFailure(...args),
}));
jest.mock("@noquitlingo/shared", () => ({
  ...jest.requireActual("@noquitlingo/shared"),
  usePodcastPreview: () => ({
    data: {
      feed,
      episodes: [],
      is_subscribed: mockIsSubscribed,
      total_episodes: 0,
    },
    isLoading: false,
    hasError: false,
    failure: null,
    refetch: jest.fn(),
  }),
  usePodcastFeedReadModel: () => ({
    data: {
      feed: mockFeedLoading
        ? undefined
        : { ...feed, episode_import_status: mockEpisodeImportStatus },
      episodes: [],
      coverage: "complete",
      totalEpisodes: 0,
      isSubscribed: mockIsSubscribed,
    },
    actions: { refresh: mockReloadFeed, loadMore: jest.fn(), retry: jest.fn() },
  }),
  usePodcastFeedJobs: () => ({
    data: { statuses: {} },
    actions: { retry: jest.fn() },
  }),
  useFavoriteEpisodeIds: () => ({ ids: [] }),
}));
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: String(feed.id), rss_url: feed.rss_url }),
  useRouter: () => ({ back: jest.fn(), push: jest.fn(), replace: mockReplace }),
  Redirect: ({ href }: { href: string }) => {
    mockReplace(href);
    return null;
  },
  useIsFocused: () => true,
  useFocusEffect: (callback: () => void | (() => void)) => {
    jest.requireActual("react").useEffect(callback, [callback]);
  },
  Stack: { Screen: () => null },
}));
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
jest.mock("@noquitlingo/store", () => ({
  useDownloadStore: (selector: (state: unknown) => unknown) =>
    selector({ downloads: {}, activeDownloads: {} }),
  usePodcastStore: (selector: (state: unknown) => unknown) =>
    selector({ currentEpisode: null, isPlaying: false, isBuffering: false }),
  selectCurrentEpisode: (state: { currentEpisode: null }) =>
    state.currentEpisode,
  selectIsPlaying: (state: { isPlaying: boolean }) => state.isPlaying,
}));
jest.mock("expo-linking", () => ({ openURL: jest.fn() }));
jest.mock("./PodcastArtworkImage", () => {
  const ReactRuntime = require("react");
  const { View } = require("react-native");
  return {
    PodcastArtworkImage: () => ReactRuntime.createElement(View),
  };
});
jest.mock("../../services/DownloadService", () => ({
  downloadService: { downloadEpisode: jest.fn() },
}));
jest.mock("../../services/AudioService", () => ({
  audioService: { playEpisode: jest.fn() },
}));
jest.mock("../../utils/podcastFeedAccess", () => ({
  recordPodcastFeedAccess: jest.fn(),
}));
jest.mock("./usePodcastIntensiveListeningAction", () => ({
  usePodcastIntensiveListeningAction: () => ({
    openIntensiveListening: jest.fn(),
  }),
}));
jest.mock("./PodcastPlaylistModal", () => ({
  PodcastPlaylistModal: () => null,
}));
jest.mock("../../utils/podcastPlaylists", () => ({
  getPlaylists: jest.fn(),
  addEpisodeToPlaylist: jest.fn(),
  createPlaylistWithEpisode: jest.fn(),
  removeEpisodeFromPlaylist: jest.fn(),
}));

const clients: QueryClient[] = [];
function renderInQuery(element: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false, gcTime: Infinity },
    },
  });
  clients.push(client);
  return {
    client,
    ...render(element, {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    }),
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
function subscribeButton() {
  return screen.getByRole("button", { name: "Subscribe to Preview feed" });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockScopeKey = "podcast-scope";
  mockIsSubscribed = false;
  mockFeedLoading = false;
  mockEpisodeImportStatus = undefined;
  runtimeEpoch = 0;
  jest.spyOn(podcastApi, "subscribe").mockResolvedValue(feed);
  jest.spyOn(authService, "captureRuntimeGuard").mockImplementation(() => {
    const capturedEpoch = runtimeEpoch;
    return () => capturedEpoch === runtimeEpoch;
  });
});
afterEach(() => {
  clients.splice(0).forEach((client) => client.clear());
  jest.restoreAllMocks();
});

const routes = [
  {
    route: "search preview",
    Screen: PodcastPreviewScreen,
    headerTitle: "Preview: Preview feed",
    hasRefresh: false,
  },
  {
    route: "channel detail",
    Screen: PodcastDetailScreen,
    headerTitle: "Preview feed",
    hasRefresh: true,
  },
];

describe("podcast detail subscribe action", () => {
  it("exposes the ready heading and Back button separately after loading", () => {
    mockFeedLoading = true;
    const { rerender } = renderInQuery(<PodcastDetailScreen />);
    expect(
      screen.getByRole("progressbar", { name: "Loading podcast" }),
    ).toBeTruthy();

    mockFeedLoading = false;
    rerender(<PodcastDetailScreen />);

    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByLabelText("Loading podcast")).toBeNull();
    const header = screen.getByTestId("podcast-channel-header");
    expect(header.props.accessible).toBe(false);
    expect(header.props.accessibilityLabel).toBe("");
    expect(
      within(header).getByRole("header", { name: "Preview feed" }),
    ).toBeTruthy();
    expect(
      within(header).getByRole("button", { name: "Back to podcasts" }),
    ).toBeEnabled();
  });

  it.each(
    routes.flatMap((route) =>
      (["light", "dark"] as const).map((theme) => ({ ...route, theme })),
    ),
  )(
    "places subscription inside the $route card, not the navigation header ($theme)",
    async ({ Screen, headerTitle, hasRefresh, theme }) => {
      const user = setupUser();
      renderInQuery(
        <MobileThemeScope theme={theme}>
          <Screen />
        </MobileThemeScope>,
      );

      const header = screen.getByTestId("podcast-channel-header");
      const card = screen.getByTestId("podcast-channel-card");
      expect(within(header).getByText(headerTitle)).toBeTruthy();
      expect(within(header).getAllByRole("button")).toHaveLength(1);
      expect(
        within(header).queryByRole("button", {
          name: "Subscribe to Preview feed",
        }),
      ).toBeNull();
      expect(within(card).getByText(feed.title)).toBeTruthy();
      const button = within(card).getByRole("button", {
        name: "Subscribe to Preview feed",
      });
      expect(button).toBeEnabled();
      expect(
        screen.getAllByRole("button", { name: "Subscribe to Preview feed" }),
      ).toHaveLength(1);
      expect(screen.queryByText("Subscribe")).toBeNull();

      const actions = within(card).getByTestId("podcast-channel-actions");
      expect(actions).toHaveStyle({
        position: "absolute",
        top: 12,
        end: 12,
      });
      expect(within(actions).getAllByRole("button")).toEqual([button]);

      await user.press(button);
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Subscribe to Preview feed" }),
        ).toBeNull(),
      );
      expect(podcastApi.subscribe).toHaveBeenCalledTimes(1);
      expect(podcastApi.subscribe).toHaveBeenCalledWith(
        feed.rss_url,
        feed.title,
      );
      if (hasRefresh) {
        expect(within(actions).getAllByRole("button")).toEqual([
          within(actions).getByRole("button", { name: "Refresh podcast" }),
        ]);
      } else {
        expect(mockReplace).toHaveBeenCalledWith("/podcast/7");
        expect(within(actions).queryByRole("button")).toBeNull();
      }
    },
  );

  it("only offers Refresh for an existing subscription", async () => {
    mockIsSubscribed = true;
    const refresh = jest
      .spyOn(podcastApi, "refreshFeed")
      .mockResolvedValue({ new_episodes: 0 });
    renderInQuery(<PodcastDetailScreen />);

    const actions = within(screen.getByTestId("podcast-channel-actions"));
    const button = actions.getByRole("button", { name: "Refresh podcast" });
    expect(actions.getAllByRole("button")).toEqual([button]);
    fireEvent.press(button);
    await waitFor(() =>
      expect(refresh).toHaveBeenCalledWith(7, {
        signal: expect.any(AbortSignal),
      }),
    );
    expect(podcastApi.subscribe).not.toHaveBeenCalled();
  });

  it("opens the channel when a preview already belongs to a subscription", () => {
    mockIsSubscribed = true;
    renderInQuery(<PodcastPreviewScreen />);
    expect(mockReplace).toHaveBeenCalledWith("/podcast/7");
    expect(screen.queryByTestId("podcast-channel-actions")).toBeNull();
  });

  it("keeps Refresh for a saved show and allows its failed import to be requeued", async () => {
    mockIsSubscribed = true;
    mockEpisodeImportStatus = "failed";
    const retry = jest
      .spyOn(podcastApi, "retryEpisodeImport")
      .mockResolvedValue({
        ...feed,
        episode_import_status: "pending",
      });
    renderInQuery(<PodcastDetailScreen />);

    expect(await screen.findByText("Couldn’t load episodes")).toBeVisible();
    expect(
      screen.queryByText("No episodes available in this feed."),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Refresh podcast" }),
    ).toBeEnabled();
    fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(retry).toHaveBeenCalledWith(feed.id, {
        signal: expect.any(AbortSignal),
      }),
    );
    expect(podcastApi.subscribe).not.toHaveBeenCalled();
  });

  it.each(["light", "dark"] as const)(
    "uses neutral theme controls and foreground instead of a cover overlay (%s)",
    (themeId) => {
      const theme = getMobileTheme(themeId);
      renderInQuery(
        <MobileThemeScope theme={themeId}>
          <PodcastSubscribeButton feed={feed} isSubscribed={false} />
        </MobileThemeScope>,
      );
      const button = subscribeButton();
      expect(button).toHaveStyle({
        backgroundColor: theme.colors.surface.raised,
        borderColor: theme.colors.border.default,
        borderWidth: 1,
        borderRadius: 999,
        height: 36,
        width: 36,
      });
      expect(button.props.hitSlop).toBe(4);
      expect(jest.mocked(Plus).mock.calls.at(-1)?.[0]).toMatchObject({
        size: 14,
        color: theme.colors.text.secondary,
      });
      const style = StyleSheet.flatten(button.props.style);
      for (const key of [
        "shadowColor",
        "shadowOpacity",
        "shadowRadius",
        "elevation",
      ]) {
        expect(style).not.toHaveProperty(key);
      }
    },
  );

  it("subscribes through the existing mutation and updates library membership", async () => {
    const user = setupUser();
    const { client } = renderInQuery(
      <PodcastSubscribeButton feed={feed} isSubscribed={false} />,
    );

    await user.press(subscribeButton());

    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Subscribe to Preview feed" }),
      ).toBeNull();
    });
    expect(podcastApi.subscribe).toHaveBeenCalledWith(feed.rss_url, feed.title);
    expect(mockHaptic).toHaveBeenCalledTimes(1);
    expect(mockHaptic).toHaveBeenCalledWith("selection", expect.any(Function));
    expect(
      client.getQueryData(podcastQueryKeys.subscriptions(mockScopeKey)),
    ).toEqual([feed]);
    expect(mockShowNativeNotice).toHaveBeenCalledWith({
      message: { id: "podcast:feed.subscribed" },
      tone: "success",
    });
  });

  it.each([null, undefined])(
    "hides the action when subscription state is %s",
    (isSubscribed) => {
      renderInQuery(
        <PodcastSubscribeButton feed={feed} isSubscribed={isSubscribed} />,
      );
      expect(screen.queryByRole("button")).toBeNull();
      expect(podcastApi.subscribe).not.toHaveBeenCalled();
    },
  );

  it("hides the action without an admitted account or publisher feed link", () => {
    const view = renderInQuery(
      <PodcastSubscribeButton
        feed={{ ...feed, rss_url: " " }}
        isSubscribed={false}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    mockScopeKey = null;
    view.rerender(<PodcastSubscribeButton feed={feed} isSubscribed={false} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("disables the action and prevents duplicate subscriptions while saving", async () => {
    const pending = deferred<PodcastFeed>();
    jest.mocked(podcastApi.subscribe).mockReturnValue(pending.promise);
    renderInQuery(<PodcastSubscribeButton feed={feed} isSubscribed={false} />);

    fireEvent.press(subscribeButton());
    fireEvent.press(subscribeButton());
    await waitFor(() => expect(subscribeButton()).toBeDisabled());
    expect(
      screen.getByRole("button", {
        name: "Subscribe to Preview feed",
        busy: true,
      }),
    ).toBeTruthy();
    fireEvent.press(subscribeButton());
    expect(podcastApi.subscribe).toHaveBeenCalledTimes(1);

    await act(async () => pending.resolve(feed));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the action available for retry and never displays raw provider errors", async () => {
    const user = setupUser();
    const firstAttempt = deferred<PodcastFeed>();
    const retry = deferred<PodcastFeed>();
    const error = new Error("private provider stack https://secret.test/token");
    jest
      .mocked(podcastApi.subscribe)
      .mockReturnValueOnce(firstAttempt.promise)
      .mockReturnValueOnce(retry.promise);
    renderInQuery(<PodcastSubscribeButton feed={feed} isSubscribed={false} />);

    await user.press(subscribeButton());
    await waitFor(() => expect(subscribeButton()).toBeDisabled());
    await act(async () => firstAttempt.reject(error));
    await waitFor(() => expect(subscribeButton()).toBeEnabled());
    expect(mockShowNativeNotice).toHaveBeenCalledWith({
      title: { id: "podcast:subscription.notAddedTitle" },
      message: expect.any(String),
      tone: "warning",
    });
    expect(mockHaptic).toHaveBeenCalledTimes(1);
    expect(mockHaptic).toHaveBeenCalledWith("error", expect.any(Function));
    expect(mockShowNativeNotice.mock.calls[0][0].message).not.toContain(
      error.message,
    );

    await user.press(subscribeButton());
    await waitFor(() => expect(podcastApi.subscribe).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(subscribeButton()).toBeDisabled());
    await act(async () => retry.resolve(feed));
    expect(screen.queryByRole("button")).toBeNull();
    expect(mockShowNativeNotice).toHaveBeenLastCalledWith({
      message: { id: "podcast:feed.subscribed" },
      tone: "success",
    });
  });

  it.each(["resolve", "reject"] as const)(
    "discards late %s feedback after an account transition",
    async (outcome) => {
      const pending = deferred<PodcastFeed>();
      jest.mocked(podcastApi.subscribe).mockReturnValue(pending.promise);
      renderInQuery(
        <PodcastSubscribeButton feed={feed} isSubscribed={false} />,
      );

      fireEvent.press(subscribeButton());
      await waitFor(() => expect(podcastApi.subscribe).toHaveBeenCalled());
      runtimeEpoch += 1;
      await act(async () => {
        if (outcome === "resolve") pending.resolve(feed);
        else pending.reject(new Error("retired provider error"));
      });
      await waitFor(() => expect(subscribeButton()).toBeEnabled());
      expect(mockShowNativeNotice).not.toHaveBeenCalled();
      expect(mockReportFailure).not.toHaveBeenCalled();
      expect(mockHaptic).not.toHaveBeenCalled();
    },
  );
});
