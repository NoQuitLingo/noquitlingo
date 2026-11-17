import React from "react";
import { FlatList } from "react-native";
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
import {
  reviewWorkspaceFixture,
  reviewWorkspaceReply,
} from "../../../test/reviewWorkspaceFixture";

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
  await screen.findByRole("button", { name: "Book one" });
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
  fireEvent.press(await screen.findByRole("button", { name: "Book one" }));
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

it("collapses chapters under one cover and keeps counts on each chapter disclosure", async () => {
  mockHub.request.mockImplementation(async (path: string) => {
    const body = reviewWorkspaceFixture(path);
    if (new URL(path, mockHub.host).pathname.endsWith("/units")) {
      body.items = [
        body.items[0],
        {
          ...(body.items[0] as object),
          id: "epub:book:1",
          title: "Chapter two",
          unit_index: 1,
          entry_count: 13,
        },
      ];
      body.total_count = 2;
    }
    return Response.json(body);
  });
  render(tree());
  const book = await screen.findByRole("button", { name: "Book one" });
  expect(book.props.accessibilityState.expanded).toBe(false);
  expect(screen.queryByText("Chapter one")).toBeNull();
  expect(images()).toHaveLength(1);
  const cover = images()[0];

  fireEvent.press(book);
  await screen.findByText("Chapter two");
  expect(screen.getAllByText("Book one")).toHaveLength(1);
  expect(images()).toHaveLength(1);
  expect(images()[0] === cover).toBe(true);
  expect(screen.getByText("13")).toBeTruthy();
  expect(screen.queryByText("13 items")).toBeNull();
  const agenda = screen.getByRole("button", {
    name: "Chapter agenda · Chapter one",
  });
  expect(agenda.props.accessibilityValue.text).toBe("2 items");
  fireEvent.press(agenda);
  await screen.findByText("curious");

  fireEvent.press(screen.getByRole("button", { name: "Book one" }));
  expect(screen.queryByText("Chapter one")).toBeNull();
  expect(screen.queryByText("curious")).toBeNull();
  expect(images()[0] === cover).toBe(true);
  fireEvent.press(screen.getByRole("button", { name: "Book one" }));
  await screen.findByText("curious");
  expect(images()[0] === cover).toBe(true);
});

it("pins only book headers and brings a folded book back into view without closing its neighbors", async () => {
  mockHub.request.mockImplementation(async (path: string) => {
    const body = reviewWorkspaceFixture(path);
    const url = new URL(path, mockHub.host);
    if (
      url.pathname.endsWith("/units") &&
      url.searchParams.get("category") === "reading"
    ) {
      const first = body.items[0] as object;
      body.items = [
        first,
        ...Array.from({ length: 3 }, (_, index) => ({
          ...first,
          id: `epub:second:${index}`,
          source_id: "book:2",
          source_title: "Book two",
          title: `Second book chapter ${index + 1}`,
          unit_index: index,
        })),
        {
          ...first,
          id: "epub:third:0",
          source_id: "book:3",
          source_title: "Book three",
          title: "Third book chapter",
        },
      ];
      body.total_count = 5;
    }
    return Response.json(body);
  });
  const scroll = jest
    .spyOn(FlatList.prototype, "scrollToIndex")
    .mockImplementation(() => {});
  render(tree());
  const list = () => screen.UNSAFE_getByType(FlatList);
  expect(list().props.removeClippedSubviews).toBe(false);
  const first = await screen.findByRole("button", { name: "Book one" });
  const second = screen.getByRole("button", { name: "Book two" });
  expect(list().props.stickyHeaderIndices).toEqual([0, 1, 2]);

  fireEvent.press(first);
  fireEvent.press(second);
  await screen.findByText("Second book chapter 3");
  expect(list().props.stickyHeaderIndices).toEqual([0, 2, 6]);
  expect(scroll).not.toHaveBeenCalled();
  const neighborCover = images()[0];
  act(() =>
    list().props.onViewableItemsChanged({
      viewableItems: [
        { item: list().props.data.find((row) => row.id === "epub:second:1") },
      ],
    }),
  );

  fireEvent.press(screen.getByRole("button", { name: "Book two" }));
  expect(scroll).toHaveBeenLastCalledWith({
    index: 2,
    viewPosition: 0,
    animated: false,
  });
  expect(screen.queryByText("Second book chapter 1")).toBeNull();
  expect(screen.getByText("Chapter one")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Book two" }).props.accessibilityState
      .expanded,
  ).toBe(false);
  expect(list().props.stickyHeaderIndices).toEqual([0, 2, 3]);
  expect(images()[0]).toBe(neighborCover);
  const foldedCover = images()[1];
  fireEvent.press(screen.getByRole("button", { name: "Book two" }));
  await screen.findByText("Second book chapter 3");
  expect(images()[1] === foldedCover).toBe(true);

  fireEvent.press(screen.getByText("Podcasts"));
  await screen.findByText("Episode one");
  expect(list().props.stickyHeaderIndices).toEqual([]);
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
