import React from "react";
import { Pressable } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@lumoralingo/shared/client-cache";
import { createClientReadQueryClient } from "@lumoralingo/shared";
import { authService } from "@lumoralingo/api";
import {
  act,
  cleanupAsync,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import { renderWithProviders } from "../../../test/renderWithProviders";
import { createConsumerLocalDataFixture } from "../../../test/consumerLocalDataFixture";
import {
  reviewWorkspaceFixture,
  reviewWorkspaceReply,
} from "../../../test/reviewWorkspaceFixture";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "../../../components/ui/nativeNotice";
import ReviewHubScreen from "./ReviewHubScreen";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  push: vi.fn(),
  params: {} as Record<string, string>,
}));
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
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
vi.mock("../../../components/CachedCoverImage", () => ({
  CachedCoverImage: () => null,
}));
vi.mock("../ReviewPodcastUploadStatus", () => ({
  ReviewPodcastUploadStatus: () => null,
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
function lastRoute() {
  const route = new URL(mocks.push.mock.calls.at(-1)![0], "https://hub.test");
  return {
    pathname: route.pathname,
    params: Object.fromEntries(route.searchParams),
  };
}

describe("native Review workspace", () => {
  it("opens a directly selected book without an extra disclosure", async () => {
    mocks.params = { source: "book:1" };
    mount();
    await screen.findByText("Chapter one");
    expect(
      screen.getByRole("button", { name: "Book one" }).props.accessibilityState
        .expanded,
    ).toBe(true);
  });

  it("can load the next page even when collapsed books do not fill the viewport", async () => {
    mocks.request.mockImplementation(async (path: string) => {
      const body = reviewWorkspaceFixture(path);
      const url = new URL(path, "https://hub.test");
      if (!url.pathname.endsWith("/units")) return Response.json(body);
      const next = url.searchParams.has("cursor");
      return Response.json({
        ...body,
        total_count: 7,
        next_cursor: next ? null : "next-page",
        complete: next,
        items: next
          ? [
              {
                ...(body.items[0] as object),
                id: "epub:second:0",
                source_id: "book:2",
                source_title: "Book two",
                title: "Second book chapter",
              },
            ]
          : Array.from({ length: 6 }, (_, index) => ({
              ...(body.items[0] as object),
              id: `epub:book:${index}`,
              unit_index: index,
              title: index === 0 ? "Chapter one" : `Chapter ${index + 1}`,
            })),
      });
    });
    mount();
    await screen.findByRole("button", { name: "Book one" });
    expect(screen.queryByText("Chapter one")).toBeNull();
    fireEvent.press(await screen.findByRole("button", { name: "Load more" }));
    const second = await screen.findByRole("button", { name: "Book two" });
    fireEvent.press(second);
    await screen.findByText("Second book chapter");
    expect(screen.queryByText("Chapter one")).toBeNull();
  });

  it("maps legacy Sentence links to Reading and opens the complete chapter with its search scope", async () => {
    mocks.params = { tab: "sentence", query: "curious" };
    mount();
    await expandBook();
    expect(
      screen.getByLabelText("Compact").props.accessibilityState.selected,
    ).toBe(true);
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

  it("keeps the directory independent of search and disclosure selects no task", async () => {
    mocks.params = { query: "curious" };
    mount();
    await expandBook();
    fireEvent.press(screen.getByLabelText("Search review items"));
    expect(screen.getByPlaceholderText("Search review items").props.value).toBe(
      "curious",
    );
    expect(screen.queryByLabelText("Compact")).toBeNull();
    fireEvent(screen.getByText("Reading"), "touchStart");
    expect(screen.queryByPlaceholderText("Search review items")).toBeNull();
    expect(screen.getByLabelText("Compact")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Choose a source" }));
    await screen.findByText("Book two");
    expect(screen.queryByPlaceholderText("Search review items")).toBeNull();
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
    fireEvent.press(screen.getByLabelText("Chapter agenda · Chapter one"));
    await screen.findByText("curious");
    expect(mocks.push).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText("curious"));
    expect(lastRoute().params).toMatchObject({
      review_entry: "entry:1",
      review_task: "reading_target:00000000-0000-4000-8000-000000000012",
    });
  });

  it("keeps Review steady through source previews and resolves only the committed task scope", async () => {
    mocks.params = { density: "context" };
    let finishPreview!: () => void;
    const previewResponse = new Promise<void>((resolve) => {
      finishPreview = resolve;
    });
    const isPreviewRequest = (path: string) => {
      const url = new URL(path, "https://hub.test");
      return (
        url.pathname.endsWith("/units") &&
        url.searchParams.get("source_id") === "book:1"
      );
    };
    mocks.request.mockImplementation(async (path: string) => {
      const response = reviewWorkspaceReply(path);
      if (!isPreviewRequest(path)) return response;
      await previewResponse;
      const body = await response.json();
      return Response.json(
        {
          ...body,
          eligible_task_count: 0,
          items: body.items.map((item: Record<string, unknown>) => ({
            ...item,
            eligible_task_count: 0,
          })),
        },
        { headers: response.headers },
      );
    });
    mount();
    await expandBook();
    expect(
      screen.getByLabelText("Context").props.accessibilityState.selected,
    ).toBe(true);
    expect(screen.getByText("A curious fox jumped.")).toBeTruthy();
    const reviewButton = () => screen.getByRole("button", { name: "Review" });
    expect(reviewButton().props.disabled).toBe(false);
    expect(reviewButton().props.style.opacity).toBe(1);
    const letter = screen.getByText("B");
    try {
      fireEvent(
        letter,
        "responderGrant",
        { nativeEvent: { pageX: 12, pageY: 0 } },
        { dx: 0, dy: 0 },
      );
      await waitFor(() =>
        expect(
          mocks.request.mock.calls.some(([path]) =>
            isPreviewRequest(String(path)),
          ),
        ).toBe(true),
      );
      expect(reviewButton().props.style.opacity).toBe(1);
      expect(reviewButton().props.accessibilityState).toMatchObject({
        disabled: true,
        busy: false,
      });
      fireEvent.press(reviewButton());
      expect(mocks.push).not.toHaveBeenCalled();
      expect(
        mocks.request.mock.calls.some(([path]) =>
          String(path).includes("/tasks?"),
        ),
      ).toBe(false);
      fireEvent(letter, "responderRelease");
      expect(reviewButton().props.style.opacity).toBe(1);
      expect(reviewButton().props.accessibilityState).toMatchObject({
        disabled: true,
        busy: false,
      });
      expect(screen.getByText("Review").props.style.opacity).toBe(1);
      fireEvent.press(reviewButton());
      expect(
        mocks.request.mock.calls.some(([path]) =>
          String(path).includes("/tasks?"),
        ),
      ).toBe(false);
    } finally {
      await act(async () => finishPreview());
    }
    await waitFor(() => expect(reviewButton().props.style.opacity).toBe(0.4));
    expect(reviewButton().props.accessibilityState).toMatchObject({
      disabled: true,
      busy: false,
    });
    fireEvent.press(reviewButton());
    expect(mocks.push).not.toHaveBeenCalled();
    fireEvent.press(screen.getByRole("button", { name: "Choose a source" }));
    fireEvent.press(screen.getByText("All sources"));
    await waitFor(() => expect(reviewButton().props.disabled).toBe(false));
    expect(reviewButton().props.style.opacity).toBe(1);
    fireEvent.press(reviewButton());
    expect(reviewButton().props.accessibilityState.busy).toBe(true);
    await waitFor(() => expect(mocks.push).toHaveBeenCalledTimes(1));
    expect(
      mocks.request.mock.calls.some(([path]) =>
        String(path).includes("/tasks?"),
      ),
    ).toBe(true);
    expect(lastRoute().params).toMatchObject({
      review_task: "reading_target:00000000-0000-4000-8000-000000000012",
      source_id: "epub:book:0",
    });
    expect(lastRoute().params.review_unit).toBeUndefined();
    expect(
      new URL(
        lastRoute().params.review_return,
        "https://hub.test",
      ).searchParams.get("density"),
    ).toBe("context");
  });

  it("honors Podcast links and allows switching back to Reading", async () => {
    mocks.params = { tab: "podcast" };
    mount();
    await screen.findByText("Episode one");
    fireEvent.press(screen.getByText("Episode one"));
    expect(lastRoute()).toMatchObject({
      pathname: "/review/podcast-clips",
      params: { episode: "81" },
    });
    fireEvent.press(screen.getByText("Reading"));
    await expandBook();
    expect(tabs()[0].props.accessibilityState.selected).toBe(true);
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
    await screen.findByText("We couldn't load your reviews. Try again.");
    expect(screen.queryByText("private provider error")).toBeNull();
    fireEvent.press(screen.getByText("Reading"));
    await expandBook();
  });

  it("retries a failed catalog and reports explicit launch failures without navigating", async () => {
    mocks.request.mockRejectedValue(new Error("private acquisition error"));
    mount();
    await screen.findByText("We couldn't load your reviews. Try again.");
    mocks.request.mockImplementation(async (path: string) => {
      if (path.includes("/tasks?")) throw new Error("private launch error");
      return reviewWorkspaceReply(path);
    });
    fireEvent.press(screen.getByText("Try again"));
    await expandBook();
    fireEvent.press(screen.getByText("Review"));
    await waitFor(() => expect(getActiveNativeNotice()?.tone).toBe("warning"));
    expect(mocks.push).not.toHaveBeenCalled();
    expect(screen.queryByText("private launch error")).toBeNull();
    expect(screen.getByText("Chapter one")).toBeTruthy();
  });
});
