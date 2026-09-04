import React from "react";
import { render, waitFor } from "@testing-library/react-native/pure";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { I18nRuntime } from "@lumoralingo/i18n";
import { createTestI18nRuntime } from "@lumoralingo/i18n/testing";

const { sentenceStudyApi, contentProgressApi, flatListState } = vi.hoisted(
  () => ({
    sentenceStudyApi: {
      getBooks: vi.fn(),
      getArticles: vi.fn(),
    },
    contentProgressApi: {
      putProgress: vi.fn(),
    },
    flatListState: {
      props: [] as Array<Record<string, any>>,
    },
  }),
);

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  const FlatList = React.forwardRef<any, any>((props, ref) => {
    flatListState.props.push(props);
    return React.createElement("FlatList", { ...props, ref });
  });
  FlatList.displayName = "FlatList";

  return {
    ActivityIndicator: createHostComponent("ActivityIndicator"),
    FlatList,
    Modal: createHostComponent("Modal"),
    Pressable: createHostComponent("Pressable"),
    StyleSheet: { create: (styles: unknown) => styles },
    Text: createHostComponent("Text"),
    TouchableOpacity: createHostComponent("TouchableOpacity"),
    useWindowDimensions: () => ({
      fontScale: 1,
      height: 844,
      scale: 1,
      width: 390,
    }),
    View: createHostComponent("View"),
  };
});

vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("SafeAreaView", null, children),
}));

vi.mock("lucide-react-native", () => ({
  BookOpen: () => null,
  CheckCircle: () => null,
  ChevronDown: () => null,
  ChevronLeft: () => null,
  Settings: () => null,
  X: () => null,
}));

vi.mock("@lumoralingo/api", () => ({ sentenceStudyApi, contentProgressApi }));

vi.mock("expo-router", () => ({
  useFocusEffect: () => undefined,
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

let localization: I18nRuntime;

beforeAll(async () => {
  localization = await createTestI18nRuntime("en-US");
});

const getMainArticleFlatListProps = () =>
  flatListState.props.find(
    (props) => props.showsVerticalScrollIndicator === false,
  );

beforeEach(() => {
  flatListState.props = [];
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
        localization,
      ),
    ).toBe("Image pages");

    expect(
      getMobileArticleMetricLabel(
        { title: "Fixed-layout chapter", content_profile: "fixed_layout" },
        "words",
        localization,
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
        localization,
      ),
    ).toBe("Mixed · 4 sentences");
  });
});

describe("getMobileArticleStatusLabel", () => {
  it("only renders unified content progress statuses", () => {
    expect(getMobileArticleStatusLabel("completed", localization)).toBe(
      "Completed",
    );
    expect(getMobileArticleStatusLabel("in_progress", localization)).toBe(
      "In progress",
    );
    expect(getMobileArticleStatusLabel("not_started", localization)).toBeNull();
    expect(getMobileArticleStatusLabel("read" as any, localization)).toBeNull();
    expect(getMobileArticleStatusLabel("new" as any, localization)).toBeNull();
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
          { id: "local-book-drm", title: "DRM Book", index_status: "failed" },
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
        "words",
        localization,
      ),
    ).toBe("18 articles");
  });

  it("does not pretend missing article counts are zero", () => {
    expect(
      getMobileBookArticleCountLabel(
        { id: "book-b", filename: "local/book-b.epub", title: "Book B" },
        {},
        "words",
        localization,
      ),
    ).toBe("Articles loading");
  });

  it("labels failed catalog books before requesting chapters", () => {
    expect(
      getMobileBookArticleCountLabel(
        { id: "local-book-drm", title: "DRM Book", index_status: "failed" },
        {},
        "words",
        localization,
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
    const message = localization.formatMessage(
      getMobileUnavailableBookMessage(book),
    );
    expect(message).toContain("AZW3 conversion failed");
    expect(message).toContain("Import a DRM-free EPUB instead.");
  });
});

describe("mobileBookDropdownStyles", () => {
  it("keeps long book titles from pushing the dropdown arrow off screen", () => {
    expect(mobileBookDropdownStyles.trigger).toMatchObject({
      maxWidth: "100%",
    });
    expect(mobileBookDropdownStyles.title).toMatchObject({
      flexShrink: 1,
      minWidth: 0,
    });
    expect(mobileBookDropdownStyles.icon).toMatchObject({ flexShrink: 0 });
  });
});

describe("UnifiedArticleListMobile FlatList contract", () => {
  it("keeps chapter rows in FlatList data with bounded render windows", async () => {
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

    render(
      React.createElement(UnifiedArticleListMobile, {
        title: "Reading",
        emptyText: "No chapters",
        metricType: "words",
        initialBookId: "book-a",
        onArticlePress: vi.fn(),
      }),
    );

    await waitFor(() => {
      expect(getMainArticleFlatListProps()?.data?.length).toBeGreaterThan(0);
    });

    const flatListProps = getMainArticleFlatListProps();
    const titles = (flatListProps?.data ?? [])
      .map((row: { item?: { title?: string } }) => row.item?.title)
      .filter(Boolean);

    expect(titles).toEqual(expect.arrayContaining(["Chapter A", "Chapter B"]));
    expect(flatListProps?.initialNumToRender).toBe(12);
    expect(flatListProps?.maxToRenderPerBatch).toBe(8);
    expect(flatListProps?.windowSize).toBe(7);
    expect(flatListProps?.showsVerticalScrollIndicator).toBe(false);
  });
});
