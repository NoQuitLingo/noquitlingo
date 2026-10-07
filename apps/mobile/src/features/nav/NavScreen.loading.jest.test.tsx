import React from "react";
import {
  act,
  cleanupAsync,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../test/localDataFixture";
import NavScreen from "./screens/NavScreen";

let mockCache: ClientReadCache;
const mockRequest = jest.fn();
jest.mock("@lumoralingo/api", () => ({
  ...jest.requireActual("@lumoralingo/api"),
  authFetch: (...args: unknown[]) => mockRequest(...args),
}));
jest.mock("lucide-react-native", () => ({
  ArrowLeft: () => null,
  ArrowRight: () => null,
  Download: () => null,
  ListMusic: () => null,
  Search: () => null,
}));
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn() }),
  useFocusEffect: () => undefined,
}));
jest.mock("./useRefreshDashboardOnFocus", () => ({
  useRefreshDashboardOnFocus: () => undefined,
}));
jest.mock("./components/NavCoverAuthBoundary", () => ({
  NavCoverAuthBoundary: ({ children }: { children: React.ReactNode }) =>
    children,
}));
jest.mock("../../components/nav/MobileNavBackdrop", () => ({
  MobileNavBackdrop: () => null,
}));
jest.mock("./components/HomeCollectionRail", () => ({
  HomeCollectionRail: () => null,
}));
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

it.each([false, true])(
  "never paints onboarding before the committed Continue result publishes (knownEmpty=%s)",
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
      act(() => release());
      if (knownEmpty)
        expect(await screen.findByText(/5-minute session/)).toBeVisible();
      else {
        expect(await screen.findByText("Continue book")).toBeVisible();
        expect(screen.queryByText(/5-minute session/)).toBeNull();
      }
      expect(screen.queryByTestId("mobile-home-continue-loading")).toBeNull();
    } finally {
      release();
    }
  },
);
