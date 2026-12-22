import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { FlatList, StyleSheet } from "react-native";
import { contentProgressApi, sentenceStudyApi } from "@noquitlingo/api";
import {
  notifyContentProgressChanged,
  subscribeContentProgressChanged,
  type ContentProgressChangedEvent,
} from "@noquitlingo/shared";

import UnifiedArticleListMobile, {
  type UnifiedArticleListMobileDataSource,
} from "./UnifiedArticleListMobile";

const focusEffects: Array<() => void | (() => void)> = [];
const focusCleanups = new Set<() => void>();

jest.mock("@noquitlingo/api", () => ({
  sentenceStudyApi: {
    getBooks: jest.fn(),
    getArticles: jest.fn(),
  },
  contentProgressApi: {
    putProgress: jest.fn(),
  },
}));

jest.mock("expo-router", () => ({
  useFocusEffect: (callback: () => void) => {
    focusEffects.push(callback);
  },
}));

jest.mock("lucide-react-native", () => ({
  BookOpen: () => null,
  Check: () => null,
  CheckCircle: () => null,
  ChevronDown: () => null,
  ChevronLeft: () => null,
  RefreshCw: () => null,
  Settings: () => null,
  X: () => null,
}));

const mockSentenceStudyApi = jest.mocked(sentenceStudyApi);
const mockContentProgressApi = jest.mocked(contentProgressApi);

beforeEach(() => {
  focusCleanups.forEach((cleanup) => cleanup());
  focusCleanups.clear();
  focusEffects.length = 0;
  jest.clearAllMocks();
});

afterEach(() => {
  focusCleanups.forEach((cleanup) => cleanup());
  focusCleanups.clear();
});

const runLatestFocusEffect = () => {
  const cleanup = focusEffects.at(-1)?.();
  if (typeof cleanup === "function") {
    focusCleanups.add(cleanup);
    return () => {
      cleanup();
      focusCleanups.delete(cleanup);
    };
  }
  return () => undefined;
};

const progressEvent = (
  sourceType: ContentProgressChangedEvent["sourceType"] = "epub",
): ContentProgressChangedEvent => ({
  sourceType,
  sourceId: `${sourceType}:test:0`,
  status: "finished",
  origin: "mobile",
});

const createDeferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const renderReadingList = (
  props: Partial<React.ComponentProps<typeof UnifiedArticleListMobile>> = {},
) =>
  render(
    <UnifiedArticleListMobile
      title="Reading"
      emptyText="No chapters"
      metricType="words"
      initialBookId="book-a"
      onArticlePress={jest.fn()}
      {...props}
    />,
  );

describe("UnifiedArticleListMobile header navigation", () => {
  it("uses only the book title in the Reading header and keeps both controls actionable", async () => {
    const onBackPress = jest.fn();
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "book-a", title: "Book A", article_count: 1 }],
    });
    mockSentenceStudyApi.getArticles.mockResolvedValue({
      units: [
        {
          source_id: "epub:book-a:0",
          title: "Chapter 1",
          index: 0,
          sentence_count: 1,
          status: "not_started",
        },
      ],
    });

    renderReadingList({ title: undefined, onBackPress });

    await screen.findByText("Chapter 1");
    expect(screen.queryByText("Reading")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(onBackPress).toHaveBeenCalledTimes(1);
    fireEvent.press(screen.getByRole("button", { name: "Book A" }));
    expect(await screen.findByText("Select Book")).toBeVisible();
  });

  it("opens a chapter with the selected book title snapshot", async () => {
    const onArticlePress = jest.fn();
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "book-a", title: "Book A", article_count: 1 }],
    });
    mockSentenceStudyApi.getArticles.mockResolvedValue({
      units: [
        {
          source_id: "epub:book-a:0",
          title: "Chapter 1",
          index: 0,
          sentence_count: 1,
          status: "not_started",
        },
      ],
    });

    renderReadingList({ onArticlePress });
    fireEvent.press(await screen.findByText("Chapter 1"));

    expect(onArticlePress).toHaveBeenCalledWith("epub:book-a:0", "Book A");
  });
});

describe("UnifiedArticleListMobile mark read action", () => {
  it("places progress beside the Chapter label and Mark read at the card's upper-right", async () => {
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "book-a", title: "Book A", article_count: 1 }],
    });
    mockSentenceStudyApi.getArticles.mockResolvedValue({
      units: [
        {
          source_id: "epub:book-a:0",
          title: "Chapter 1",
          index: 0,
          sentence_count: 12,
          progress_total: 12,
          progress_unit: "sentence",
          status: "in_progress",
        },
      ],
    });

    renderReadingList({ showMarkRead: true });

    const cardHeader = await screen.findByTestId(
      "article-card-header-epub:book-a:0",
    );
    expect(StyleSheet.flatten(cardHeader.props.style)).toMatchObject({
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
      minWidth: 0,
    });

    const chapterStatus = within(cardHeader).getByTestId(
      "article-chapter-status-epub:book-a:0",
    );
    expect(StyleSheet.flatten(chapterStatus.props.style)).toMatchObject({
      alignItems: "center",
      flexDirection: "row",
      flexShrink: 1,
      minWidth: 0,
    });
    expect(within(chapterStatus).getByText("Chapter 01")).toBeTruthy();
    expect(within(chapterStatus).getByText("In progress")).toBeTruthy();

    const markRead = within(cardHeader).getByLabelText(
      "Mark Chapter 1 as read",
    );
    expect(StyleSheet.flatten(markRead.props.style)).toMatchObject({
      backgroundColor: "transparent",
      borderWidth: 0,
      flexShrink: 0,
    });

    const metricRow = screen.getByTestId("article-metric-epub:book-a:0");
    expect(within(metricRow).queryByText("In progress")).toBeNull();
  });

  it("marks a chapter as read from the row action without opening it", async () => {
    const onArticlePress = jest.fn();
    const progressEvents: ContentProgressChangedEvent[] = [];
    const unsubscribe = subscribeContentProgressChanged((event) => {
      progressEvents.push(event);
    });
    focusCleanups.add(unsubscribe);
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "book-a", title: "Book A", article_count: 1 }],
    });
    mockSentenceStudyApi.getArticles.mockResolvedValue({
      units: [
        {
          source_id: "epub:book-a:0",
          title: "Chapter 1",
          index: 0,
          sentence_count: 12,
          progress_total: 12,
          progress_unit: "sentence",
          status: "not_started",
        },
      ],
    });
    mockContentProgressApi.putProgress.mockResolvedValue({
      source_id: "epub:book-a:0",
      is_completed: true,
    } as never);

    renderReadingList({ showMarkRead: true, onArticlePress });

    fireEvent.press(await screen.findByLabelText("Mark Chapter 1 as read"));

    await waitFor(() => {
      expect(mockContentProgressApi.putProgress).toHaveBeenCalledWith({
        source_type: "epub",
        source_id: "epub:book-a:0",
        anchor: { kind: "sentence", index: 11 },
      });
    });
    expect(onArticlePress).not.toHaveBeenCalled();
    expect(await screen.findByText("01. Completed")).toBeTruthy();
    expect(screen.queryByTestId("article-mark-read-epub:book-a:0")).toBeNull();
    expect(screen.queryByText("Completed")).toBeNull();
    expect(progressEvents).toContainEqual({
      sourceType: "epub",
      sourceId: "epub:book-a:0",
      status: "finished",
      origin: "mobile",
    });
    unsubscribe();
    focusCleanups.delete(unsubscribe);
  });
});

describe("UnifiedArticleListMobile loading transitions", () => {
  it("groups reading units under official TOC headings", async () => {
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "book-a", title: "Book A", article_count: 3 }],
    });
    mockSentenceStudyApi.getArticles.mockResolvedValue({
      toc: [
        {
          id: "economics-choice",
          title: "Economics and Choice",
          source_id: "epub:book-a@u2:3",
          chapter_index: 3,
        },
        {
          id: "trade-offs",
          title: "Trade-Offs and Opportunity Cost",
          source_id: "epub:book-a@u2:8",
          chapter_index: 8,
        },
      ],
      units: [
        {
          source_id: "epub:book-a@u2:3",
          title: "WHAT IS ECONOMICS?",
          index: 3,
          sentence_count: 1,
          status: "not_started",
        },
        {
          source_id: "epub:book-a@u2:4",
          title: "STUDYING SCARCITY",
          index: 4,
          sentence_count: 1,
          status: "not_started",
        },
        {
          source_id: "epub:book-a@u2:8",
          title: "TRADE-OFFS AND OPPORTUNITY COST",
          index: 8,
          sentence_count: 1,
          status: "not_started",
        },
      ],
    });

    renderReadingList();

    expect(await screen.findByText("Economics and Choice")).toBeTruthy();
    expect(screen.getByText("STUDYING SCARCITY")).toBeTruthy();
    expect(screen.queryByText("Chapter 04")).toBeNull();
  });

  it("does not fetch every book's chapter status before the book picker opens", async () => {
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [
        { id: "book-a", title: "Book A" },
        { id: "book-b", title: "Book B" },
      ],
    });
    mockSentenceStudyApi.getArticles.mockResolvedValue({
      units: [
        {
          source_id: "epub:book-a:0",
          title: "Chapter A",
          index: 0,
          sentence_count: 1,
          status: "not_started",
        },
      ],
    });

    renderReadingList();

    await screen.findByText("Chapter A");

    expect(
      mockSentenceStudyApi.getArticles.mock.calls.map(([bookId]) => bookId),
    ).toEqual(["book-a"]);
  });

  it("uses catalog counts when opening the picker without loading other books", async () => {
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [
        { id: "book-a", title: "Book A", article_count: 1 },
        { id: "book-b", title: "Book B", article_count: 7 },
      ],
    });
    mockSentenceStudyApi.getArticles.mockImplementation(
      async (bookId: string) => ({
        units: [
          {
            source_id: `epub:${bookId}:0`,
            title: `Chapter ${bookId}`,
            index: 0,
            sentence_count: 1,
            status: "not_started",
          },
        ],
      }),
    );

    renderReadingList();
    await screen.findByText("Chapter book-a");

    fireEvent.press(screen.getByText("Book A"));

    expect(await screen.findByText("7 articles")).toBeTruthy();
    expect(
      mockSentenceStudyApi.getArticles.mock.calls.map(([bookId]) => bookId),
    ).toEqual(["book-a"]);
  });

  it("hides previously loaded chapters immediately when the requested book changes", async () => {
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [
        { id: "book-a", title: "Book A", article_count: 1 },
        { id: "book-b", title: "Book B", article_count: 1 },
      ],
    });
    mockSentenceStudyApi.getArticles.mockImplementation((bookId: string) => {
      if (bookId === "book-a") {
        return Promise.resolve({
          units: [
            {
              source_id: "epub:book-a:0",
              title: "Chapter A",
              index: 0,
              sentence_count: 1,
              status: "not_started",
            },
          ],
        });
      }
      return new Promise(() => undefined);
    });

    const view = renderReadingList();
    await screen.findByText("Chapter A");

    await act(async () => {
      view.rerender(
        <UnifiedArticleListMobile
          title="Reading"
          emptyText="No chapters"
          metricType="words"
          initialBookId="book-b"
          onArticlePress={jest.fn()}
        />,
      );
      await Promise.resolve();
    });

    expect(screen.queryByText("Chapter A")).toBeNull();
  });

  it("shows safe recovery guidance when local book conversion fails", async () => {
    const consoleWarn = jest
      .spyOn(console, "warn")
      .mockImplementation(() => {});
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "local-book-drm", title: "DRM Book", article_count: 0 }],
    });
    mockSentenceStudyApi.getArticles.mockRejectedValue({
      name: "ApiError",
      status: 422,
      message: "Local book conversion failed",
      details: {
        message: "Local book conversion failed",
        error: "ebook-convert failed: returned non-zero exit status 1",
      },
    });

    renderReadingList({ initialBookId: "local-book-drm" });

    expect(await screen.findByText("Unable to open this book")).toBeTruthy();
    expect(
      screen.getByText(
        "This book couldn't be prepared for reading. Import a DRM-free EPUB and try again.",
      ),
    ).toBeTruthy();
    expect(consoleWarn).toHaveBeenCalled();
    expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain(
      "ebook-convert",
    );
    consoleWarn.mockRestore();
  });

  it("retries the same book with an icon-only action after chapters fail to load", async () => {
    const consoleWarn = jest
      .spyOn(console, "warn")
      .mockImplementation(() => {});
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "book-a", title: "Book A", article_count: 1 }],
    });
    mockSentenceStudyApi.getArticles
      .mockRejectedValueOnce(new Error("Chapters unavailable"))
      .mockResolvedValue({
        units: [{ source_id: "epub:book-a:0", title: "Chapter 1", index: 0 }],
      });
    try {
      renderReadingList();

      expect(await screen.findByRole("alert")).toHaveTextContent(
        /^We couldn't load the chapters\.$/,
      );
      expect(screen.queryByText("Try again")).toBeNull();
      fireEvent.press(
        screen.getByRole("button", { name: "Try loading book again" }),
      );

      expect(await screen.findByText("Chapter 1")).toBeTruthy();
      expect(mockSentenceStudyApi.getArticles.mock.calls).toEqual([
        ["book-a"],
        ["book-a"],
      ]);
    } finally {
      consoleWarn.mockRestore();
    }
  });

  it("explicitly refreshes the retained catalog when retrying a failed admission", async () => {
    const consoleWarn = jest
      .spyOn(console, "warn")
      .mockImplementation(() => {});
    const getBooks = jest
      .fn()
      .mockRejectedValueOnce(new Error("Catalog unavailable"))
      .mockResolvedValue({
        items: [{ id: "book-a", title: "Book A", article_count: 1 }],
      });
    const getArticles = jest.fn().mockResolvedValue({
      units: [
        {
          source_id: "epub:book-a:0",
          title: "Chapter 1",
          index: 0,
          sentence_count: 1,
          status: "not_started",
        },
      ],
    });
    try {
      renderReadingList({
        dataSource: { getBooks, getArticles, putProgress: jest.fn() },
      });
      expect(await screen.findByText("Books unavailable")).toBeTruthy();
      expect(getBooks).toHaveBeenNthCalledWith(1);

      fireEvent.press(screen.getByText("Try again"));

      await screen.findByText("Chapter 1");
      expect(getBooks).toHaveBeenNthCalledWith(2, { refresh: true });
    } finally {
      consoleWarn.mockRestore();
    }
  });

  it("does not request chapters for books already marked as failed in the catalog", async () => {
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [
        {
          id: "local-book-drm",
          title: "DRM Book",
          index_status: "failed",
          source_format: "azw3",
        },
      ],
    });

    renderReadingList({ initialBookId: "local-book-drm" });

    expect(await screen.findByText("Unable to open this book")).toBeTruthy();
    expect(screen.getByText(/AZW3 conversion failed/)).toBeTruthy();
    expect(mockSentenceStudyApi.getArticles).not.toHaveBeenCalled();
  });
});

describe("UnifiedArticleListMobile focus refresh", () => {
  it("reloads articles when returning to the list after initial focus", async () => {
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "book-a", title: "Book A", article_count: 2 }],
    });
    mockSentenceStudyApi.getArticles.mockResolvedValue({
      units: [
        {
          source_id: "epub:book-a:0",
          title: "Chapter 1",
          index: 0,
          sentence_count: 1,
          status: "not_started",
        },
      ],
    });

    renderReadingList();

    await screen.findByText("Chapter 1");
    const initialLoadCount = mockSentenceStudyApi.getArticles.mock.calls.length;
    expect(initialLoadCount).toBeGreaterThan(0);

    let cleanupFocus = () => undefined;
    act(() => {
      cleanupFocus = runLatestFocusEffect();
    });
    await Promise.resolve();
    expect(mockSentenceStudyApi.getArticles).toHaveBeenCalledTimes(
      initialLoadCount,
    );

    act(() => {
      cleanupFocus();
      cleanupFocus = runLatestFocusEffect();
    });
    await waitFor(() => {
      expect(mockSentenceStudyApi.getArticles).toHaveBeenCalledTimes(
        initialLoadCount + 1,
      );
    });
    cleanupFocus();
  });

  it("refreshes Reading units for EPUB progress events while focused", async () => {
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "book-a", title: "Book A", article_count: 1 }],
    });
    mockSentenceStudyApi.getArticles.mockResolvedValue({
      units: [
        {
          source_id: "epub:book-a:0",
          title: "Chapter 1",
          index: 0,
          sentence_count: 1,
          status: "not_started",
        },
      ],
    });

    renderReadingList();
    await screen.findByText("Chapter 1");
    const initialLoadCount = mockSentenceStudyApi.getArticles.mock.calls.length;

    let cleanupFocus = () => undefined;
    act(() => {
      cleanupFocus = runLatestFocusEffect();
      notifyContentProgressChanged(progressEvent());
    });

    await waitFor(() => {
      expect(mockSentenceStudyApi.getArticles).toHaveBeenCalledTimes(
        initialLoadCount + 1,
      );
    });
    cleanupFocus();
  });

  it("ignores non-EPUB progress events and stops refreshing after focus cleanup", async () => {
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "book-a", title: "Book A", article_count: 1 }],
    });
    mockSentenceStudyApi.getArticles.mockResolvedValue({
      units: [
        {
          source_id: "epub:book-a:0",
          title: "Chapter 1",
          index: 0,
          sentence_count: 1,
          status: "not_started",
        },
      ],
    });

    renderReadingList();
    await screen.findByText("Chapter 1");
    const initialLoadCount = mockSentenceStudyApi.getArticles.mock.calls.length;

    let cleanupFocus = () => undefined;
    act(() => {
      cleanupFocus = runLatestFocusEffect();
      (["podcast", "audiobook", "comic"] as const).forEach((sourceType) => {
        notifyContentProgressChanged(progressEvent(sourceType));
      });
    });
    await act(async () => undefined);
    expect(mockSentenceStudyApi.getArticles).toHaveBeenCalledTimes(
      initialLoadCount,
    );

    act(() => {
      cleanupFocus();
      notifyContentProgressChanged(progressEvent());
    });
    await act(async () => undefined);
    expect(mockSentenceStudyApi.getArticles).toHaveBeenCalledTimes(
      initialLoadCount,
    );
  });

  it("keeps the newest event refresh when an older focus refresh resolves later", async () => {
    const staleFocusResponse = createDeferred<Record<string, unknown>>();
    const freshEventResponse = createDeferred<Record<string, unknown>>();
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "book-a", title: "Book A", article_count: 1 }],
    });
    mockSentenceStudyApi.getArticles
      .mockResolvedValueOnce({
        units: [
          {
            source_id: "epub:book-a:0",
            title: "Chapter 1",
            index: 0,
            sentence_count: 1,
            status: "not_started",
          },
        ],
      })
      .mockImplementationOnce(() => staleFocusResponse.promise)
      .mockImplementationOnce(() => freshEventResponse.promise);

    renderReadingList();
    await screen.findByText("Chapter 1");

    let cleanupFocus = () => undefined;
    act(() => {
      cleanupFocus = runLatestFocusEffect();
    });
    act(() => {
      cleanupFocus();
      cleanupFocus = runLatestFocusEffect();
    });
    expect(mockSentenceStudyApi.getArticles).toHaveBeenCalledTimes(2);

    act(() => {
      notifyContentProgressChanged(progressEvent());
    });
    expect(mockSentenceStudyApi.getArticles).toHaveBeenCalledTimes(3);

    await act(async () => {
      freshEventResponse.resolve({
        units: [
          {
            source_id: "epub:book-a:0",
            title: "Chapter 1",
            index: 0,
            sentence_count: 1,
            status: "completed",
          },
        ],
      });
      await freshEventResponse.promise;
    });
    expect(await screen.findByText("01. Completed")).toBeTruthy();

    await act(async () => {
      staleFocusResponse.resolve({
        units: [
          {
            source_id: "epub:book-a:0",
            title: "Chapter 1",
            index: 0,
            sentence_count: 1,
            status: "not_started",
          },
        ],
      });
      await staleFocusResponse.promise;
    });
    expect(screen.getByText("01. Completed")).toBeTruthy();
    cleanupFocus();
  });

  it("preserves every loaded Reading page when an event refreshes the list", async () => {
    const getArticles = jest.fn().mockResolvedValue({
      units: Array.from({ length: 81 }, (_, index) => ({
        source_id: `epub:book-a:${index}`,
        title: `Chapter ${index + 1}`,
        index,
        sentence_count: 1,
        status: "not_started",
      })),
      total: 81,
      offset: 0,
      has_more: false,
    });
    const dataSource: UnifiedArticleListMobileDataSource = {
      getBooks: jest.fn().mockResolvedValue({
        items: [{ id: "book-a", title: "Book A", article_count: 81 }],
      }),
      getArticles,
      putProgress: jest.fn(),
    };

    renderReadingList({ dataSource });
    await screen.findByText("Chapter 1");

    let cleanupFocus = () => undefined;
    act(() => {
      cleanupFocus = runLatestFocusEffect();
      notifyContentProgressChanged(progressEvent());
    });

    await waitFor(() => {
      expect(getArticles).toHaveBeenCalledTimes(2);
    });
    expect(getArticles).toHaveBeenNthCalledWith(2, "book-a", {
      limit: 81,
      offset: 0,
    });
    cleanupFocus();
  });

  it("refreshes more than 500 loaded units in backend-safe chunks", async () => {
    const allUnits = Array.from({ length: 501 }, (_, index) => ({
      source_id: `epub:book-a:${index}`,
      title: `Chapter ${index + 1}`,
      index,
      sentence_count: 1,
      status: index === 500 ? "completed" : "not_started",
    }));
    let seedInitialRange = true;
    const getArticles = jest.fn(
      async (
        _bookId?: string,
        options?: { limit?: number; offset?: number },
      ) => {
        if (seedInitialRange) {
          seedInitialRange = false;
          return {
            units: allUnits,
            total: allUnits.length,
            offset: 0,
            has_more: false,
          };
        }

        const offset = options?.offset ?? 0;
        const limit = options?.limit ?? 80;
        const units = allUnits.slice(offset, offset + limit);
        return {
          units,
          total: allUnits.length,
          offset,
          has_more: offset + units.length < allUnits.length,
        };
      },
    );
    const dataSource: UnifiedArticleListMobileDataSource = {
      getBooks: jest.fn().mockResolvedValue({
        items: [
          { id: "book-a", title: "Book A", article_count: allUnits.length },
        ],
      }),
      getArticles,
      putProgress: jest.fn(),
    };

    renderReadingList({ dataSource });
    await screen.findByText("Chapter 1");

    let cleanupFocus = () => undefined;
    act(() => {
      cleanupFocus = runLatestFocusEffect();
      notifyContentProgressChanged(progressEvent());
    });

    await waitFor(() => {
      expect(getArticles).toHaveBeenCalledTimes(3);
    });
    expect(getArticles).toHaveBeenNthCalledWith(2, "book-a", {
      limit: 500,
      offset: 0,
    });
    expect(getArticles).toHaveBeenNthCalledWith(3, "book-a", {
      limit: 1,
      offset: 500,
    });
    const articleList = screen
      .UNSAFE_getAllByType(FlatList as never)
      .find((list) =>
        list.props.data?.some(
          (row: { kind?: string; sourceId?: string }) =>
            row.kind === "article" && row.sourceId === "epub:book-a:500",
        ),
      );
    expect(articleList).toBeTruthy();
    expect(
      articleList?.props.data.find(
        (row: { kind?: string; sourceId?: string }) =>
          row.kind === "article" && row.sourceId === "epub:book-a:500",
      )?.item.status,
    ).toBe("completed");
    cleanupFocus();
  });
});
