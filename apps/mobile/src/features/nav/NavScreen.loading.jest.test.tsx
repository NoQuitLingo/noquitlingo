import React from "react";
import {
  act,
  cleanupAsync,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Image } from "expo-image";
import { renderWithProviders as render } from "../../test/renderWithProviders";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
  navigationSummaryResource,
} from "@lumoralingo/shared/client-cache";
import { snapshotLocalResource } from "@lumoralingo/shared/local-data";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../test/localDataFixture";
import NavScreen from "./screens/NavScreen";
import WelcomeScreen from "./screens/WelcomeScreen";

let mockCache: ClientReadCache;
const mockRequest = jest.fn();
const mockConsentRead = jest.fn();
const mockConsentUpdate = jest.fn();
const mockShowRefreshNotice = jest.fn();
const mockPush = jest.fn();
const mockDismissTo = jest.fn();
jest.mock("../../components/ui/nativeNotice", () => ({
  showNativeNotice: jest.fn(),
  showRefreshNotice: (...args: unknown[]) => mockShowRefreshNotice(...args),
}));
jest.mock("@lumoralingo/api", () => ({
  ...jest.requireActual("@lumoralingo/api"),
  authFetch: (...args: unknown[]) => mockRequest(...args),
  aiConsentApi: {
    read: (...args: unknown[]) => mockConsentRead(...args),
    update: (...args: unknown[]) => mockConsentUpdate(...args),
  },
}));
jest.mock("lucide-react-native", () => ({
  ArrowLeft: () => null,
  ArrowRight: () => null,
  ChevronLeft: () => null,
  ChevronRight: () => null,
  Download: () => null,
  RefreshCw: () => null,
  ListMusic: () => null,
  Search: () => null,
  Settings: () => null,
}));
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);
jest.mock("expo-router", () => {
  const { Text } = require("react-native");
  return {
    Redirect: ({ href }: { href: string }) => <Text>{href}</Text>,
    useIsFocused: () => true,
    usePathname: () => "/nav",
    useRouter: () => ({ push: mockPush, dismissTo: mockDismissTo }),
    useFocusEffect: () => undefined,
  };
});
jest.mock("./useRefreshDashboardOnFocus", () => ({
  useRefreshDashboardOnFocus: () => undefined,
}));
jest.mock("./components/HomeSetupGuide", () => {
  const { Button, Text, View } = require("react-native");
  return {
    HomeSetupGuide: ({
      step,
      totalSteps,
      onStep,
      onFinish,
      onExit,
    }: React.ComponentProps<
      typeof import("./components/HomeSetupGuide").HomeSetupGuide
    >) => (
      <View testID="mobile-home-setup">
        <Text>{step}</Text>
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityValue={{ max: totalSteps, now: step === "book" ? 1 : 2 }}
        />
        {step === "book" ? (
          <Button title="Skip to podcasts" onPress={() => onStep("podcasts")} />
        ) : (
          <Button title="Not now" onPress={onFinish} />
        )}
        {onExit && step === "book" ? (
          <Button title="Back" onPress={onExit} />
        ) : null}
      </View>
    ),
  };
});
jest.mock("../ai-consent/AiConsentScreen", () => {
  const { Button } = require("react-native");
  return {
    AiConsentScreen: ({ finish }: { finish: () => void }) => (
      <Button title="Skip for now" onPress={finish} />
    ),
  };
});
jest.mock("./components/NavCoverAuthBoundary", () => ({
  NavCoverAuthBoundary: ({ children }: { children: React.ReactNode }) =>
    children,
}));
jest.mock("../../components/nav/MobileNavBackdrop", () => ({
  MobileNavBackdrop: () => null,
}));
jest.mock("./components/HomeCollectionRail", () => {
  const { Text } = require("react-native");
  return {
    HomeCollectionRail: ({
      sources,
    }: {
      sources: Array<{ id: string; title: string }>;
    }) => sources.map((item) => <Text key={item.id}>{item.title}</Text>),
  };
});
jest.mock("./stackedContinueCard", () => {
  const { Text } = require("react-native");
  return {
    getContinueCardSlotWidth: (_item: unknown, width: number) => width,
    StackedContinueCardMobile: () => null,
    ContinueCardCopyMobile: ({ item }: { item: { title: string } }) => (
      <Text>{item.title}</Text>
    ),
  };
});
jest.mock("../../services/AudiobookPlaybackService", () => ({
  audiobookPlaybackService: {
    getSnapshot: () => ({ activeBookId: null, playbackRate: 1 }),
  },
}));
jest.mock("../audiobook/startAudiobookListening", () => ({
  startAudiobookListening: jest.fn(),
}));
jest.mock("../../utils/analyticsTracker", () => ({
  trackEvent: jest.fn(),
  trackScreenView: jest.fn(),
}));

let fixture: MobileLocalFixture;
let client: QueryClient;
beforeEach(async () => {
  mockRequest.mockReset();
  mockConsentRead.mockReset().mockResolvedValue({ choices: [] });
  mockConsentUpdate.mockReset();
  mockShowRefreshNotice.mockReset();
  mockPush.mockReset();
  mockDismissTo.mockReset();
  mockCache = new ClientReadCache(createMemoryCacheStorage());
  mockCache.setScope(createCacheScope("https://home.test", "new-login"));
  fixture = await createMobileLocalFixture(mockCache);
  fixture.runtime.setAvailable(true);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
});
afterEach(async () => {
  await cleanupAsync();
  client.clear();
  fixture.dispose();
  mockCache.dispose();
  jest.restoreAllMocks();
});

function withQueryClient(child: React.ReactElement) {
  return <QueryClientProvider client={client}>{child}</QueryClientProvider>;
}

async function finishWelcome(rerender: ReturnType<typeof render>["rerender"]) {
  // The integration fixture follows the real route handoff without a native stack.
  await rerender(withQueryClient(<WelcomeScreen />));
  await fireEvent.press(
    screen.getByRole("tab", { name: "Track your reading and listening time" }),
  );
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  expect(mockDismissTo).toHaveBeenLastCalledWith("/(tabs)/nav");
  await rerender(withQueryClient(<NavScreen />));
}

it("keeps restored Home books when startup validation returns a different sample", async () => {
  const payload = (id: string, title: string) => ({
    schema_version: "1",
    collections: {
      reading: {
        count: 262,
        previews: Array.from({ length: 12 }, (_, index) => ({
          id: `${id}-${index}`,
          source_type: "epub",
          item_id: `${id}-${index}`,
          title: index === 0 ? title : `${title} ${index}`,
        })),
      },
      podcast: { count: 0, previews: [] },
      audiobook: { count: 0, previews: [] },
      "visual-reading": { count: 0, previews: [] },
    },
  });
  mockRequest.mockResolvedValue(Response.json(payload("old", "Saved book")));
  const summary = snapshotLocalResource(
    "navigation",
    navigationSummaryResource(mockRequest, {
      locale: "en-US",
      previewLimit: 12,
    }),
  );
  const clock = jest
    .spyOn(Date, "now")
    .mockReturnValue(Date.now() - 8 * 60 * 60_000);
  try {
    await summary.synchronize(await fixture.runtime.context());
  } finally {
    clock.mockRestore();
  }
  let release!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    release = resolve;
  });
  mockRequest.mockImplementation((path: string) =>
    path.includes("/source-summary?")
      ? pending
      : Promise.resolve(Response.json({ items: [] })),
  );
  render(
    <QueryClientProvider client={client}>
      <NavScreen />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("Saved book")).toBeVisible();
  expect(
    screen.queryByText(
      "Choose an EPUB or PDF, then open its reading workflow.",
    ),
  ).toBeNull();
  expect(
    screen.queryByTestId("mobile-home-collection-strip-audiobook"),
  ).toBeNull();
  await act(async () => release(Response.json(payload("new", "Next batch"))));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(screen.getByText("Saved book")).toBeVisible();
  expect(screen.queryByText("Next batch")).toBeNull();
});

it("waits for the saved summary before promoting a Continue miss to a dashboard error", async () => {
  fixture.runtime.setAvailable(false);
  mockRequest.mockResolvedValue(
    Response.json({
      schema_version: "1",
      collections: {
        reading: { count: 1, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    }),
  );
  const summary = snapshotLocalResource(
    "navigation",
    navigationSummaryResource(mockRequest, {
      locale: "en-US",
      previewLimit: 12,
    }),
  );
  await summary.synchronize(await fixture.runtime.context());
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const query = fixture.storage.query.bind(fixture.storage);
  jest
    .spyOn(fixture.storage, "query")
    .mockImplementation(async (scope, options) => {
      if (options.ids?.includes(summary.id)) await held;
      return query(scope, options);
    });
  try {
    render(
      <QueryClientProvider client={client}>
        <NavScreen />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      const continued = client
        .getQueryCache()
        .getAll()
        .find((entry) =>
          String(entry.queryKey.at(-1)).includes("navigation-continue-v1"),
        );
      expect(continued?.state.status).toBe("success");
      expect(continued?.state.fetchStatus).toBe("idle");
      expect(continued?.state.data).toMatchObject({ complete: false });
    });
    expect(screen.queryByText("Try again")).toBeNull();
    expect(screen.queryByTestId("mobile-home-continue-error")).toBeNull();
    act(() => release());
    // The unavailable Continue section has its own recovery; the restored
    // summary no longer gets replaced by a whole-dashboard error.
    expect(
      await screen.findByTestId("mobile-home-continue-error"),
    ).toBeVisible();
  } finally {
    release();
  }
});

it.each([false, true])(
  "finishes setup and refreshes Home (consent available: %s)",
  async (supported) => {
    mockCache.setScope(
      createCacheScope("https://home.test", `completed-setup-${supported}`),
    );
    if (supported) {
      mockConsentRead.mockResolvedValue({
        choices: [
          {
            feature: "phrase",
            enabled: false,
            disclosure_version: "v1",
            recipients: ["Fixture"],
          },
        ],
      });
    }
    const summary = (populated: boolean) =>
      Response.json({
        schema_version: "1",
        collections: {
          reading: { count: 0, previews: [] },
          podcast: {
            count: populated ? 1 : 0,
            previews: populated
              ? [
                  {
                    id: "feed-preview",
                    source_type: "podcast",
                    item_id: "feed",
                    title: "Subscribed show",
                  },
                ]
              : [],
          },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      });
    let release!: (response: Response) => void;
    const nextSummary = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let summaryRequests = 0;
    mockRequest.mockImplementation(async (path: string) => {
      if (path.includes("/source-summary?"))
        return ++summaryRequests === 1 ? summary(false) : nextSummary;
      if (path.includes("/continue?")) return Response.json({ items: [] });
      throw new Error(`Unexpected Home request: ${path}`);
    });
    try {
      const { rerender } = render(withQueryClient(<NavScreen />));
      await screen.findByText("/welcome");
      await finishWelcome(rerender);
      await fireEvent.press(
        await screen.findByRole("button", { name: "Skip to podcasts" }),
      );
      await fireEvent.press(screen.getByRole("button", { name: "Not now" }));
      if (supported) {
        expect(summaryRequests).toBe(1);
        await fireEvent.press(
          await screen.findByRole("button", { name: "Skip for now" }),
        );
      }
      expect(mockConsentUpdate).not.toHaveBeenCalled();
      await waitFor(() => expect(summaryRequests).toBe(2));
      expect(screen.queryByTestId("mobile-home-setup")).toBeNull();
      expect(screen.queryByText("Start learning")).toBeNull();
      expect(screen.queryByText("Subscribed show")).toBeNull();
      act(() => release(summary(true)));
      expect(await screen.findByText("Subscribed show")).toBeVisible();
      const podcasts = within(
        screen.getByTestId("mobile-home-collection-strip-podcast"),
      );
      expect(podcasts.getByRole("button", { name: "Settings" })).toBeVisible();
      expect(podcasts.queryByText("1 item")).toBeNull();
      expect(mockShowRefreshNotice).not.toHaveBeenCalled();
    } finally {
      release(summary(true));
    }
  },
);

it("waits for source coverage before offering actions to an account with no Continue history", async () => {
  mockCache.setScope(createCacheScope("https://home.test", "pending-sources"));
  let release!: (reply: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const emptySummary = () =>
    Response.json({
      schema_version: "1",
      collections: {
        reading: { count: 0, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });
  mockRequest.mockImplementation(async (path: string) =>
    path.includes("/source-summary?") ? pending : Response.json({ items: [] }),
  );
  try {
    render(
      <QueryClientProvider client={client}>
        <NavScreen />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByLabelText("Loading source collections"),
    ).toBeVisible();
    expect(screen.queryByText(/5-minute session/)).toBeNull();
    expect(screen.queryByText("/welcome")).toBeNull();
    act(() => release(emptySummary()));
    expect(await screen.findByText("/welcome")).toBeVisible();
    expect(screen.queryByTestId("mobile-home-settings")).toBeNull();
  } finally {
    release(emptySummary());
  }
});

it.each([false, true])(
  "places one Settings action above both shelves (has history: %s)",
  async (hasHistory) => {
    const summary = {
      schema_version: "1",
      collections: {
        reading: {
          count: 1,
          previews: [
            {
              id: "book",
              item_id: "book",
              source_type: "epub",
              title: "Shelf book",
            },
          ],
        },
        podcast: {
          count: 2,
          previews: [
            {
              id: "show",
              item_id: "show",
              source_type: "podcast",
              title: "Shelf podcast",
            },
          ],
        },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    };
    mockRequest.mockImplementation(async (path: string) =>
      Response.json(
        path.includes("/source-summary?")
          ? summary
          : {
              items: hasHistory
                ? [
                    {
                      id: "book",
                      content_id: "book",
                      source_type: "epub",
                      mode: "reading",
                      title: "Continue book",
                      path: "/reading?source_id=epub:book:0",
                    },
                  ]
                : [],
            },
      ),
    );
    render(
      <QueryClientProvider client={client}>
        <NavScreen />
      </QueryClientProvider>,
    );

    await screen.findByText("Shelf podcast");
    const gear = await screen.findByRole("button", { name: "Settings" });
    const books = within(
      screen.getByTestId("mobile-home-collection-strip-reading"),
    );
    const podcasts = within(
      screen.getByTestId("mobile-home-collection-strip-podcast"),
    );
    expect(screen.queryByRole("header", { name: "Home" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Settings" })).toHaveLength(1);
    expect(podcasts.getByText("2 items")).toBeVisible();
    expect(podcasts.queryByRole("button", { name: "Settings" })).toBeNull();

    if (hasHistory) {
      expect(
        screen.getByRole("header", { name: "Continue learning" }),
      ).toBeVisible();
      expect(books.getByText("1 item")).toBeVisible();
      expect(books.queryByRole("button", { name: "Settings" })).toBeNull();
    } else {
      expect(books.queryByText("1 item")).toBeNull();
      expect(books.getByRole("button", { name: "Settings" })).toBeVisible();
    }

    fireEvent.press(gear);
    fireEvent.press(books.getByTestId("mobile-home-collection-header-reading"));
    expect(mockPush.mock.calls).toEqual([
      ["/settings/home"],
      ["/(tabs)/library"],
    ]);
  },
);

it("replays all three steps after skipping setup without changing AI permissions", async () => {
  mockCache.setScope(
    createCacheScope("https://home.test", "empty-after-setup"),
  );
  mockConsentRead.mockResolvedValue({
    choices: [
      {
        feature: "phrase",
        enabled: true,
        disclosure_version: "v1",
        recipients: ["Fixture"],
      },
    ],
  });
  mockRequest.mockImplementation(async (path: string) =>
    Response.json(
      path.includes("/source-summary?")
        ? {
            schema_version: "1",
            collections: {
              reading: { count: 0, previews: [] },
              podcast: { count: 0, previews: [] },
              audiobook: { count: 0, previews: [] },
              "visual-reading": { count: 0, previews: [] },
            },
          }
        : { items: [] },
    ),
  );
  const { rerender } = render(withQueryClient(<NavScreen />));

  await screen.findByText("/welcome");
  await finishWelcome(rerender);
  await fireEvent.press(
    await screen.findByRole("button", { name: "Skip to podcasts" }),
  );
  await fireEvent.press(screen.getByRole("button", { name: "Not now" }));
  await fireEvent.press(
    await screen.findByRole("button", { name: "Skip for now" }),
  );
  expect(
    await screen.findByRole("header", { name: "Start learning" }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Settings" })).toBeVisible();
  expect(screen.queryByRole("header", { name: "Home" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: /find podcasts|open library/i }),
  ).toBeNull();

  expect(screen.UNSAFE_getAllByType(Image)).toHaveLength(4);
  const openGuide = async () => {
    await fireEvent.press(
      screen.getByRole("button", { name: "Show setup guide" }),
    );
    expect(mockPush).toHaveBeenLastCalledWith("/welcome");
    await finishWelcome(rerender);
  };

  await openGuide();
  expect(
    screen.getByRole("progressbar", { value: { now: 1, max: 3 } }),
  ).toBeVisible();
  await fireEvent.press(
    screen.getByRole("button", { name: "Skip to podcasts" }),
  );
  expect(
    screen.getByRole("progressbar", { value: { now: 2, max: 3 } }),
  ).toBeVisible();
  await fireEvent.press(screen.getByRole("button", { name: "Not now" }));
  await fireEvent.press(
    await screen.findByRole("button", { name: "Skip for now" }),
  );
  expect(
    await screen.findByRole("header", { name: "Start learning" }),
  ).toBeVisible();
  expect(mockConsentUpdate).not.toHaveBeenCalled();

  await openGuide();
  await fireEvent.press(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("header", { name: "Start learning" })).toBeVisible();
});

it("settles a failed explicit Home Retry through the existing notice", async () => {
  mockRequest.mockRejectedValue(new Error("private network detail"));
  render(
    <QueryClientProvider client={client}>
      <NavScreen />
    </QueryClientProvider>,
  );
  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.getByTestId("mobile-home-read-recovery")).toBeVisible();
  expect(screen.queryByText("Dashboard unavailable")).toBeNull();
  expect(mockShowRefreshNotice).not.toHaveBeenCalled();
  fireEvent.press(retry);
  await waitFor(() =>
    expect(mockShowRefreshNotice).toHaveBeenCalledWith({
      id: "navigation:dashboard.errors.homeNotice",
    }),
  );
  expect(mockShowRefreshNotice).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("private network detail")).toBeNull();
  expect(screen.queryByText(/5-minute session/)).toBeNull();
});

it("settles a held Home Retry quietly when the account withdraws", async () => {
  mockRequest.mockRejectedValue(new Error("offline"));
  render(
    <QueryClientProvider client={client}>
      <NavScreen />
    </QueryClientProvider>,
  );
  const retry = await screen.findByText("Try again");
  const pending: Array<{ path: string; resolve: (reply: Response) => void }> =
    [];
  const reply = (path: string) =>
    Response.json(
      path.includes("/continue?")
        ? { items: [] }
        : {
            schema_version: "1",
            collections: {
              reading: { count: 0, previews: [] },
              podcast: { count: 0, previews: [] },
              audiobook: { count: 0, previews: [] },
              "visual-reading": { count: 0, previews: [] },
            },
          },
    );
  let held = true;
  mockRequest.mockImplementation(async (path: string) => {
    if (!held) return reply(path);
    return new Promise<Response>((resolve) => pending.push({ path, resolve }));
  });
  fireEvent.press(retry);
  await waitFor(() => expect(pending).toHaveLength(2));
  held = false;
  await act(async () => {
    mockCache.setScope(createCacheScope("https://home.test", "next-account"));
    pending.forEach(({ path, resolve }) => resolve(reply(path)));
  });
  await screen.findByText("/welcome");
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(mockShowRefreshNotice).not.toHaveBeenCalled();
});

it.each([false, true])(
  "waits for the committed Continue result before showing the populated Home (knownEmpty=%s)",
  async (knownEmpty) => {
    let reply!: (response: Response) => void;
    let release!: () => void;
    let holdRead = false;
    const publication = new Promise<void>((resolve) => {
      release = resolve;
    });
    const query = fixture.storage.query.bind(fixture.storage);
    jest
      .spyOn(fixture.storage, "query")
      .mockImplementation(async (scope, options) => {
        if (
          holdRead &&
          options.ids?.some((id) => id.includes("navigation-continue-v1"))
        )
          await publication;
        return query(scope, options);
      });
    mockRequest.mockImplementation(async (path: string) => {
      if (path.includes("/continue?"))
        return new Promise<Response>((resolve) => {
          reply = resolve;
        });
      if (path.includes("/source-summary?"))
        return Response.json({
          schema_version: "1",
          collections: {
            reading: {
              count: 1,
              previews: [
                {
                  id: "book",
                  source_type: "epub",
                  item_id: "book",
                  title: "Shelf book",
                },
              ],
            },
            podcast: { count: 0, previews: [] },
            audiobook: { count: 0, previews: [] },
            "visual-reading": { count: 0, previews: [] },
          },
        });
      throw new Error(`Unexpected Home request: ${path}`);
    });
    try {
      render(
        <QueryClientProvider client={client}>
          <NavScreen />
        </QueryClientProvider>,
      );
      await screen.findByTestId("mobile-home-continue-loading");
      expect(screen.queryByText(/5-minute session/)).toBeNull();
      // Only local publication is held; the real resource commits and its remote
      // synchronization reaches idle, as on the freshly signed-in preview.
      holdRead = true;
      act(() =>
        reply(
          Response.json({
            items: knownEmpty
              ? []
              : [
                  {
                    id: "book",
                    source_type: "epub",
                    content_id: "book",
                    mode: "reading",
                    title: "Continue book",
                    path: "/reading?source_id=epub:book:0",
                  },
                ],
          }),
        ),
      );
      await waitFor(() => {
        expect(mockRequest).toHaveBeenCalledTimes(2);
        const continued = client
          .getQueryCache()
          .getAll()
          .find((entry) =>
            String(entry.queryKey.at(-1)).includes("navigation-continue-v1"),
          );
        expect(continued).toBeDefined();
        expect(continued?.state.fetchStatus).toBe("fetching");
        expect(continued?.state.data).toMatchObject({ complete: false });
        expect(
          fixture.runtime.refreshState(String(continued?.queryKey.at(-1))),
        ).toBe("idle");
      });
      expect(screen.getByTestId("mobile-home-continue-loading")).toBeVisible();
      expect(screen.queryByText(/5-minute session/)).toBeNull();
      expect(screen.queryByText("Continue book")).toBeNull();
      await act(async () => {
        release();
        // TanStack Query delivers the committed reread on the next timer turn.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
      if (knownEmpty) {
        await waitFor(() => {
          expect(
            screen.queryAllByTestId("mobile-home-continue-loading").length,
          ).toBe(0);
        });
        expect(screen.getByText("Shelf book")).toBeVisible();
        expect(screen.queryByText("/welcome")).toBeNull();
      } else {
        expect(await screen.findByText("Continue book")).toBeVisible();
        expect(screen.queryByText(/5-minute session/)).toBeNull();
      }
      expect(screen.queryByTestId("mobile-home-continue-loading")).toBeNull();
    } finally {
      release();
    }
  },
);
