import React from "react";
import {
  act,
  cleanupAsync,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@lumoralingo/shared/client-cache";
import { createClientReadQueryClient } from "@lumoralingo/shared";
import { authService } from "@lumoralingo/api";
import ReviewHubScreen from "./ReviewHubScreen";
import { createConsumerLocalDataFixture } from "../../../test/consumerLocalDataFixture";
import { reviewWorkspaceReply } from "../../../test/reviewWorkspaceFixture";

const mockHub = {
  request: jest.fn(),
  focused: true,
  host: "https://account-a.example",
};
let mockCache: ClientReadCache;
let queries: ReturnType<typeof createClientReadQueryClient>;
let local: Awaited<ReturnType<typeof createConsumerLocalDataFixture>>;
jest.mock("@lumoralingo/api", () => ({
  ...jest.requireActual("@lumoralingo/api"),
  authFetch: (...args: unknown[]) => mockHub.request(...args),
}));
jest.mock("../../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    useIsFocused: () => mockHub.focused,
    usePathname: () => "/review",
    useFocusEffect: (callback: () => void | (() => void)) =>
      useEffect(() => {
        if (mockHub.focused) return callback();
      }, [callback, mockHub.focused]),
    useLocalSearchParams: () => ({ tab: "reading" }),
    useRouter: () => ({ push: jest.fn() }),
  };
});
jest.mock("../../../utils/analyticsTracker", () => ({
  trackScreenView: jest.fn(),
}));
jest.mock("../ReviewPodcastUploadStatus", () => ({
  ReviewPodcastUploadStatus: () => null,
}));
// CachedCoverImage's byte authorization has dedicated isolation tests. This
// integration verifies the workspace supplies the current deployment URL.
jest.mock("../../../components/CachedCoverImage", () => ({
  CachedCoverImage: "ReviewCoverImage",
}));
jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    BookOpen: Icon,
    Headphones: Icon,
    Search: Icon,
    Library: Icon,
    LayoutList: Icon,
    List: Icon,
    ChevronDown: Icon,
    ChevronRight: Icon,
    X: Icon,
  };
});
const metrics = {
  frame: { height: 844, width: 390, x: 0, y: 0 },
  insets: { bottom: 24, left: 0, right: 0, top: 24 },
};
function tree() {
  return (
    <SafeAreaProvider initialMetrics={metrics}>
      <QueryClientProvider client={queries.client}>
        <ReviewHubScreen />
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
const images = () => screen.UNSAFE_queryAllByType("ReviewCoverImage" as never);
beforeEach(async () => {
  mockHub.focused = true;
  mockHub.host = "https://account-a.example";
  mockHub.request
    .mockReset()
    .mockImplementation(async (path: string) => reviewWorkspaceReply(path));
  mockCache = new ClientReadCache(createMemoryCacheStorage());
  mockCache.setScope(createCacheScope(mockHub.host, "a"));
  jest
    .spyOn(authService, "getSessionScope")
    .mockImplementation(() => mockCache.getScope());
  jest.spyOn(authService, "getBaseUrl").mockImplementation(() => mockHub.host);
  queries = createClientReadQueryClient(mockCache);
  local = await createConsumerLocalDataFixture(mockCache);
});
afterEach(async () => {
  await cleanupAsync();
  local.dispose();
  queries.dispose();
  mockCache.dispose();
  jest.restoreAllMocks();
});

it("passes the current deployment thumbnail to the scoped image owner without embedding a token", async () => {
  render(tree());
  await screen.findByText("Chapter one");
  expect(images()).toHaveLength(1);
  const source = images()[0].props.source;
  const url = new URL(source.uri);
  expect(url.origin).toBe("https://account-a.example");
  expect(url.searchParams.get("path")).toBe("cover-thumb");
  expect(url.searchParams.has("token")).toBe(false);
  expect(source.headers).toBeUndefined();
});

it("retains the chapter and its cover during blur and a failed refresh", async () => {
  const view = render(tree());
  await screen.findByText("Chapter one");
  const cover = images()[0];
  mockHub.focused = false;
  view.rerender(tree());
  mockHub.focused = true;
  view.rerender(tree());
  expect(images()[0]).toBe(cover);
  mockHub.request.mockRejectedValue(new Error("private network error"));
  fireEvent(screen.getByText("Chapter one"), "refresh");
  await screen.findByText("Try again");
  expect(images()[0]).toBe(cover);
  expect(screen.getByText("Chapter one")).toBeTruthy();
  expect(screen.queryByText("private network error")).toBeNull();
});

it("retires an old account's pending catalog before showing the next account cover", async () => {
  let finishOld!: () => void;
  mockHub.request.mockImplementation(
    (path: string) =>
      new Promise<Response>((resolve) => {
        if (path.includes("/units?"))
          finishOld = () =>
            resolve(reviewWorkspaceReply(path, "Old account book"));
        else resolve(reviewWorkspaceReply(path));
      }),
  );
  const view = render(tree());
  await waitFor(() => expect(finishOld).toBeDefined());
  mockHub.host = "https://account-b.example";
  mockHub.request.mockImplementation(async (path: string) =>
    reviewWorkspaceReply(path, "Current account book"),
  );
  await act(async () =>
    mockCache.setScope(createCacheScope(mockHub.host, "b")),
  );
  view.rerender(tree());
  await screen.findByText("Current account book");
  await act(async () => finishOld());
  expect(screen.queryByText("Old account book")).toBeNull();
  expect(images()).toHaveLength(1);
  expect(new URL(images()[0].props.source.uri).origin).toBe(
    "https://account-b.example",
  );
});
