import type { Meta, StoryObj } from "@storybook/react-vite";

import ArticleCard from "../../components/shared/ArticleCard";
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
  ),
};
