import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { contentProgressApi, sentenceStudyApi } from "@lumoralingo/api";

import UnifiedArticleListMobile from "./UnifiedArticleListMobile";

const focusEffects: Array<() => void> = [];

jest.mock("@lumoralingo/api", () => ({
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
  CheckCircle: () => null,
  ChevronDown: () => null,
  ChevronLeft: () => null,
  Settings: () => null,
  X: () => null,
}));

const mockSentenceStudyApi = jest.mocked(sentenceStudyApi);
const mockContentProgressApi = jest.mocked(contentProgressApi);

beforeEach(() => {
  focusEffects.length = 0;
  jest.clearAllMocks();
});

const renderReadingList = (props: Partial<React.ComponentProps<typeof UnifiedArticleListMobile>> = {}) =>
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
  it("renders an actionable back control when the caller provides a back handler", async () => {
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

    renderReadingList({ onBackPress });

    fireEvent.press(await screen.findByText("Back"));

    expect(onBackPress).toHaveBeenCalledTimes(1);
  });
});

describe("UnifiedArticleListMobile mark read action", () => {
  it("marks a chapter as read from the row action without opening it", async () => {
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
          sentence_count: 12,
          progress_total: 12,
          progress_unit: "sentence",
          status: "not_started",
        },
      ],
    });
    mockContentProgressApi.putProgress.mockResolvedValue({} as never);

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
    expect(await screen.findByText("Read")).toBeTruthy();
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

    expect(mockSentenceStudyApi.getArticles.mock.calls.map(([bookId]) => bookId)).toEqual([
      "book-a",
    ]);
  });

  it("loads missing article counts lazily after the book picker opens", async () => {
    mockSentenceStudyApi.getBooks.mockResolvedValue({
      items: [
        { id: "book-a", title: "Book A", article_count: 1 },
        { id: "book-b", title: "Book B" },
      ],
    });
    mockSentenceStudyApi.getArticles.mockImplementation(async (bookId: string) => ({
      units: [
        {
          source_id: `epub:${bookId}:0`,
          title: `Chapter ${bookId}`,
          index: 0,
          sentence_count: 1,
          status: "not_started",
        },
      ],
    }));

    renderReadingList();
    await screen.findByText("Chapter book-a");

    fireEvent.press(screen.getByText("Book A"));

    await waitFor(() => {
      expect(mockSentenceStudyApi.getArticles).toHaveBeenCalledWith("book-b");
    });
    await waitFor(() => {
      expect(screen.getAllByText("1 article").length).toBeGreaterThanOrEqual(2);
    });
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

    view.rerender(
      <UnifiedArticleListMobile
        title="Reading"
        emptyText="No chapters"
        metricType="words"
        initialBookId="book-b"
        onArticlePress={jest.fn()}
      />,
    );

    expect(screen.queryByText("Chapter A")).toBeNull();
  });

  it("shows a helpful message when local book conversion fails", async () => {
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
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
        /This local book can't be opened because Calibre couldn't convert it to EPUB/,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/DRM-protected AZW3\/MOBI files/)).toBeTruthy();
    expect(consoleError).toHaveBeenCalledWith(
      "Failed to load articles:",
      expect.objectContaining({ status: 422 }),
    );
    consoleError.mockRestore();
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

    act(() => {
      focusEffects.at(-1)?.();
    });
    await Promise.resolve();
    expect(mockSentenceStudyApi.getArticles).toHaveBeenCalledTimes(initialLoadCount);

    act(() => {
      focusEffects.at(-1)?.();
    });
    await waitFor(() => {
      expect(mockSentenceStudyApi.getArticles).toHaveBeenCalledTimes(
        initialLoadCount + 1,
      );
    });
  });
});
