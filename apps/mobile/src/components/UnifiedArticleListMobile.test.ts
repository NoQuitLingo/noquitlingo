import React from "react";
import { act, create } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { sentenceStudyApi, contentProgressApi, focusEffects } = vi.hoisted(
  () => ({
    sentenceStudyApi: {
      getBooks: vi.fn(),
      getArticles: vi.fn(),
    },
    contentProgressApi: {
      putProgress: vi.fn(),
    },
    focusEffects: [] as Array<() => void>,
  }),
);

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  FlatList: "FlatList",
  Modal: "Modal",
  StyleSheet: { create: (styles: unknown) => styles },
  Text: "Text",
  TouchableOpacity: "TouchableOpacity",
  View: "View",
}));

vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
}));

vi.mock("lucide-react-native", () => ({
  BookOpen: "BookOpen",
  CheckCircle: "CheckCircle",
  ChevronDown: "ChevronDown",
  ChevronLeft: "ChevronLeft",
  Settings: "Settings",
  X: "X",
}));

vi.mock("@lumoralingo/api", () => ({ sentenceStudyApi, contentProgressApi }));

vi.mock("expo-router", () => ({
  useFocusEffect: (callback: () => void) => {
    focusEffects.push(callback);
  },
}));

import {
  filterArticlesForMetric,
  getMobileArticleStatusLabel,
  getMobileBookArticleCountLabel,
  getMobileArticleMetricLabel,
  getMobileUnavailableBookMessage,
  isMobileBookUnavailable,
  mobileBookDropdownStyles,
  resolveMobileSelectedBookId,
} from "./UnifiedArticleListMobile";
import UnifiedArticleListMobile from "./UnifiedArticleListMobile";

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

const findMainArticleFlatList = (renderer: ReturnType<typeof create>) =>
  renderer.root
    .findAllByType("FlatList")
    .find((node) => node.props.showsVerticalScrollIndicator === false);

const getArticleTitlesFromFlatListData = (data: unknown[]) =>
  data
    .map((row) =>
      typeof row === "object" &&
      row !== null &&
      "item" in row &&
      typeof row.item === "object" &&
      row.item !== null &&
      "title" in row.item
        ? row.item.title
        : null,
    )
    .filter((title): title is string => typeof title === "string");

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React?: typeof React }).React = React;

beforeEach(() => {
  focusEffects.length = 0;
  sentenceStudyApi.getBooks.mockReset();
  sentenceStudyApi.getArticles.mockReset();
  contentProgressApi.putProgress.mockReset();
});

describe("filterArticlesForMetric", () => {
  it("filters unsupported units in sentence mode", () => {
    expect(
      filterArticlesForMetric(
        [
          {
            title: "Image-heavy chapter",
            sentence_count: 2,
            capabilities: { supports_sentence_study: false },
          },
        ],
        "sentences",
      ),
    ).toEqual([]);
  });

  it("accepts legacy sentence units without capabilities", () => {
    const articles = [{ title: "Legacy chapter", sentence_count: 2 }];

    expect(filterArticlesForMetric(articles, "sentences")).toEqual(articles);
  });

  it("rejects zero-sentence units in sentence mode", () => {
    expect(
      filterArticlesForMetric(
        [{ title: "No sentence unit", sentence_count: 0 }],
        "sentences",
      ),
    ).toEqual([]);
  });

  it("preserves unsupported articles in words mode", () => {
    const articles = [
      {
        title: "Image-heavy chapter",
        sentence_count: 2,
        capabilities: { supports_sentence_study: false },
      },
    ];

    expect(filterArticlesForMetric(articles, "words")).toEqual(articles);
  });
});

describe("getMobileArticleMetricLabel", () => {
  it("uses EPUB profile labels for page-like reading units", () => {
    expect(
      getMobileArticleMetricLabel(
        { title: "Image-heavy chapter", content_profile: "image_pages" },
        "words",
      ),
    ).toBe("Image pages");

    expect(
      getMobileArticleMetricLabel(
        { title: "Fixed-layout chapter", content_profile: "fixed_layout" },
        "words",
      ),
    ).toBe("Fixed layout");

    expect(
      getMobileArticleMetricLabel(
        {
          title: "Mixed chapter",
          content_profile: "mixed",
          sentence_count: 4,
        },
        "words",
      ),
    ).toBe("Mixed · 4 sentences");
  });
});

describe("getMobileArticleStatusLabel", () => {
  it("only renders unified content progress statuses", () => {
    expect(getMobileArticleStatusLabel("completed")).toBe("COMPLETED");
    expect(getMobileArticleStatusLabel("in_progress")).toBe("IN PROGRESS");
    expect(getMobileArticleStatusLabel("not_started")).toBeNull();
    expect(getMobileArticleStatusLabel("read" as any)).toBeNull();
    expect(getMobileArticleStatusLabel("new" as any)).toBeNull();
  });
});

describe("resolveMobileSelectedBookId", () => {
  it("matches the initial source by filename alias and returns the catalog book id", () => {
    expect(
      resolveMobileSelectedBookId(
        [
          { id: "book-a", filename: "local/book-a.epub", title: "Book A" },
          { id: "book-b", filename: "local/book-b.epub", title: "Book B" },
        ],
        "local/book-b.epub",
        null,
      ),
    ).toBe("book-b");
  });

  it("keeps the previous selected source when no initial source is requested", () => {
    expect(
      resolveMobileSelectedBookId(
        [
          { id: "book-a", filename: "local/book-a.epub", title: "Book A" },
          { id: "book-b", filename: "local/book-b.epub", title: "Book B" },
        ],
        null,
        "local/book-b.epub",
      ),
    ).toBe("book-b");
  });

  it("skips failed books when choosing the default source", () => {
    expect(
      resolveMobileSelectedBookId(
        [
          {
            id: "local-book-drm",
            title: "DRM Book",
            index_status: "failed",
          },
          { id: "book-ok", title: "Readable Book" },
        ],
        null,
        null,
      ),
    ).toBe("book-ok");
  });
});

describe("getMobileBookArticleCountLabel", () => {
  it("uses loaded article counts for both id and filename aliases", () => {
    expect(
      getMobileBookArticleCountLabel(
        { id: "book-b", filename: "local/book-b.epub", title: "Book B" },
        { "local/book-b.epub": 18 },
      ),
    ).toBe("18 articles");
  });

  it("does not pretend missing article counts are zero", () => {
    expect(
      getMobileBookArticleCountLabel(
        { id: "book-b", filename: "local/book-b.epub", title: "Book B" },
        {},
      ),
    ).toBe("Articles loading");
  });

  it("labels failed catalog books before requesting chapters", () => {
    expect(
      getMobileBookArticleCountLabel(
        {
          id: "local-book-drm",
          title: "DRM Book",
          index_status: "failed",
        },
        {},
      ),
    ).toBe("Conversion failed");
  });
});

describe("mobile book availability", () => {
  it("builds a local conversion message from failed catalog metadata", () => {
    const book = {
      id: "local-book-drm",
      title: "DRM Book",
      index_status: "failed",
      source_format: "azw3",
    };

    expect(isMobileBookUnavailable(book)).toBe(true);
    expect(getMobileUnavailableBookMessage(book)).toContain(
      "AZW3 conversion failed",
    );
    expect(getMobileUnavailableBookMessage(book)).toContain(
      "Import a DRM-free EPUB instead.",
    );
  });
});

describe("mobileBookDropdownStyles", () => {
  it("keeps long book titles from pushing the dropdown arrow off screen", () => {
    expect(mobileBookDropdownStyles.trigger).toMatchObject({ maxWidth: "100%" });
    expect(mobileBookDropdownStyles.title).toMatchObject({
      flexShrink: 1,
      minWidth: 0,
    });
    expect(mobileBookDropdownStyles.icon).toMatchObject({ flexShrink: 0 });
  });
});

describe("UnifiedArticleListMobile header navigation", () => {
  it("renders a back control when the caller provides a back handler", async () => {
    const onBackPress = vi.fn();

    sentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "book-a", title: "Book A", article_count: 1 }],
    });
    sentenceStudyApi.getArticles.mockResolvedValue({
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

    let renderer: ReturnType<typeof create> | null = null;
    await act(async () => {
      renderer = create(
        React.createElement(UnifiedArticleListMobile, {
          title: "Reading",
          emptyText: "No chapters",
          metricType: "words",
          initialBookId: "book-a",
          onArticlePress: vi.fn(),
          onBackPress,
        }),
      );
      await flushPromises();
    });

    const backLabel = renderer!.root.findByProps({ children: "Back" });
    const backButton = renderer!.root.findAllByProps({ onPress: onBackPress })[0];

    expect(backLabel).toBeTruthy();
    expect(backButton).toBeTruthy();
  });
});

describe("UnifiedArticleListMobile mark read action", () => {
  it("marks a chapter as read from the row action without opening it", async () => {
    const onArticlePress = vi.fn();
    sentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "book-a", title: "Book A", article_count: 1 }],
    });
    sentenceStudyApi.getArticles.mockResolvedValue({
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
    contentProgressApi.putProgress.mockResolvedValue({
      source_type: "epub",
      source_id: "epub:book-a:0",
      anchor: { kind: "sentence", index: 11 },
      updated_at: "2026-05-18T00:00:00.000Z",
    });

    let renderer: ReturnType<typeof create> | null = null;
    await act(async () => {
      renderer = create(
        React.createElement(UnifiedArticleListMobile, {
          title: "Reading",
          emptyText: "No chapters",
          metricType: "words",
          showMarkRead: true,
          initialBookId: "book-a",
          onArticlePress,
        }),
      );
      await flushPromises();
    });

    const flatList = findMainArticleFlatList(renderer!)!;
    const articleRow = flatList.props.data.find(
      (row: { kind?: string; sourceId?: string }) =>
        row.kind === "article" && row.sourceId === "epub:book-a:0",
    );
    let renderedRow: ReturnType<typeof create> | null = null;
    await act(async () => {
      renderedRow = create(flatList.props.renderItem({ item: articleRow }));
    });

    await act(async () => {
      renderedRow!.root
        .findByProps({ testID: "article-mark-read-epub:book-a:0" })
        .props.onPress();
      await flushPromises();
    });

    expect(contentProgressApi.putProgress).toHaveBeenCalledWith({
      source_type: "epub",
      source_id: "epub:book-a:0",
      anchor: { kind: "sentence", index: 11 },
    });
    expect(onArticlePress).not.toHaveBeenCalled();

    const updatedFlatList = findMainArticleFlatList(renderer!)!;
    const updatedArticleRow = updatedFlatList.props.data.find(
      (row: { kind?: string; sourceId?: string }) =>
        row.kind === "article" && row.sourceId === "epub:book-a:0",
    );
    expect(updatedArticleRow.item.status).toBe("completed");
  });
});

describe("UnifiedArticleListMobile loading transitions", () => {
  it("renders chapters through FlatList data so long books stay virtualized", async () => {
    sentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "book-a", title: "Book A", article_count: 2 }],
    });
    sentenceStudyApi.getArticles.mockResolvedValue({
      units: [
        {
          source_id: "epub:book-a:0",
          title: "Chapter A",
          index: 0,
          sentence_count: 1,
          status: "not_started",
        },
        {
          source_id: "epub:book-a:1",
          title: "Chapter B",
          index: 1,
          sentence_count: 2,
          status: "completed",
        },
      ],
    });

    let renderer: ReturnType<typeof create> | null = null;
    await act(async () => {
      renderer = create(
        React.createElement(UnifiedArticleListMobile, {
          title: "Reading",
          emptyText: "No chapters",
          metricType: "words",
          initialBookId: "book-a",
          onArticlePress: vi.fn(),
        }),
      );
      await flushPromises();
    });

    const flatList = findMainArticleFlatList(renderer!);

    expect(flatList?.props.data.length).toBeGreaterThan(0);
    expect(flatList?.props.data.some((row: { item?: { title?: string } }) => row.item?.title === "Chapter A")).toBe(true);
    expect(flatList?.props.data.some((row: { item?: { title?: string } }) => row.item?.title === "Chapter B")).toBe(true);
  });

  it("does not fetch every book's chapter status before the book picker opens", async () => {
    sentenceStudyApi.getBooks.mockResolvedValue({
      items: [
        { id: "book-a", title: "Book A" },
        { id: "book-b", title: "Book B" },
      ],
    });
    sentenceStudyApi.getArticles.mockResolvedValue({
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

    await act(async () => {
      create(
        React.createElement(UnifiedArticleListMobile, {
          title: "Reading",
          emptyText: "No chapters",
          metricType: "words",
          initialBookId: "book-a",
          onArticlePress: vi.fn(),
        }),
      );
      await flushPromises();
      await flushPromises();
    });

    expect(sentenceStudyApi.getArticles.mock.calls.map(([bookId]) => bookId)).toEqual([
      "book-a",
    ]);
  });

  it("hides previously loaded chapters immediately when the requested book changes", async () => {
    sentenceStudyApi.getBooks.mockResolvedValue({
      items: [
        { id: "book-a", title: "Book A", article_count: 1 },
        { id: "book-b", title: "Book B", article_count: 1 },
      ],
    });
    sentenceStudyApi.getArticles.mockImplementation((bookId: string) => {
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

    let renderer: ReturnType<typeof create> | null = null;
    const props = {
      title: "Reading",
      emptyText: "No chapters",
      metricType: "words" as const,
      initialBookId: "book-a",
      onArticlePress: vi.fn(),
      onBackPress: vi.fn(),
    };

    await act(async () => {
      renderer = create(React.createElement(UnifiedArticleListMobile, props));
      await flushPromises();
      await flushPromises();
    });

    expect(
      getArticleTitlesFromFlatListData(
        findMainArticleFlatList(renderer!)?.props.data ?? [],
      ),
    ).toContain("Chapter A");

    await act(async () => {
      renderer!.update(
        React.createElement(UnifiedArticleListMobile, {
          ...props,
          initialBookId: "book-b",
        }),
      );
      await flushPromises();
    });

    const flatList = findMainArticleFlatList(renderer!);
    expect(
      flatList ? getArticleTitlesFromFlatListData(flatList.props.data) : [],
    ).not.toContain("Chapter A");
    expect(renderer!.root.findAllByType("ActivityIndicator").length).toBeGreaterThan(
      0,
    );
  });

  it("shows a helpful message when local book conversion fails", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    sentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "local-book-drm", title: "DRM Book", article_count: 0 }],
    });
    sentenceStudyApi.getArticles.mockRejectedValue({
      name: "ApiError",
      status: 422,
      message: "Local book conversion failed",
      details: {
        message: "Local book conversion failed",
        error: "ebook-convert failed: returned non-zero exit status 1",
      },
    });

    let renderer: ReturnType<typeof create> | null = null;
    await act(async () => {
      renderer = create(
        React.createElement(UnifiedArticleListMobile, {
          title: "Reading",
          emptyText: "No chapters",
          metricType: "words",
          initialBookId: "local-book-drm",
          onArticlePress: vi.fn(),
        }),
      );
      await flushPromises();
      await flushPromises();
    });

    expect(JSON.stringify(renderer!.toJSON())).toContain(
      "This local book can't be opened because Calibre couldn't convert it to EPUB.",
    );
    expect(JSON.stringify(renderer!.toJSON())).toContain(
      "This often happens with DRM-protected AZW3/MOBI files.",
    );
    expect(consoleError).toHaveBeenCalledWith(
      "Failed to load articles:",
      expect.objectContaining({ status: 422 }),
    );
    consoleError.mockRestore();
  });

  it("does not request chapters for books already marked as failed in the catalog", async () => {
    sentenceStudyApi.getBooks.mockResolvedValue({
      items: [
        {
          id: "local-book-drm",
          title: "DRM Book",
          index_status: "failed",
          source_format: "azw3",
        },
      ],
    });

    let renderer: ReturnType<typeof create> | null = null;
    await act(async () => {
      renderer = create(
        React.createElement(UnifiedArticleListMobile, {
          title: "Reading",
          emptyText: "No chapters",
          metricType: "words",
          initialBookId: "local-book-drm",
          onArticlePress: vi.fn(),
        }),
      );
      await flushPromises();
      await flushPromises();
    });

    expect(sentenceStudyApi.getArticles).not.toHaveBeenCalled();
    expect(JSON.stringify(renderer!.toJSON())).toContain(
      "AZW3 conversion failed",
    );
  });
});

describe("UnifiedArticleListMobile focus refresh", () => {
  it("reloads articles when returning to the list after initial focus", async () => {
    sentenceStudyApi.getBooks.mockResolvedValue({
      items: [{ id: "book-a", title: "Book A", article_count: 2 }],
    });
    sentenceStudyApi.getArticles.mockResolvedValue({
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

    await act(async () => {
      create(
        React.createElement(UnifiedArticleListMobile, {
          title: "Reading",
          emptyText: "No chapters",
          metricType: "words",
          initialBookId: "book-a",
          onArticlePress: vi.fn(),
        }),
      );
      await flushPromises();
    });

    const initialLoadCount = sentenceStudyApi.getArticles.mock.calls.length;
    expect(initialLoadCount).toBeGreaterThan(0);

    await act(async () => {
      focusEffects.at(-1)?.();
      await flushPromises();
    });
    expect(sentenceStudyApi.getArticles).toHaveBeenCalledTimes(initialLoadCount);

    await act(async () => {
      focusEffects.at(-1)?.();
      await flushPromises();
    });
    expect(sentenceStudyApi.getArticles).toHaveBeenCalledTimes(initialLoadCount + 1);
  });
});
