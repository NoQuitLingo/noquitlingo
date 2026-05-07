import React from "react";
import { act, create } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { sentenceStudyApi, focusEffects } = vi.hoisted(() => ({
  sentenceStudyApi: {
    getBooks: vi.fn(),
    getArticles: vi.fn(),
  },
  focusEffects: [] as Array<() => void>,
}));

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

vi.mock("@lumoralingo/api", () => ({ sentenceStudyApi }));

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
  mobileBookDropdownStyles,
  resolveMobileSelectedBookId,
} from "./UnifiedArticleListMobile";
import UnifiedArticleListMobile from "./UnifiedArticleListMobile";

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React?: typeof React }).React = React;

beforeEach(() => {
  focusEffects.length = 0;
  sentenceStudyApi.getBooks.mockReset();
  sentenceStudyApi.getArticles.mockReset();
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
