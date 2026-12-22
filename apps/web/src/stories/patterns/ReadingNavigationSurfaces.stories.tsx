import type { Meta, StoryObj } from "@storybook/react-vite";
import type { EpubTocItem } from "@noquitlingo/shared";

import { ReadingConfirmDialog } from "../../components/reading/ReadingConfirmDialog";
import ReadingTocPanel from "../../components/reading/ReadingTocPanel";
import { StoryGrid, StorySection } from "../storybook-layout";

const meta = {
  title: "Patterns/Web/Reading Navigation Surfaces",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};

const toc: EpubTocItem[] = [
  {
    id: "part-1",
    title: "Part One: The Invitation",
    source_id: "chapter-1",
    children: [
      { id: "chapter-1", title: "1. A Quiet Signal", source_id: "chapter-1" },
      {
        id: "chapter-2",
        title: "2. Listening Under Pressure",
        source_id: "chapter-2",
      },
      { id: "appendix", title: "Appendix", source_id: null },
    ],
  },
  {
    id: "part-2",
    title: "Part Two: Practice",
    source_id: "chapter-3",
    children: [
      {
        id: "chapter-3",
        title: "3. Repetition And Recall",
        source_id: "chapter-3",
      },
    ],
  },
];

export const TocAndConfirmation: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6">
      <StorySection
        title="Reading TOC + confirmation"
        description="Navigation surfaces used by EPUB reading mode."
      >
        <StoryGrid>
          <div className="relative h-[520px] overflow-hidden rounded-3xl border border-border bg-surface-raised">
            <ReadingTocPanel
              toc={toc}
              currentSourceId="chapter-2"
              onClose={noop}
              onSelectSourceId={noop}
            />
          </div>
          <div className="relative h-[520px] overflow-hidden rounded-3xl border border-border bg-surface-raised p-6">
            <ReadingConfirmDialog
              action={{
                isOpen: true,
                title: "Complete chapter review?",
                message:
                  "This marks the current content review as complete and keeps collected difficult items in your review history.",
                confirmText: "Complete",
                onConfirm: noop,
              }}
              onClose={noop}
            />
          </div>
        </StoryGrid>
      </StorySection>
    </div>
  ),
};

export const EmptyToc: Story = {
  render: () => (
    <div className="relative min-h-[560px] bg-surface-canvas p-6">
      <ReadingTocPanel
        toc={[]}
        currentSourceId="chapter-0"
        onClose={noop}
        onSelectSourceId={noop}
      />
    </div>
  ),
};
