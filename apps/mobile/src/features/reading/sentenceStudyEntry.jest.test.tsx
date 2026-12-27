import React from "react";
import { render } from "@testing-library/react-native";
import { contentProgressApi, readingApi } from "@noquitlingo/api";
import { useLocalSearchParams, useRouter } from "expo-router";
import UnifiedArticleListMobile from "../../components/UnifiedArticleListMobile";
import { getMobileReadingCatalog } from "../../lib/mobileReadingCatalog";
import SentenceStudyEntryScreen from "../../../app/sentence-study";

jest.mock("@noquitlingo/api", () => ({
  readingApi: { getArticlesWithStatus: jest.fn() },
  contentProgressApi: { putProgress: jest.fn() },
}));
jest.mock("expo-router", () => ({
  useLocalSearchParams: jest.fn(),
  useRouter: jest.fn(),
}));
jest.mock("@noquitlingo/i18n/react", () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));
jest.mock("../../components/UnifiedArticleListMobile", () => ({
  __esModule: true,
  default: jest.fn(() => null),
}));
jest.mock("../../lib/mobileReadingCatalog", () => ({
  getMobileReadingCatalog: jest.fn(),
}));

afterEach(() => jest.clearAllMocks());

it("binds Study entry to the retained catalog and mode-aware unit owner", async () => {
  const push = jest.fn();
  jest.mocked(useRouter).mockReturnValue({ push } as never);
  jest.mocked(useLocalSearchParams).mockReturnValue({ book_id: "book-a" });
  render(<SentenceStudyEntryScreen />);
  const props = jest.mocked(UnifiedArticleListMobile).mock.calls[0][0];
  expect(props.initialBookId).toBe("book-a");
  expect(props.dataSource).toBeDefined();
  const source = props.dataSource!;
  await source.getBooks({ refresh: true });
  expect(getMobileReadingCatalog).toHaveBeenCalledWith({ refresh: true });
  await source.getArticles("book-a", { limit: 30, offset: 60 });
  expect(readingApi.getArticlesWithStatus).toHaveBeenCalledWith("book-a", {
    limit: 30,
    offset: 60,
    mode: "sentence_study",
  });
  const progress = {
    source_type: "epub" as const,
    source_id: "epub:book-a:0",
    anchor: { kind: "sentence" as const, index: 1 },
  };
  await source.putProgress(progress);
  expect(contentProgressApi.putProgress).toHaveBeenCalledWith(progress);
  props.onArticlePress("epub:book-a:0");
  expect(push).toHaveBeenCalledWith("/study/epub%3Abook-a%3A0");
});
