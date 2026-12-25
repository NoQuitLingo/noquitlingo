import React from "react";
import { Pressable, StyleSheet } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import {
  createClientReadQueryClient,
  useReviewBrowseWarmup,
} from "@noquitlingo/shared";
import { reviewWorkspaceResource } from "@noquitlingo/shared/local-data";
import {
  authService,
  publishApiMutation,
  type ReviewWorkspaceUnit,
} from "@noquitlingo/api";
import {
  act,
  cleanupAsync,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native/pure";
import { renderWithProviders } from "../../../test/renderWithProviders";
import { createConsumerLocalDataFixture } from "../../../test/consumerLocalDataFixture";
import {
  reviewBookFixture,
  reviewWorkspaceFixture,
  reviewWorkspaceReply,
} from "../../../test/reviewWorkspaceFixture";
import {
  dismissNativeNotice,
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "../../../components/ui/nativeNotice";
import ReviewHubScreen from "./ReviewHubScreen";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  push: vi.fn(),
  params: {} as Record<string, string>,
  uploadStatus: { pending: 0, activeSync: null as object | null },
  uploadListeners: new Set<() => void>(),
  retryUploads: vi.fn(),
}));
vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  authFetch: (...args: unknown[]) => mocks.request(...args),
}));
vi.mock("../../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => cache,
}));
vi.mock("expo-router", () => ({
  useIsFocused: () => true,
  usePathname: () => "/review",
  useFocusEffect: (callback: () => void | (() => void)) =>
    React.useEffect(callback, [callback]),
  useLocalSearchParams: () => mocks.params,
  useRouter: () => ({ push: mocks.push }),
}));
vi.mock("react-native-reanimated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native-reanimated")>()),
  useAnimatedRef: () => React.useRef(null),
  measure: () => null,
  scrollTo: () => undefined,
}));
// Pixel output is checked on device; the semantic rail also works without a drawing surface.
vi.mock("@shopify/react-native-skia", () => ({
  Skia: { Surface: { Make: () => null } },
  FilterMode: { Linear: 1 },
  MipmapMode: { None: 0 },
}));
vi.mock("../../../components/CachedCoverImage", () => ({
  CachedCoverImage: () => null,
}));
vi.mock("../../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => "review-test-scope",
}));
vi.mock("../../podcast/podcastClipUploadQueue", () => ({
  getPodcastClipUploadStatus: (scopeKey: string) => ({
    ...mocks.uploadStatus,
    scopeKey,
  }),
  subscribePodcastClipUploadStatus: (
    _scopeKey: string,
    listener: () => void,
  ) => {
    mocks.uploadListeners.add(listener);
    return () => {
      mocks.uploadListeners.delete(listener);
    };
  },
  flushPendingPodcastClipUploads: mocks.retryUploads,
}));
vi.mock("../../../utils/analyticsTracker", () => ({
  trackScreenView: vi.fn(),
}));
vi.mock("lucide-react-native", () => {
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

let cache: ClientReadCache;
let queries: ReturnType<typeof createClientReadQueryClient>;
let local: Awaited<ReturnType<typeof createConsumerLocalDataFixture>>;
beforeEach(async () => {
  vi.stubGlobal("requestAnimationFrame", (callback: (time: number) => void) =>
    setTimeout(() => callback(performance.now()), 0),
  );
  vi.stubGlobal(
    "cancelAnimationFrame",
    (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  );
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://hub.test", "test-account"));
  vi.spyOn(authService, "getSessionScope").mockImplementation(() =>
    cache.getScope(),
  );
  queries = createClientReadQueryClient(cache);
  local = await createConsumerLocalDataFixture(cache);
  mocks.request
    .mockReset()
    .mockImplementation(async (path: string) => reviewWorkspaceReply(path));
  mocks.push.mockReset();
  mocks.params = {};
  mocks.uploadStatus = { pending: 0, activeSync: null };
  mocks.retryUploads.mockReset().mockResolvedValue(undefined);
  resetNativeNoticesForTests();
});
afterEach(async () => {
  await cleanupAsync();
  local.dispose();
  queries.dispose();
  cache.dispose();
  resetNativeNoticesForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function mount() {
  return renderWithProviders(
    <QueryClientProvider client={queries.client}>
      <ReviewHubScreen />
    </QueryClientProvider>,
  );
}
async function expandBook() {
  const book = await screen.findByRole("button", { name: "Book one" });
  if (!book.props.accessibilityState.expanded) fireEvent.press(book);
  await screen.findByText("Chapter one");
}
function tabs() {
  return screen
    .UNSAFE_getAllByType(Pressable)
    .filter((node) => node.props.accessibilityRole === "tab");
}
function setUploadStatus(pending: number, activeSync: object | null) {
  mocks.uploadStatus = { pending, activeSync };
  for (const listener of mocks.uploadListeners) listener();
}
function lastRoute() {
  const route = new URL(mocks.push.mock.calls.at(-1)![0], "https://hub.test");
  return {
    pathname: route.pathname,
    params: Object.fromEntries(route.searchParams),
  };
}

const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ#";
const emptySearchInitials = Object.fromEntries(
  [...letters].map((letter) => [letter, 0]),
);
const railTouch = (letter: string, x = 12) => ({
  changedTouches: [{ x, y: (letters.indexOf(letter) + 0.5) * 10 }],
  numberOfTouches: 1,
});
function railEvent(
  rail: ReturnType<typeof screen.getByTestId>,
  handler: "onTouchesDown" | "onTouchesMove" | "onTouchesUp" | "onFinalize",
  touch?: ReturnType<typeof railTouch>,
) {
  if (handler === "onTouchesDown")
    fireEvent(rail, "layout", {
      nativeEvent: { layout: { height: letters.length * 10 } },
    });
  act(() =>
    rail.props.gesture.__handlers[handler](touch, {
      activate() {},
      end() {},
      fail() {},
    }),
  );
}

describe("native Review workspace", () => {
  it("shows one text-only upload notice per sync across tab changes and remounts", async () => {
    const activeSync = {};
    setUploadStatus(1, activeSync);
    const visit = mount();
    await screen.findByText("Book one");
    expect(getActiveNativeNotice()).toBeNull();

    // Leave before the notice is laid out, then return and see it once.
    fireEvent.press(tabs()[1]);
    fireEvent.press(tabs()[0]);
    expect(getActiveNativeNotice()).toBeNull();
    fireEvent.press(tabs()[1]);
    const first = getActiveNativeNotice();
    expect(first).toMatchObject({
      message: { id: "learning:reviewHub.podcast.uploading" },
      placement: "top",
      durationMs: 3000,
    });
    first!.onPresented?.();
    act(() => dismissNativeNotice(first!.id));
    fireEvent.press(tabs()[1]);
    await act(async () => setUploadStatus(2, activeSync));
    expect(getActiveNativeNotice()).toBeNull();

    fireEvent.press(tabs()[0]);
    fireEvent.press(tabs()[1]);
    expect(getActiveNativeNotice()).toBeNull();
    await act(async () => visit.unmount());
    mocks.params = { tab: "podcast" };
    mount();
    expect(getActiveNativeNotice()).toBeNull();

    fireEvent.press(tabs()[0]);
    setUploadStatus(1, {});
    fireEvent.press(tabs()[1]);
    expect(getActiveNativeNotice()?.id).toBeGreaterThan(first!.id);
    await act(async () => setUploadStatus(0, null));
    expect(getActiveNativeNotice()).toBeNull();
  });

  it("keeps first-Clip upload recovery available and refreshes the focused list on acknowledgement", async () => {
    let ready = false;
    let release!: () => void;
    const refreshing = new Promise<void>((resolve) => {
      release = resolve;
    });
    mocks.request.mockImplementation(async (path: string) => {
      const page = reviewWorkspaceFixture(path);
      if (!path.includes("category=podcast")) return Response.json(page);
      if (ready) {
        await refreshing;
        return Response.json(page);
      }
      return Response.json({
        ...page,
        version: "podcast-empty",
        items: [],
        total_count: 0,
        entry_count: 0,
        eligible_task_count: 0,
        initials: {},
      });
    });
    mocks.params = { tab: "podcast" };
    mount();
    try {
      await screen.findByTestId("review-empty-state");
      await act(async () => setUploadStatus(1, {}));
      expect(screen.queryByTestId("review-empty-state")).toBeNull();
      expect(getActiveNativeNotice()).toBeNull();

      await act(async () => setUploadStatus(1, null));
      fireEvent.press(
        screen.getByRole("button", { name: "Retry saved Clip uploads" }),
      );
      expect(mocks.retryUploads).toHaveBeenCalledOnce();
      await act(async () => setUploadStatus(1, {}));

      await act(async () => {
        ready = true;
        setUploadStatus(0, null);
        publishApiMutation(
          cache.getScope(),
          "PUT",
          "/api/podcast-review/clips/12/asset",
        );
      });
      expect(screen.queryByTestId("review-empty-state")).toBeNull();
      release();
      expect(
        await screen.findByRole("button", { name: "Book podcast" }),
      ).toBeTruthy();
    } finally {
      release();
    }
  });

  it("keeps the new-user empty state and disabled alphabet with a mounted warmup and no-store responses", async () => {
    function Warmup() {
      useReviewBrowseWarmup({ cache, browseView: "books" });
      return null;
    }
    mocks.request.mockImplementation(async (path: string) =>
      Response.json(
        {
          ...reviewWorkspaceFixture(path),
          items: [],
          total_count: 0,
          entry_count: 0,
          eligible_task_count: 0,
          initials: {},
        },
        { headers: { "Cache-Control": "private, no-store" } },
      ),
    );
    renderWithProviders(
      <QueryClientProvider client={queries.client}>
        <Warmup />
        <ReviewHubScreen />
      </QueryClientProvider>,
    );
    const message =
      "Look up a word while reading to add it to your review list.";
    await screen.findByText(message);
    await act(async () => {
      await queries.client.invalidateQueries({ queryKey: ["local-data"] });
    });
    expect(screen.getByText(message)).toBeTruthy();

    const chooser = screen.getByRole("button", {
      name: "Choose a source",
      disabled: true,
    });
    fireEvent.press(chooser);
    expect(screen.queryByText("All sources")).toBeNull();
    const rail = screen.getByTestId("review-source-alphabet");
    for (const letter of letters) {
      expect(
        within(rail).getByText(letter).props.accessibilityState.disabled,
      ).toBe(true);
    }
    railEvent(rail, "onTouchesDown", railTouch("C"));
    railEvent(rail, "onTouchesMove", railTouch("M", 24));
    expect(within(rail).getByText("M").props.accessibilityState.selected).toBe(
      false,
    );
    railEvent(rail, "onTouchesUp", railTouch("M", 24));
    expect(screen.getByText(message)).toBeTruthy();
  });
  it("keeps a no-results search visible after keyboard dismissal and clears only the query", async () => {
    mocks.params = { initial: "B" };
    mocks.request.mockImplementation(async (path: string) => {
      const url = new URL(path, "https://hub.test");
      if (!url.pathname.endsWith("/books") || !url.searchParams.has("query"))
        return reviewWorkspaceReply(path);
      const response = reviewWorkspaceReply(path);
      return Response.json(
        {
          ...(await response.json()),
          items: [],
          total_count: 0,
          entry_count: 0,
          eligible_task_count: 0,
          initials: emptySearchInitials,
        },
        { headers: response.headers },
      );
    });
    mount();
    await screen.findByText("Chapter one");
    fireEvent.press(screen.getByLabelText("Search review items"));
    const searchField = () =>
      screen.getByPlaceholderText("Search review items");
    fireEvent.changeText(searchField(), "no-match");
    fireEvent(screen.getByText("Reading"), "touchStart");
    fireEvent(searchField(), "blur");
    await screen.findByText("No matching items");

    expect(searchField().props.value).toBe("no-match");
    expect(screen.getByText("B").props.accessibilityState.disabled).toBe(true);
    expect(
      screen.getByRole("button", { name: "Review", disabled: true }),
    ).toBeTruthy();
    expect(screen.queryByText("Clear filters")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Clear search" }));

    expect(screen.queryByPlaceholderText("Search review items")).toBeNull();
    expect(screen.queryByTestId("review-empty-state")).toBeNull();
    await screen.findByText("Chapter one");
    expect(
      screen.getByRole("button", { name: "Choose a source", selected: true }),
    ).toBeTruthy();
  });

  it("shows each populated search group during a scrub, commits on lift, and restores on cancel", async () => {
    mocks.params = { initial: "B" };
    const chapter = reviewWorkspaceFixture("/api/review-workspace/units")
      .items[0] as ReviewWorkspaceUnit;
    // The first six matches share C. The only S result is on page two.
    const matches = Array.from({ length: 7 }, (_, index) => {
      const title = index === 6 ? "Second book" : `Catalog book ${index + 1}`;
      const units = Array.from({ length: index === 6 ? 24 : 1 }, (_, n) => ({
        ...chapter,
        id: `epub:search:${index}:${n}`,
        unit_index: n,
        source_id: `book:${index + 2}`,
        source_title: title,
        title: index === 6 ? `Second chapter ${n + 1}` : "Catalog chapter",
      }));
      return { ...reviewBookFixture(units), index_initial: title[0] };
    });
    const books = [reviewBookFixture([chapter]), ...matches];
    mocks.request.mockImplementation(async (path: string) => {
      const { pathname, searchParams } = new URL(path, "https://hub.test");
      const page = reviewWorkspaceFixture(path);
      if (searchParams.get("category") !== "reading")
        return reviewWorkspaceReply(path);
      if (pathname.endsWith("/sources"))
        return Response.json({
          ...page,
          items: books,
          total_count: books.length,
          initials: { B: 1, C: 6, S: 1 },
        });
      if (!pathname.endsWith("/books")) return reviewWorkspaceReply(path);
      const searching = searchParams.has("query");
      const results = searching ? matches : books;
      const start = searchParams.has("cursor") ? 6 : 0;
      const complete = start + 6 >= results.length;
      return Response.json({
        ...page,
        items: results.slice(start, start + 6),
        total_count: results.length,
        complete,
        next_cursor: complete ? null : "next",
        initials: searching ? { ...emptySearchInitials, C: 6, S: 1 } : {},
      });
    });

    mount();
    await screen.findByText("Chapter one");
    fireEvent.press(screen.getByLabelText("Search review items"));
    fireEvent.changeText(
      screen.getByPlaceholderText("Search review items"),
      "curious",
    );
    fireEvent(screen.getByText("Reading"), "touchStart");
    await screen.findByText("No matching items");
    const chooseSource = (selected: boolean) =>
      screen.getByRole("button", { name: "Choose a source", selected });
    fireEvent.press(chooseSource(true));
    expect(screen.getByLabelText("B").props.accessibilityState.disabled).toBe(
      false,
    );
    fireEvent.press(screen.getByText("All sources"));
    await screen.findByText("Catalog book 1");
    fireEvent(screen.getByTestId("review-browse-viewport"), "layout", {
      nativeEvent: { layout: { height: 260 } },
    });

    const rail = screen.getByTestId("review-source-alphabet");
    const letter = (initial: string) => within(rail).getByText(initial);
    expect(letter("B").props.accessibilityState.disabled).toBe(true);
    expect(letter("S").props.accessibilityState.disabled).toBe(false);
    expect(screen.queryByText("Second book")).toBeNull();
    railEvent(rail, "onTouchesDown", railTouch("B"));
    railEvent(rail, "onTouchesUp", railTouch("B"));
    expect(chooseSource(false)).toBeTruthy();

    railEvent(rail, "onTouchesDown", railTouch("C"));
    expect(letter("C").props.accessibilityState.selected).toBe(true);
    railEvent(rail, "onTouchesMove", railTouch("S"));
    // S must seek page two and paint the matching rows without a release.
    await screen.findByText("Second chapter 1");
    // Fill the held viewport, but don't mount an entire intermediate book.
    await screen.findByText("Second chapter 4");
    expect(screen.queryByText("Second chapter 24")).toBeNull();
    // The UI-thread strip uses the same five visible rows, but its duplicate
    // titles and actions must not be exposed to assistive technology.
    const hidden = { includeHiddenElements: true };
    const strip = within(screen.getByTestId("review-rail-viewport", hidden));
    await strip.findByText("Second chapter 4", hidden);
    expect(strip.queryByText("Second chapter 5", hidden)).toBeNull();
    expect(screen.getAllByText("Second chapter 1")).toHaveLength(1);
    expect(screen.queryByText("Catalog book 1")).toBeNull();
    railEvent(rail, "onTouchesMove", railTouch("B"));
    expect(letter("S").props.accessibilityState.selected).toBe(true);
    expect(
      StyleSheet.flatten(letter("S").props.style).backgroundColor ??
        "transparent",
    ).toBe("transparent");
    expect(screen.getByText("Second book")).toBeTruthy();
    expect(chooseSource(false)).toBeTruthy();

    railEvent(rail, "onTouchesUp", railTouch("B"));
    expect(screen.getByText("Second chapter 1")).toBeTruthy();
    expect(screen.getByText("Second chapter 24")).toBeTruthy();
    expect(chooseSource(true)).toBeTruthy();

    railEvent(rail, "onTouchesDown", railTouch("C"));
    expect(screen.getByText("Catalog book 1")).toBeTruthy();
    expect(screen.queryByText("Second book")).toBeNull();
    railEvent(rail, "onTouchesUp", railTouch("C", 90));
    expect(letter("S").props.accessibilityState.selected).toBe(true);
    expect(screen.getByText("Second chapter 24")).toBeTruthy();
    expect(screen.queryByText("Catalog book 1")).toBeNull();

    fireEvent.press(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByText("B").props.accessibilityState.disabled).toBe(false);
  });

  it("keeps the previous book and letter colors during search, then shows the confirmed empty result", async () => {
    mocks.params = { query: "garden" };
    const chapter = reviewWorkspaceFixture("/api/review-workspace/units")
      .items[0] as ReviewWorkspaceUnit;
    const garden = {
      ...reviewBookFixture([
        {
          ...chapter,
          source_id: "book:3",
          source_title: "Secret Garden",
          id: "epub:garden:0",
        },
      ]),
      index_initial: "S",
    };
    const pending = Promise.withResolvers<void>();
    mocks.request.mockImplementation(async (path: string) => {
      const { pathname, searchParams } = new URL(path, "https://hub.test");
      const page = reviewWorkspaceFixture(path);
      if (
        pathname.endsWith("/sources") &&
        searchParams.get("category") === "reading"
      )
        return Response.json({
          ...page,
          items: [page.items[0], garden],
          initials: { B: 1, S: 1 },
        });
      const query = searchParams.get("query");
      if (!pathname.endsWith("/books") || !query)
        return reviewWorkspaceReply(path);
      if (query === "gardens") {
        await pending.promise;
        return Response.json({
          ...page,
          items: [],
          total_count: 0,
          entry_count: 0,
          eligible_task_count: 0,
          initials: emptySearchInitials,
        });
      }
      return Response.json({
        ...page,
        items: [garden],
        initials: { ...emptySearchInitials, S: 1 },
      });
    });

    mount();
    fireEvent.press(
      await screen.findByRole("button", { name: "Secret Garden" }),
    );
    await screen.findByText("Chapter one");
    const letter = (initial: string) => screen.getByText(initial);
    const opacity = (initial: string) =>
      StyleSheet.flatten(letter(initial).props.style).opacity ?? 1;
    const before = { B: opacity("B"), S: opacity("S") };
    expect(before.B).toBeLessThan(before.S);

    try {
      fireEvent.changeText(
        screen.getByPlaceholderText("Search review items"),
        "gardens",
      );
      // The roster stays painted both during debounce and after the request starts.
      expect(screen.getByText("Secret Garden")).toBeTruthy();
      await waitFor(() =>
        expect(mocks.request).toHaveBeenCalledWith(
          expect.stringContaining("query=gardens"),
          expect.anything(),
        ),
      );
      expect({ B: opacity("B"), S: opacity("S") }).toEqual(before);
      expect(
        screen.getByRole("button", {
          name: "Secret Garden",
          expanded: true,
          disabled: true,
        }),
      ).toBeTruthy();
      fireEvent.press(screen.getByText("Chapter one"));
      expect(mocks.push).not.toHaveBeenCalled();
      expect(screen.queryByText("No matching items")).toBeNull();

      const touch = railTouch("S");
      const rail = screen.getByTestId("review-source-alphabet");
      railEvent(rail, "onTouchesDown", touch);
      expect(letter("S").props.accessibilityState.selected).toBe(false);
      railEvent(rail, "onTouchesUp", touch);
      expect(
        screen.getByRole("button", {
          name: "Choose a source",
          selected: false,
        }),
      ).toBeTruthy();
    } finally {
      pending.resolve();
    }
    await screen.findByText("No matching items");
    expect(screen.queryByText("Secret Garden")).toBeNull();
    expect(screen.queryByText("Chapter one")).toBeNull();
    expect(letter("S").props.accessibilityState.disabled).toBe(true);
    expect(opacity("S")).toBe(before.B);
  });

  it("opens the directly selected book and lets you return to All sources even with one book", async () => {
    mocks.params = { source: "book:1" };
    mocks.request.mockImplementation(async (path: string) => {
      const response = reviewWorkspaceReply(path);
      if (!new URL(path, "https://hub.test").pathname.endsWith("/sources"))
        return response;
      const page = await response.json();
      return Response.json(
        {
          ...page,
          items: page.items.slice(0, 1),
          total_count: 1,
          initials: { B: 1 },
        },
        { headers: response.headers },
      );
    });
    mount();
    await screen.findByText("Chapter one");
    const book = () => screen.getByRole("button", { name: "Book one" });
    expect(book().props.accessibilityState.expanded).toBe(true);
    fireEvent.press(book());
    const rail = screen.getByTestId("review-source-alphabet");
    railEvent(rail, "onTouchesDown", railTouch("B"));
    await screen.findByText("Chapter one");
    // Termination restores the selected book, including its collapsed state.
    railEvent(rail, "onFinalize");
    await waitFor(() =>
      expect(book().props.accessibilityState.expanded).toBe(false),
    );
    fireEvent.press(
      screen.getByRole("button", { name: "Choose a source", selected: true }),
    );
    fireEvent.press(screen.getByText("All sources"));
    const availableChooser = () =>
      screen.getByRole("button", {
        name: "Choose a source",
        selected: false,
        disabled: false,
      });
    await waitFor(() => expect(availableChooser()).toBeTruthy());
    fireEvent.press(availableChooser());
    expect(screen.getByText("All sources")).toBeTruthy();
    fireEvent.press(screen.getByText("All sources"));

    expect(within(rail).getByText("B").props.accessibilityState.disabled).toBe(
      false,
    );
    railEvent(rail, "onTouchesDown", railTouch("B"));
    // The last populated letter is retained even without a move event.
    railEvent(rail, "onTouchesUp", railTouch("A"));
    expect(within(rail).getByText("B").props.accessibilityState.selected).toBe(
      true,
    );
  });

  it("maps legacy Sentence links to Reading and opens the complete chapter with its search scope", async () => {
    mocks.params = { tab: "sentence", query: "curious" };
    mount();
    await expandBook();
    const densityButtons = screen.getAllByLabelText(/^(Compact|Context)$/);
    expect(
      densityButtons.map((button) => button.props.accessibilityLabel),
    ).toEqual(["Compact", "Context"]);
    expect(densityButtons[0].props.accessibilityState.selected).toBe(true);
    expect(screen.queryByText("A curious fox jumped.")).toBeNull();
    expect(screen.queryByText("All sources")).toBeNull();
    expect(tabs()).toHaveLength(2);
    expect(tabs()[0].props.accessibilityState.selected).toBe(true);
    fireEvent.press(screen.getByText("Chapter one"));
    expect(lastRoute()).toMatchObject({
      pathname: "/reading/epub%3Abook%3A0",
      params: {
        source_id: "epub:book:0",
        review_unit: "epub:book:0",
        review_query: "curious",
        review_workspace: "1",
      },
    });
    expect(lastRoute().params.review_item_id).toBeUndefined();
    expect(
      new URL(
        lastRoute().params.review_return,
        "https://hub.test",
      ).searchParams.get("density"),
    ).toBe("compact");
  });

  it("keeps the directory independent of search and opens a chapter from its count", async () => {
    mocks.params = { query: "curious" };
    mount();
    await expandBook();
    const searchField = screen.getByPlaceholderText("Search review items");
    expect(searchField.props.value).toBe("curious");
    expect(searchField.props.autoFocus).toBe(false);
    fireEvent.press(screen.getByRole("button", { name: "Choose a source" }));
    await screen.findByText("Book two");
    // The full B bucket is already on screen. Filtering must not blank it for
    // another read, or a fast picker release can miss its source.
    fireEvent.press(screen.getByLabelText("B"));
    expect(screen.getByText("Book two")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Close"));
    await waitFor(() => expect(screen.queryByText("Book two")).toBeNull());
    const calls = mocks.request.mock.calls.filter(([path]) =>
      String(path).includes("/sources?"),
    );
    expect(calls.length).toBeGreaterThan(0);
    expect(
      calls.every(([path]) => {
        const params = new URL(path, "https://hub.test").searchParams;
        return !params.has("query") && !params.has("source_query");
      }),
    ).toBe(true);
    expect(mocks.push).not.toHaveBeenCalled();
    const chapter = screen.getByLabelText("Chapter one");
    fireEvent.press(within(chapter).getByText("2"));
    expect(mocks.push).toHaveBeenCalledTimes(1);
    expect(lastRoute().params).toMatchObject({
      review_unit: "epub:book:0",
      review_query: "curious",
    });
    expect(lastRoute().params.review_task).toBeUndefined();
    expect(lastRoute().params.review_entry).toBeUndefined();
  });

  it("starts Reading review in the committed letter and returns to that letter", async () => {
    mocks.params = { density: "context" };
    mount();
    const rail = screen.getByTestId("review-source-alphabet");
    await waitFor(() =>
      expect(
        within(rail).getByText("B").props.accessibilityState.disabled,
      ).toBe(false),
    );
    const touch = railTouch("B");
    railEvent(rail, "onTouchesDown", touch);
    railEvent(rail, "onTouchesUp", touch);
    await screen.findByText("Chapter one");

    fireEvent.press(screen.getByRole("button", { name: "Review" }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledTimes(1));
    expect(
      mocks.request.mock.calls.some(([path]) => {
        const url = new URL(path, "https://hub.test");
        return (
          url.pathname === "/api/review-workspace/tasks" &&
          url.searchParams.get("source_id") === "book:1"
        );
      }),
    ).toBe(true);
    const { params } = lastRoute();
    expect(params).toMatchObject({
      review_task: "reading_target:00000000-0000-4000-8000-000000000012",
      source_id: "epub:book:0",
    });
    expect(params.review_unit).toBeUndefined();
    const returnTo = new URL(params.review_return, "https://hub.test");
    expect(Object.fromEntries(returnTo.searchParams)).toMatchObject({
      initial: "B",
      density: "context",
    });
  });

  it("keeps every Podcast channel under the selected letter and resumes that filter on return", async () => {
    mocks.params = { tab: "podcast" };
    const episode = reviewWorkspaceFixture(
      "/api/review-workspace/units?category=podcast",
    ).items[0] as ReviewWorkspaceUnit;
    const channels = [
      reviewBookFixture([
        episode,
        { ...episode, id: "episode:80", episode_id: 80, title: "Episode two" },
      ]),
      reviewBookFixture([
        {
          ...episode,
          id: "episode:82",
          episode_id: 82,
          source_id: "podcast:2",
          source_title: "Bright Ideas",
          title: "A bright idea",
        },
      ]),
      {
        ...reviewBookFixture([
          {
            ...episode,
            id: "episode:83",
            episode_id: 83,
            source_id: "podcast:3",
            source_title: "News Roundup",
            title: "This week's news",
          },
        ]),
        index_initial: "N",
      },
    ];
    mocks.request.mockImplementation(async (path: string) => {
      const url = new URL(path, "https://hub.test");
      const body = reviewWorkspaceFixture(path);
      if (
        url.searchParams.get("category") === "podcast" &&
        [
          "/api/review-workspace/books",
          "/api/review-workspace/sources",
        ].includes(url.pathname)
      ) {
        return Response.json({
          ...body,
          items: channels,
          total_count: channels.length,
          initials: { B: 2, N: 1 },
        });
      }
      return reviewWorkspaceReply(path);
    });
    const initialVisit = mount();
    await screen.findByText("News Roundup");
    await waitFor(() =>
      expect(screen.getByText("B").props.accessibilityState.disabled).toBe(
        false,
      ),
    );
    const rail = screen.getByTestId("review-source-alphabet");
    railEvent(rail, "onTouchesDown", railTouch("B"));
    railEvent(rail, "onTouchesUp", railTouch("B"));
    expect(screen.queryByText("News Roundup")).toBeNull();
    expect(screen.queryByText("Episode one")).toBeNull();
    expect(screen.getByText("Bright Ideas")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Book podcast" }));
    await screen.findByText("Episode two");
    expect(screen.queryByText("A bright idea")).toBeNull();
    fireEvent.press(screen.getByText("Episode one"));
    const returnTo =
      "/review?category=podcast&initial=B&density=compact&restore=1";
    expect(lastRoute()).toMatchObject({
      pathname: "/review/podcast-clips",
      params: { episode: "81", returnTo },
    });
    fireEvent.press(screen.getByRole("button", { name: "Start review" }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledTimes(2));
    expect(lastRoute().params).toMatchObject({
      review_source: "podcast:1",
      returnTo,
    });
    await act(async () => initialVisit.unmount());
    mocks.params = Object.fromEntries(
      new URL(returnTo, "https://hub.test").searchParams,
    );
    mount();
    await screen.findByText("Episode two");
    expect(screen.queryByText("News Roundup")).toBeNull();
    expect(screen.queryByText("A bright idea")).toBeNull();
    fireEvent.press(screen.getByText("Reading"));
    await expandBook();
    expect(tabs()[0].props.accessibilityState.selected).toBe(true);
  });

  it("warms one more source page and stays busy until the new rows are readable", async () => {
    const unit = reviewWorkspaceFixture("/api/review-workspace/units")
      .items[0] as ReviewWorkspaceUnit;
    const books = Array.from({ length: 13 }, (_, index) =>
      reviewBookFixture([
        {
          ...unit,
          id: `epub:browse:${index}`,
          source_id: `book:browse:${index}`,
          source_title: `Catalog book ${index + 1}`,
        },
      ]),
    );
    const tail = Promise.withResolvers<void>();
    const expandedRead = Promise.withResolvers<void>();
    const allowRead = Promise.withResolvers<void>();
    const storage = local.storage;
    const query = storage.query.bind(storage);
    vi.spyOn(storage, "query").mockImplementation(async (scope, input) => {
      if (
        input.collection === "resource-snapshots" &&
        input.ids?.length === 12
      ) {
        expandedRead.resolve();
        await allowRead.promise;
      }
      return query(scope, input);
    });
    const cursors: Array<string | null> = [];
    mocks.request.mockImplementation(async (path: string) => {
      const url = new URL(path, "https://hub.test");
      if (!url.pathname.endsWith("/books")) return reviewWorkspaceReply(path);
      const cursor = url.searchParams.get("cursor");
      cursors.push(cursor);
      if (cursor === "second") await tail.promise;
      const start = cursor === "third" ? 12 : cursor === "second" ? 6 : 0;
      return Response.json({
        ...reviewWorkspaceFixture(path),
        items: books.slice(start, start + 6),
        total_count: books.length,
        next_cursor: start === 0 ? "second" : start === 6 ? "third" : null,
        complete: start === 12,
      });
    });
    const footer = () => screen.getByRole("button", { name: "Load more" });
    const booksResource = reviewWorkspaceResource(
      undefined,
      "books",
      { category: "reading" },
      12,
      6,
    );
    mount();
    try {
      await screen.findByText("Catalog book 1");
      await waitFor(() => expect(cursors).toEqual([null, "second"]));
      expect(footer().props.accessibilityState.busy).toBe(true);
      await act(async () => {
        tail.resolve();
        await expandedRead.promise;
      });
      await waitFor(() =>
        expect(local.runtime.refreshState(booksResource.id)).toBe("idle"),
      );
      expect(screen.queryByText("Catalog book 7")).toBeNull();
      expect(footer().props.accessibilityState.busy).toBe(true);
    } finally {
      await act(async () => {
        tail.resolve();
        allowRead.resolve();
      });
    }
    await screen.findByText("Catalog book 7");
    expect(footer().props.accessibilityState.busy).toBe(false);
    expect(cursors).toEqual([null, "second"]);
  });

  it("recovers the next page through a single footer control and keeps the first page", async () => {
    const unit = reviewWorkspaceFixture("/api/review-workspace/units")
      .items[0] as ReviewWorkspaceUnit;
    const books = Array.from({ length: 7 }, (_, index) =>
      reviewBookFixture([
        {
          ...unit,
          id: `epub:fixture:${index}`,
          source_id: `book:fixture:${index}`,
          source_title: `Catalog book ${index + 1}`,
        },
      ]),
    );
    let failNextPage = true;
    mocks.request.mockImplementation(async (path: string) => {
      const url = new URL(path, "https://hub.test");
      if (!url.pathname.endsWith("/books")) return reviewWorkspaceReply(path);
      const isTail = url.searchParams.get("cursor") === "next";
      if (isTail && failNextPage) return new Response(null, { status: 503 });
      return Response.json({
        ...reviewWorkspaceFixture(path),
        items: isTail ? books.slice(6) : books.slice(0, 6),
        total_count: books.length,
        next_cursor: isTail ? null : "next",
        complete: isTail,
      });
    });
    mount();
    await screen.findByText("We couldn't load more reviews.");
    expect(screen.getByText("Catalog book 1")).toBeTruthy();
    expect(screen.queryByText("We couldn't load your reviews.")).toBeNull();
    failNextPage = false;
    fireEvent.press(screen.getByRole("button", { name: "Load more reviews" }));
    await screen.findByText("Catalog book 7");
    expect(screen.getByText("Catalog book 1")).toBeTruthy();
  });

  it("keeps Reading usable after Podcast acquisition fails", async () => {
    mocks.request.mockImplementation(async (path: string) => {
      if (path.includes("category=podcast"))
        throw new Error("private provider error");
      return reviewWorkspaceReply(path);
    });
    mount();
    await expandBook();
    fireEvent.press(screen.getByText("Podcasts"));
    await screen.findByText("We couldn't load your reviews.");
    expect(screen.queryByText("private provider error")).toBeNull();
    fireEvent.press(screen.getByText("Reading"));
    await expandBook();
  });

  it("retries a failed catalog and reports explicit launch failures without navigating", async () => {
    mocks.request.mockRejectedValue(new Error("private acquisition error"));
    mount();
    await screen.findByText("We couldn't load your reviews.");
    expect(screen.queryByText("Try again")).toBeNull();
    mocks.request.mockImplementation(async (path: string) => {
      if (path.includes("/tasks?")) throw new Error("private launch error");
      return reviewWorkspaceReply(path);
    });
    fireEvent.press(screen.getByRole("button", { name: "Reload reviews" }));
    await expandBook();
    fireEvent.press(screen.getByText("Review"));
    await waitFor(() =>
      expect(getActiveNativeNotice()).toMatchObject({
        message: { id: "learning:reviewHub.unavailableNotice" },
        tone: "warning",
      }),
    );
    expect(mocks.push).not.toHaveBeenCalled();
    expect(screen.queryByText("private launch error")).toBeNull();
    expect(screen.getByText("Chapter one")).toBeTruthy();
  });
});
