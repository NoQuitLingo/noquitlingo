import type { Meta, StoryObj } from "@storybook/react-vite";

import PageReadingRenderer from "../../components/reading/PageReadingRenderer";
import RecommendModal from "../../components/reading/RecommendModal";
import type { ContentBlock } from "../../components/content/types";
import { StoryGrid, StorySection } from "../storybook-layout";

const meta = {
  title: "Patterns/Web/Reading Page Surfaces",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};

const pageBlocks: ContentBlock[] = [
  {
    type: "image",
    image_path: "story/page-001.svg",
    alt: "Scanned page one",
    caption: "Page 1 - opening page",
    page_index: 0,
    image_width: 900,
    image_height: 1280,
  },
  {
    type: "image",
    image_path: "story/page-002.svg",
    alt: "Scanned page two",
    caption: "Page 2 - dialogue practice",
    page_index: 1,
    image_width: 900,
    image_height: 1280,
  },
  {
    type: "image",
    image_path: "story/page-003.svg",
    alt: "Scanned page three",
    caption: "Page 3 - long caption stress test for narrow reading panes",
    page_index: 2,
    image_width: 900,
    image_height: 1280,
  },
];

export const PageImageReader: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6">
      <StorySection
        title="Page image reader"
        description="Image-page renderer states for scanned or visual reading content."
      >
        <StoryGrid>
          <div className="h-[680px] overflow-hidden rounded-2xl border border-border bg-surface-raised">
            <PageReadingRenderer
              articleId="storybook:visual-reading"
              title="Quiet Page Reader"
              filename="quiet-page-reader.cbz"
              blocks={pageBlocks}
              previousSection={{ title: "Previous chapter", sourceId: "story-prev" }}
              nextSection={{ title: "Next chapter", sourceId: "story-next" }}
              previousLoadedSection={{ sourceId: "story-prev", blocks: [pageBlocks[0]] }}
              nextLoadedSection={{ sourceId: "story-next", blocks: [pageBlocks[2]] }}
              onImageClick={noop}
              onLoadPreviousSection={noop}
              onLoadNextSection={noop}
              onNavigateToSection={noop}
            />
          </div>
          <div className="h-[680px] max-w-sm overflow-hidden rounded-[28px] border border-border bg-surface-raised">
            <PageReadingRenderer
              articleId="storybook:visual-reading-mobile"
              title="Mobile Page Reader"
              blocks={pageBlocks.slice(0, 1)}
              initialPageIndex={0}
              onImageClick={noop}
            />
          </div>
        </StoryGrid>
      </StorySection>
    </div>
  ),
};

export const RecommendPreferences: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6">
      <div className="relative min-h-[680px] overflow-hidden rounded-2xl border border-border bg-surface-raised">
        <RecommendModal
          isOpen
          initialPrefs={{
            topics: ["Technology", "Culture"],
            customKeywords:
              "workplace communication, climate policy, long keyword phrase for input width",
          }}
          onApply={noop}
          onClose={noop}
        />
      </div>
    </div>
  ),
};
