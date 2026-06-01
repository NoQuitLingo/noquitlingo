import type { Meta, StoryObj } from "@storybook/react-vite";
import { BookOpen, Headphones, ListChecks } from "lucide-react";

import { readingCollectionRenderer } from "../../views/navDashboard/collectionRenderers";
import { CollectionSourceGrid } from "../../views/navDashboard/CollectionSourceGrid";
import { SourceDetailPanel } from "../../views/navDashboard/SourceDetailPanel";
import { withTone } from "../../views/navDashboard/coverCard";
import type { LearningMode, SourceCard } from "../../views/navDashboard/types";

const meta = {
  title: "Patterns/Web/Nav Dashboard",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};

const sources: SourceCard[] = [
  {
    id: "reading:gatsby",
    sourceType: "epub",
    itemId: "gatsby",
    collectionId: "reading",
    title: "The Great Gatsby",
    subtitle: "9 chapters",
    summary: "Classic prose source with sentence study and reading review support.",
    stat: "4/9 active",
    coverGlyph: "GG",
    coverTone: withTone(0),
  },
  {
    id: "reading:essays",
    sourceType: "epub",
    itemId: "essays",
    collectionId: "reading",
    title: "Modern Essays",
    subtitle: "18 pieces",
    summary: "Short nonfiction pieces for i+1 intensive reading.",
    stat: "12 read",
    coverGlyph: "ME",
    coverTone: withTone(2),
  },
  {
    id: "reading:broken",
    sourceType: "epub",
    itemId: "broken",
    collectionId: "reading",
    title: "Archive With Missing OPF",
    subtitle: "Needs repair",
    summary: "This EPUB was discovered but cannot be opened yet.",
    stat: "unavailable",
    coverGlyph: "OP",
    coverTone: withTone(4),
    isProblem: true,
    problemLabel: "FAILED",
    problemDetail: "The archive does not contain a readable OPF package file.",
  },
];

const sourceModes: LearningMode[] = [
  {
    id: "reading",
    title: "Reading",
    description: "Open the chapter reader with study highlights and lookup tools.",
    path: "/reading/gatsby",
    icon: BookOpen,
  },
  {
    id: "sentence-study",
    title: "Sentence Study",
    description: "Move through sentences with progressive i+1 explanations.",
    path: "/study/gatsby",
    icon: ListChecks,
  },
  {
    id: "listen",
    title: "Listen Along",
    description: "Review difficult paragraphs with synchronized audio where available.",
    path: "/player/epub/gatsby",
    icon: Headphones,
  },
];

export const SourceGridStates: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas">
      <CollectionSourceGrid
        collectionTitle="Reading Sources"
        collectionDescription="Choose a source before entering reading, sentence study, or review."
        error={null}
        loading={false}
        onBack={noop}
        onOpenSource={noop}
        onRetry={noop}
        renderer={readingCollectionRenderer}
        sources={sources}
        sourcesLoaded
      />
    </div>
  ),
};

export const SourceGridLoadingAndError: Story = {
  render: () => (
    <div className="grid min-h-screen gap-6 bg-surface-canvas lg:grid-cols-2">
      <CollectionSourceGrid
        collectionTitle="Loading Sources"
        collectionDescription="Skeleton state from the real collection renderer."
        error={null}
        loading
        onBack={noop}
        onOpenSource={noop}
        onRetry={noop}
        renderer={readingCollectionRenderer}
        sources={[]}
        sourcesLoaded={false}
      />
      <CollectionSourceGrid
        collectionTitle="Unavailable Sources"
        collectionDescription="Error state when source summaries cannot be loaded."
        error="Could not load source summary."
        loading={false}
        onBack={noop}
        onOpenSource={noop}
        onRetry={noop}
        renderer={readingCollectionRenderer}
        sources={[]}
        sourcesLoaded={false}
      />
    </div>
  ),
};

export const SourceDetailStates: Story = {
  render: () => (
    <div className="grid min-h-screen gap-6 bg-surface-canvas lg:grid-cols-2">
      <SourceDetailPanel
        activeSource={sources[0]}
        collectionTitle="Reading"
        error={null}
        LoadingSkeleton={readingCollectionRenderer.LoadingSkeleton}
        loading={false}
        onBack={noop}
        onNavigateMode={noop}
        onRetry={noop}
        sourceModes={sourceModes}
        sourcesLoaded
      />
      <SourceDetailPanel
        activeSource={sources[2]}
        collectionTitle="Reading"
        error={null}
        LoadingSkeleton={readingCollectionRenderer.LoadingSkeleton}
        loading={false}
        onBack={noop}
        onNavigateMode={noop}
        onRetry={noop}
        sourceModes={sourceModes}
        sourcesLoaded
      />
    </div>
  ),
};
