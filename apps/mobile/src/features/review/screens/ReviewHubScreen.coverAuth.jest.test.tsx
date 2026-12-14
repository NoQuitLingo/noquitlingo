import "react-native-gesture-handler/jestSetup";
import React from "react";
import { FlatList } from "react-native";
import {
  GestureHandlerRootView,
  State,
  type PanGesture,
} from "react-native-gesture-handler";
import {
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import {
  act,
  cleanupAsync,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@lumoralingo/shared/client-cache";
import { createClientReadQueryClient } from "@lumoralingo/shared";
import { reviewWorkspaceResource } from "@lumoralingo/shared/local-data";
import {
  authService,
  type ReviewWorkspaceBook,
  type ReviewWorkspaceUnit,
} from "@lumoralingo/api";
import ReviewHubScreen from "./ReviewHubScreen";
import { NativeBottomSheet } from "../../../components/ui/NativeBottomSheet";
import { createConsumerLocalDataFixture } from "../../../test/consumerLocalDataFixture";
import {
  reviewBookFixture,
  reviewWorkspaceFixture,
  reviewWorkspaceReply,
} from "../../../test/reviewWorkspaceFixture";

const mockHub = {
  request: jest.fn(),
  push: jest.fn(),
  focused: true,
  params: { tab: "reading" } as Record<string, string>,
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
    useLocalSearchParams: () => mockHub.params,
    useRouter: () => ({ push: mockHub.push }),
  };
});
// Keep the measured pager width and the settled page across React renders.
jest.mock("react-native-reanimated", () => {
  const mock = require("react-native-reanimated/mock");
  const { useRef } = require("react");
  return {
    ...mock,
    useSharedValue: (value: unknown) =>
      useRef(mock.useSharedValue(value)).current,
  };
});
// Exercise native gestures and the semantic rail without the GPU surface.
jest.mock("@shopify/react-native-skia", () => ({
  Skia: { Surface: { Make: () => null } },
  FilterMode: { Linear: 1 },
  MipmapMode: { None: 0 },
}));
jest.mock("../../../components/ui/NativeBottomSheet", () => ({
  NativeBottomSheet: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock("../../../utils/analyticsTracker", () => ({
  trackScreenView: jest.fn(),
}));
jest.mock("../ReviewPodcastUploadStatus", () => ({
  ReviewPodcastUploadStatus: () => null,
  usePodcastClipUploadStatus: () => null,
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
    RefreshCw: Icon,
    X: Icon,
  };
});
const metrics = {
  frame: { height: 844, width: 390, x: 0, y: 0 },
  insets: { bottom: 24, left: 0, right: 0, top: 24 },
};
function tree() {
  return (
    <GestureHandlerRootView>
      <SafeAreaProvider initialMetrics={metrics}>
        <QueryClientProvider client={queries.client}>
          <ReviewHubScreen />
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
const images = () => screen.UNSAFE_queryAllByType("ReviewCoverImage" as never);
const list = (category = "reading") =>
  within(screen.getByTestId(`review-tab-page-${category}`)).UNSAFE_getByType(
    FlatList,
  );
let clockAdvance = 0;
beforeEach(async () => {
  clockAdvance = 0;
  const now = Date.now;
  jest.spyOn(Date, "now").mockImplementation(() => now() + clockAdvance);
  mockHub.focused = true;
  mockHub.params = { tab: "reading" };
  mockHub.push.mockClear();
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

function swipe(
  translationX: number,
  state: typeof State.END | typeof State.CANCELLED = State.END,
) {
  act(() => {
    fireGestureHandler<PanGesture>(getByGestureTestId("review-page-swipe"), [
      { state: State.BEGAN },
      { state: State.ACTIVE, translationX: 0 },
      { state: State.ACTIVE, translationX },
      { state, translationX, velocityX: 0 },
    ]);
  });
}

it("keeps the empty Reading message visible on swipe-back during refresh", async () => {
  const books = reviewWorkspaceResource(
    undefined,
    "books",
    { category: "reading" },
    6,
  );
  const message = "Look up a word while reading to add it to your review list.";
  const release = Promise.withResolvers<void>();
  const refreshStarted = jest.fn();
  let returningNewBooks = false;
  mockHub.request.mockImplementation(async (path: string) => {
    const url = new URL(path, mockHub.host);
    if (
      !url.pathname.endsWith("/books") ||
      url.searchParams.get("category") !== "reading"
    ) {
      return reviewWorkspaceReply(path);
    }
    if (returningNewBooks) {
      refreshStarted();
      await release.promise;
      return reviewWorkspaceReply(path);
    }
    return Response.json({
      ...reviewWorkspaceFixture(path),
      items: [],
      total_count: 0,
      entry_count: 0,
      eligible_task_count: 0,
      version: "fixture:empty-reading",
    });
  });

  await render(tree());
  fireEvent(screen.getByTestId("review-tab-viewport"), "layout", {
    nativeEvent: { layout: { width: 360 } },
  });
  await screen.findByText(message);
  await waitFor(() =>
    expect(local.runtime.refreshState(books.id)).toBe("idle"),
  );
  swipe(-180);
  await screen.findByRole("button", { name: "Book podcast" });
  // Let the saved Reading result become stale while Podcasts is visible.
  clockAdvance = 31_000;
  returningNewBooks = true;
  try {
    swipe(180);
    expect(screen.getByRole("tab", { name: "Reading" })).toBeSelected();
    await waitFor(() => expect(refreshStarted).toHaveBeenCalled());
    expect(screen.getByText(message)).toBeTruthy();
  } finally {
    await act(async () => release.resolve());
  }
  await screen.findByRole("button", { name: "Book one" });
  expect(screen.queryByText(message)).toBeNull();
});

it("keeps each Review tab's filter across swipes and resets on reselect", async () => {
  mockHub.params = { tab: "reading", initial: "B" };
  render(tree());
  fireEvent(screen.getByTestId("review-tab-viewport"), "layout", {
    nativeEvent: { layout: { width: 360 } },
  });
  const tab = (name: string) => screen.getByRole("tab", { name });
  const letter = () => screen.getByLabelText("B");
  const chooser = () => screen.getByRole("button", { name: "Choose a source" });
  await screen.findByRole("button", { name: "Book one" });
  expect(letter()).toBeSelected();
  swipe(-36);
  expect(tab("Reading")).toBeSelected();
  swipe(-180, State.CANCELLED);
  expect(tab("Reading")).toBeSelected();
  expect(letter()).toBeSelected();

  swipe(-180);
  expect(tab("Podcasts")).toBeSelected();
  await waitFor(() => expect(chooser()).toBeEnabled());
  fireEvent.press(chooser());
  const sourcePicker = within(screen.UNSAFE_getByType(NativeBottomSheet));
  fireEvent.press(
    await sourcePicker.findByRole("button", { name: "Book podcast" }),
  );
  await screen.findByText("Episode one");
  expect(chooser()).toBeSelected();

  swipe(180);
  expect(tab("Reading")).toBeSelected();
  expect(letter()).toBeSelected();
  await screen.findByRole("button", { name: "Book one" });

  swipe(-180);
  expect(tab("Podcasts")).toBeSelected();
  expect(chooser()).toBeSelected();
  await screen.findByText("Episode one");

  fireEvent.press(tab("Podcasts"));
  expect(chooser()).not.toBeSelected();
});

it("starts the eligible podcast selection from a collapsed catalogue with saved, not due, counts", async () => {
  await render(tree());
  await fireEvent.press(screen.getByRole("tab", { name: "Podcasts" }));
  await screen.findByText("2 saved");
  expect(screen.queryByText("curious")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Start review" }));
  await waitFor(() => expect(mockHub.push).toHaveBeenCalledTimes(1));
  const destination = String(mockHub.push.mock.calls[0][0]);
  expect(destination).toContain("episode=81");
  expect(destination).toContain("clip=12");
  expect(destination).toContain("review_scope=selection");
});

it.each(["button", "automatic"])(
  "pages whole books via %s after lookahead, expands locally and removes the terminal footer",
  async (trigger) => {
    const chapter = reviewWorkspaceFixture("/api/review-workspace/units")
      .items[0] as ReviewWorkspaceUnit;
    const books = Array.from({ length: 13 }, (_, bookIndex) =>
      reviewBookFixture(
        Array.from({ length: bookIndex === 0 ? 8 : 1 }, (_, unitIndex) => ({
          ...chapter,
          id: `unit:${bookIndex + 1}:${unitIndex}`,
          source_id: `book:${bookIndex + 1}`,
          source_title: `Book ${bookIndex + 1}`,
          title: `Chapter ${bookIndex + 1}.${unitIndex + 1}`,
          unit_index: unitIndex,
        })),
      ),
    );
    mockHub.request.mockImplementation(async (path: string) => {
      const url = new URL(path, mockHub.host);
      const body = reviewWorkspaceFixture(path);
      if (url.pathname.endsWith("/sources")) {
        return Response.json({
          ...body,
          items: books,
          total_count: books.length,
          initials: { B: books.length },
        });
      }
      if (!url.pathname.endsWith("/books"))
        throw new Error("Unexpected chapter fetch");
      const cursor = url.searchParams.get("cursor");
      const start =
        cursor === "last-books" ? 12 : cursor === "next-books" ? 6 : 0;
      return Response.json({
        ...body,
        items: books.slice(start, start + 6),
        total_count: books.length,
        entry_count: 40,
        eligible_task_count: 20,
        next_cursor:
          start === 0 ? "next-books" : start === 6 ? "last-books" : null,
        complete: start === 12,
      });
    });
    render(tree());
    const first = await screen.findByRole("button", { name: "Book 1" });
    await waitFor(() => {
      expect(list().props.data).toHaveLength(12);
      expect(screen.getByRole("button", { name: "Load more" })).toBeEnabled();
    });
    expect(screen.queryByText("Chapter 1.1")).toBeNull();
    const requestsBeforeExpansion = mockHub.request.mock.calls.length;
    fireEvent.press(first);
    await screen.findByText("Chapter 1.1");
    expect(
      list().props.data.filter((row: { kind: string }) => row.kind === "unit"),
    ).toHaveLength(8);
    fireEvent.press(screen.getByRole("button", { name: "Book 1" }));
    fireEvent.press(screen.getByRole("button", { name: "Book 1" }));
    await screen.findByText("Chapter 1.1");
    expect(mockHub.request).toHaveBeenCalledTimes(requestsBeforeExpansion);
    fireEvent.press(screen.getByRole("button", { name: "Book 1" }));

    if (trigger === "button") {
      fireEvent.press(screen.getByRole("button", { name: "Load more" }));
    } else {
      fireEvent(list(), "scrollBeginDrag");
      fireEvent(list(), "endReached", { distanceFromEnd: 0 });
    }
    await waitFor(() => expect(list().props.data).toHaveLength(13));
    expect(
      list().props.data.map(
        (row: { unit: ReviewWorkspaceUnit }) => row.unit.source_id,
      ),
    ).toEqual(books.map(({ id }) => id));
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    fireEvent(list(), "endReached", { distanceFromEnd: 0 });
    const bookRequests = mockHub.request.mock.calls
      .map(([path]) => new URL(path, mockHub.host))
      .filter((url) => url.pathname.endsWith("/books"));
    expect(
      bookRequests.map((url) => [
        url.searchParams.get("limit"),
        url.searchParams.get("cursor"),
      ]),
    ).toEqual([
      ["6", null],
      ["6", "next-books"],
      ["6", "last-books"],
    ]);
  },
);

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

it("keeps long titles and large item counts compact with full accessible details", async () => {
  const title =
    "Magic Tree House Fact Tracker: Dinosaurs — A Nonfiction Companion to Dinosaurs Before Dark by Mary Pope Osborne and Will Osborne";
  mockHub.request.mockImplementation(async (path: string) => {
    const body = reviewWorkspaceFixture(path);
    if (new URL(path, mockHub.host).pathname.endsWith("/books")) {
      const first = (body.items[0] as ReviewWorkspaceBook).units[0];
      body.items = [
        reviewBookFixture([
          { ...first, source_title: title, entry_count: 1234 },
        ]),
      ];
    }
    return Response.json(body);
  });
  render(tree());
  const book = await screen.findByRole("button", { name: title });
  expect(within(book).getByText("1.2K")).toBeTruthy();
  expect(book.props.accessibilityValue.text).toBe("1234 items");
  expect(screen.getByText(title).props).toMatchObject({
    numberOfLines: 4,
    ellipsizeMode: "tail",
  });
});

it("retains the chapter and cover through blur and a quiet background refresh failure", async () => {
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
  await act(async () => {
    await local.runtime
      .synchronize(
        reviewWorkspaceResource(
          undefined,
          "books",
          { category: "reading" },
          6,
          6,
        ),
        true,
      )
      .catch(() => undefined);
  });
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(images()[0]).toBe(cover);
  expect(screen.getByText("Chapter one")).toBeTruthy();
  expect(screen.queryByText("private network error")).toBeNull();
});

it("totals matching items on the cover and keeps each chapter count on its row", async () => {
  mockHub.request.mockImplementation(async (path: string) => {
    const body = reviewWorkspaceFixture(path);
    if (new URL(path, mockHub.host).pathname.endsWith("/books")) {
      const first = (body.items[0] as ReviewWorkspaceBook).units[0];
      body.items = [
        reviewBookFixture([
          first,
          {
            ...first,
            id: "epub:book:1",
            title: "Chapter two",
            unit_index: 1,
            entry_count: 13,
          },
        ]),
      ];
    }
    return Response.json(body);
  });
  const scroll = jest
    .spyOn(FlatList.prototype, "scrollToIndex")
    .mockImplementation(() => {});
  render(tree());
  const book = await screen.findByRole("button", { name: "Book one" });
  act(() =>
    list().props.onScroll({ nativeEvent: { contentOffset: { y: 40 } } }),
  );
  expect(book.props.accessibilityState.expanded).toBe(false);
  expect(book.props.accessibilityValue.text).toBe("15 items");
  expect(within(book).getByText("15")).toBeTruthy();
  expect(screen.queryByText("Chapter one")).toBeNull();
  expect(images()).toHaveLength(1);
  const cover = images()[0];

  fireEvent.press(book);
  await screen.findByText("Chapter two");
  expect(within(book).getByText("15")).toBeTruthy();
  expect(screen.getAllByText("Book one")).toHaveLength(1);
  expect(images()).toHaveLength(1);
  expect(images()[0] === cover).toBe(true);
  // A partly clipped header can fall below the viewability threshold even
  // though the user has not moved since expanding it.
  act(() =>
    list().props.onViewableItemsChanged({
      viewableItems: [{ item: list().props.data[1] }],
    }),
  );
  expect(screen.getByText("13")).toBeTruthy();
  expect(screen.queryByText("13 items")).toBeNull();
  const chapter = screen.getByRole("button", { name: "Chapter one" });
  expect(chapter.props.accessibilityValue.text).toBe("2 items");
  expect(chapter.props.accessibilityState.expanded).toBeUndefined();

  fireEvent.press(screen.getByRole("button", { name: "Book one" }));
  expect(screen.queryByText("Chapter one")).toBeNull();
  expect(images()[0] === cover).toBe(true);
  fireEvent.press(screen.getByRole("button", { name: "Book one" }));
  const reopened = await screen.findByRole("button", { name: "Chapter one" });
  expect(within(reopened).getByText("2")).toBeTruthy();
  expect(images()[0] === cover).toBe(true);
  fireEvent.press(screen.getByRole("button", { name: "Book one" }));
  expect(screen.queryByText("Chapter one")).toBeNull();
  expect(images()[0] === cover).toBe(true);
  expect(scroll).not.toHaveBeenCalled();
});

it("pins source headers and brings a folded book back into view without closing its neighbors", async () => {
  mockHub.request.mockImplementation(async (path: string) => {
    const body = reviewWorkspaceFixture(path);
    const url = new URL(path, mockHub.host);
    if (
      url.pathname.endsWith("/books") &&
      url.searchParams.get("category") === "reading"
    ) {
      const first = (body.items[0] as ReviewWorkspaceBook).units[0];
      body.items = [
        reviewBookFixture([first]),
        reviewBookFixture(
          Array.from({ length: 3 }, (_, index) => ({
            ...first,
            id: `epub:second:${index}`,
            source_id: "book:2",
            source_title: "Book two",
            title: `Second book chapter ${index + 1}`,
            unit_index: index,
          })),
        ),
        reviewBookFixture([
          {
            ...first,
            id: "epub:third:0",
            source_id: "book:3",
            source_title: "Book three",
            title: "Third book chapter",
          },
        ]),
      ];
      body.total_count = 3;
    }
    return Response.json(body);
  });
  const scroll = jest
    .spyOn(FlatList.prototype, "scrollToIndex")
    .mockImplementation(() => {});
  render(tree());
  expect(list().props.removeClippedSubviews).toBe(false);
  expect(list().props.onRefresh).toBeUndefined();
  expect(list().props.refreshControl).toBeUndefined();
  const first = await screen.findByRole("button", { name: "Book one" });
  const second = screen.getByRole("button", { name: "Book two" });
  expect(list().props.stickyHeaderIndices).toEqual([0, 1, 2]);

  fireEvent.press(first);
  fireEvent.press(second);
  await screen.findByText("Second book chapter 3");
  expect(list().props.stickyHeaderIndices).toEqual([0, 2, 6]);
  expect(scroll).not.toHaveBeenCalled();
  const neighborCover = images()[0];
  const headerKey = list().props.keyExtractor(list().props.data[2]);
  const scrolledKeys: string[] = [];
  scroll.mockImplementation(({ index }) => {
    // FlatList resolves its measured cell by key synchronously inside this call.
    scrolledKeys.push(list().props.keyExtractor(list().props.data[index]));
  });
  act(() => {
    list().props.onScroll({ nativeEvent: { contentOffset: { y: 400 } } });
    list().props.onViewableItemsChanged({
      viewableItems: [
        { item: list().props.data.find((row) => row.id === "epub:second:1") },
      ],
    });
  });

  fireEvent.press(screen.getByRole("button", { name: "Book two" }));
  expect(scrolledKeys).toEqual([headerKey]);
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
  fireEvent.press(await screen.findByRole("button", { name: "Book podcast" }));
  await screen.findByText("Episode one");
  expect(list("podcast").props.stickyHeaderIndices).toEqual([1]);
  expect(list("podcast").props.onRefresh).toBeUndefined();
  expect(list("podcast").props.refreshControl).toBeUndefined();
});

it("retires an old account's pending catalog before showing the next account cover", async () => {
  let finishOld!: () => void;
  mockHub.request.mockImplementation(
    (path: string) =>
      new Promise<Response>((resolve) => {
        if (path.includes("/books?"))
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
