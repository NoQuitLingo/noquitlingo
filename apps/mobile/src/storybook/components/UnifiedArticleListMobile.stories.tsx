import { View } from "react-native";

import UnifiedArticleListMobile, {
  type UnifiedArticleListMobileDataSource,
} from "../../components/UnifiedArticleListMobile";

const meta = {
  title: "Components/Mobile/Unified Article List",
};

export default meta;

const noop = () => {};

type StoryArticleState = "progress" | "empty" | "loading" | "error";

const booksFixture = [
  {
    id: "story-book-a",
    title: "The Patient Reader",
    article_count: 3,
  },
  {
    id: "story-book-b",
    title: "Unavailable Import",
    index_status: "failed",
    source_format: "mobi",
  },
];

const articleFixtures = [
  {
    source_id: "epub:story-book-a:0",
    title: "A Slow Start",
    chapter: "Chapter 01",
    index: 0,
    sentence_count: 18,
    word_count: 420,
    progress_total: 18,
    status: "in_progress",
    difficulty: 2,
    content_progress: {
      anchor: { kind: "sentence", index: 6 },
      current_index: 7,
      total: 18,
      updated_at: "2026-01-02T00:00:00Z",
    },
    capabilities: { supports_sentence_study: true },
  },
  {
    source_id: "epub:story-book-a:1",
    title: "The Useful Pause",
    chapter: "Chapter 02",
    index: 1,
    sentence_count: 24,
    word_count: 610,
    progress_total: 24,
    status: "not_started",
    difficulty: 4,
    capabilities: { supports_sentence_study: true },
  },
  {
    source_id: "epub:story-book-a:2",
    title: "Returning With Confidence",
    chapter: "Chapter 03",
    index: 2,
    sentence_count: 16,
    word_count: 390,
    progress_total: 16,
    status: "completed",
    difficulty: 1,
    capabilities: { supports_sentence_study: true },
  },
];

const neverResolve = async () => new Promise<never>(() => {});

const createStoryDataSource = (
  state: StoryArticleState,
): UnifiedArticleListMobileDataSource => ({
  getBooks: async () => {
    if (state === "loading") {
      return neverResolve();
    }
    if (state === "error") {
      throw new Error("private service detail");
    }
    return { items: booksFixture };
  },
  getArticles: async () => {
    if (state === "loading") {
      return neverResolve();
    }
    if (state === "empty") {
      return { units: [], total_units: 0 };
    }
    return { units: articleFixtures, total_units: articleFixtures.length };
  },
  putProgress: async (payload) => ({
    source_type: payload.source_type,
    source_id: payload.source_id,
    anchor: payload.anchor,
    updated_at: "2026-01-02T00:00:00Z",
  }),
});

const storyDataSources: Record<
  StoryArticleState,
  UnifiedArticleListMobileDataSource
> = {
  progress: createStoryDataSource("progress"),
  empty: createStoryDataSource("empty"),
  loading: createStoryDataSource("loading"),
  error: createStoryDataSource("error"),
};

function ArticleListStory({ state }: { state: StoryArticleState }) {
  return (
    <View className="h-[720px] overflow-hidden rounded-3xl">
      <UnifiedArticleListMobile
        title="Reading"
        emptyText="No chapters available for this book."
        metricType="words"
        initialBookId="story-book-a"
        dataSource={storyDataSources[state]}
        showSettings
        showMarkRead
        onBackPress={noop}
        onSettingsPress={noop}
        onArticlePress={noop}
      />
    </View>
  );
}

export const ProgressStates = {
  render: () => <ArticleListStory state="progress" />,
};

export const EmptyBook = {
  render: () => <ArticleListStory state="empty" />,
};

export const Loading = {
  render: () => <ArticleListStory state="loading" />,
};

export const BooksUnavailable = {
  render: () => <ArticleListStory state="error" />,
};
