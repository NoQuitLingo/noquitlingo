import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import ArticleCard from "../../components/shared/ArticleCard";
import { SourceSelectorPanel } from "../../components/voice/SourceSelectorPanel";
import { Badge, Card, Tag } from "../../components/ui";
import { StoryGrid, StorySection } from "../storybook-layout";

const meta = {
  title: "Patterns/Web/Learning",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const articles = [
  {
    title: "How memory changes while we read slowly",
    source_id: "storybook:article:memory",
    sentence_count: 42,
    status: "not_started" as const,
  },
  {
    title: "The case for patient listening practice",
    source_id: "storybook:article:listening",
    sentence_count: 68,
    status: "in_progress" as const,
    content_progress: { current_index: 27, total: 68 },
    study_progress: { studied_count: 31, clear_count: 22 },
    has_review_items: true,
  },
  {
    title: "A small guide to speaking with confidence",
    source_id: "storybook:article:speaking",
    sentence_count: 35,
    status: "completed" as const,
    study_progress: { studied_count: 35, clear_count: 31 },
  },
];

function SourceSelectorFixture() {
  const [mode, setMode] = useState<"dictionary" | "epub" | "rss">("epub");
  const [selectedBook, setSelectedBook] = useState("coca20000");
  const [rssUrl, setRssUrl] = useState("https://example.com/feed.xml");
  const [bookRange, setBookRange] = useState<{
    start: number | null;
    end: number | null;
  }>({ start: 1, end: 1000 });

  return (
    <SourceSelectorPanel
      bookRange={bookRange}
      books={[
        { code: "coca20000", name: "COCA 20000" },
        { code: "cet4", name: "CET-4" },
        { code: "cet6", name: "CET-6" },
      ]}
      isEpubMode={mode === "epub"}
      isRssMode={mode === "rss"}
      rssUrl={rssUrl}
      selectedBook={selectedBook}
      onBookRangeChange={setBookRange}
      onModeChange={setMode}
      onRssUrlChange={setRssUrl}
      onSelectedBookChange={setSelectedBook}
    />
  );
}

export const ArticleLibraryStates: Story = {
  render: () => (
    <StorySection
      title="Article Cards"
      description="Shared ArticleCard rendered with fixed mock learning progress."
    >
      <StoryGrid>
        {articles.map((article) => (
          <ArticleCard
            key={article.source_id}
            article={article}
            onRead={(sourceId) => void sourceId}
            onStudy={(sourceId) => void sourceId}
          />
        ))}
      </StoryGrid>
    </StorySection>
  ),
};

export const StudyModePatterns: Story = {
  render: () => (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(280px,360px)]">
      <StorySection
        title="Learning Summary"
        description="Representative learning card built from shared UI primitives."
      >
        <Card
          variant="highlight"
          title="Continue intensive reading"
          subtitle="Chapter 4, sentence 27"
          actions={
            <div className="flex flex-wrap gap-2">
              <Tag color="green">i+1</Tag>
              <Tag color="amber" variant="outline">
                8 review items
              </Tag>
              <Badge variant="primary">18 min</Badge>
            </div>
          }
        >
          <p>
            Keep pattern stories lightweight: they provide realistic content and
            compose real primitives without duplicating product styles.
          </p>
        </Card>
      </StorySection>
      <StorySection title="Voice Source Selector">
        <div className="flex justify-center">
          <SourceSelectorFixture />
        </div>
      </StorySection>
    </div>
  ),
};
