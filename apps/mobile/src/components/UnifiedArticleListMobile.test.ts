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
  getMobileArticleMetricLabel,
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
