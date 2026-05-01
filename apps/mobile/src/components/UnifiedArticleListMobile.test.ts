import { describe, expect, it, vi } from "vitest";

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
  Settings: "Settings",
  X: "X",
}));

vi.mock("@lumoralingo/api", () => ({
  sentenceStudyApi: {},
}));

import {
  filterArticlesForMetric,
  getMobileArticleStatusLabel,
  getMobileBookArticleCountLabel,
  getMobileArticleMetricLabel,
  mobileBookDropdownStyles,
  resolveMobileSelectedBookId,
} from "./UnifiedArticleListMobile";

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
