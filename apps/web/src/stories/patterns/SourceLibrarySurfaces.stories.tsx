import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import type {
  LocalSourceLibrarySource,
  SourceShelfItem,
} from "@lumoralingo/api";

import {
  LibraryCollectionFilter,
  LocalShelfDetail,
  LocalShelfGrid,
  SourceLibraryMessageBanner,
  SourceSwitcher,
} from "../../views/SourceLibraryView";
import { StorySection } from "../storybook-layout";

const meta = {
  title: "Patterns/Web/Source Library Surfaces",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};
const asyncNoop = async () => {};

const shelfItems = [
  {
    item_db_id: 101,
    source_id: "builtin:reading:local",
    item_id: "patient-listening",
    title: "Patient Listening: A Reader With A Longer Title",
    summary: "A local EPUB ready for reading and sentence study.",
    source_type: "reading",
    source_format: "epub",
    index_status: "indexed",
    indexed_units: 28,
    mode_capabilities: { reading: "native", sentence_study: "native" },
    updated_at: "2026-06-15T09:30:00Z",
    library_folder: { folder_key: "reading/graded" },
  },
  {
    item_db_id: 102,
    source_id: "builtin:reading:local",
    item_id: "indexing-book",
    title: "Background Indexing In Progress",
    summary: "The file is visible while indexing continues in the background.",
    source_type: "reading",
    source_format: "epub",
    index_status: "indexing",
    indexed_units: 12,
    mode_capabilities: { reading: "derivable", sentence_study: "derivable" },
    updated_at: "2026-06-14T14:00:00Z",
  },
  {
    item_db_id: 103,
    source_id: "builtin:reading:local",
    item_id: "drm-book",
    title: "DRM Protected Import",
    summary: "This item demonstrates blocked indexing copy and badge tone.",
    source_type: "reading",
    source_format: "epub",
    index_status: "failed",
    index_error: "DRM protected content cannot be indexed",
    mode_capabilities: {
      reading: "unsupported",
      sentence_study: "unsupported",
    },
    updated_at: "2026-06-13T18:00:00Z",
  },
  {
    item_db_id: 104,
    source_id: "builtin:reading:local",
    item_id: "pdf-reference",
    title: "PDF Reference Notes",
    summary: "PDF material is routed through the dedicated PDF reader mode.",
    source_type: "reading",
    source_format: "pdf",
    index_status: "pending_materialization",
    mode_capabilities: { pdf: "native", reading: "unsupported" },
    updated_at: "2026-06-10T12:00:00Z",
  },
  {
    item_db_id: 105,
    source_id: "builtin:reading:local",
    item_id: "learning-migration-book",
    title: "Building a Second Brain",
    summary:
      "A saved-learning migration needs attention before reading resumes.",
    source_type: "reading",
    source_format: "epub",
    index_status: "migration_blocked",
    indexed_units: 16,
    mode_capabilities: { reading: "native", sentence_study: "native" },
    updated_at: "2026-08-01T23:49:20Z",
  },
] as unknown as SourceShelfItem[];

const sources = [
  {
    source_id: "builtin:reading:local",
    source_type: "reading",
    title: "Local Books",
    item_count: 1280,
    items: shelfItems,
  },
  {
    source_id: "builtin:visual-reading:local",
    source_type: "visual-reading",
    title: "Comics",
    item_count: 42,
    items: [],
  },
  {
    source_id: "builtin:audiobook:local",
    source_type: "audiobook",
    title: "Audiobooks",
    item_count: 7,
    items: [],
  },
] as unknown as LocalSourceLibrarySource[];

const collections = [
  {
    key: "graded",
    label: "Graded Readers",
    count: 32,
    summary: "Imported learning books",
    matchRules: { folder_keys: ["reading/graded"] },
  },
  {
    key: "reference",
    label: "Reference",
    count: 8,
    summary: "PDF and notes",
    matchRules: { folder_prefixes: ["reading/reference"] },
  },
];

function CollectionControls() {
  const [activeCollectionKey, setActiveCollectionKey] = useState<string | null>(
    null,
  );
  return (
    <div className="min-h-screen bg-surface-canvas p-6">
      <StorySection
        title="Library collections"
        description="Every collection keeps a visible outline; selection, hover, and keyboard focus remain distinct."
      >
        <LibraryCollectionFilter
          activeCollectionKey={activeCollectionKey}
          itemCount={40}
          options={collections}
          onSelect={setActiveCollectionKey}
        />
      </StorySection>
    </div>
  );
}

export const CollectionControlsLight: Story = {
  parameters: { theme: "light" },
  render: () => <CollectionControls />,
};

export const CollectionControlsDark: Story = {
  parameters: { theme: "dark" },
  render: () => <CollectionControls />,
};

export const LibraryChromeAndShelf: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6">
      <StorySection
        title="Local library shelf"
        description="Extracted source-library child surfaces without router or API state."
      >
        <div className="space-y-5">
          <SourceSwitcher
            activeSourceId="builtin:reading:local"
            sources={sources}
            onSelect={noop}
          />
          <LibraryCollectionFilter
            activeCollectionKey="graded"
            itemCount={shelfItems.length}
            options={collections}
            onSelect={noop}
          />
          <LocalShelfGrid
            activeSourceType="reading"
            items={shelfItems}
            onSelectItem={noop}
          />
        </div>
      </StorySection>
    </div>
  ),
};

export const LocalShelfDetailStates: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas">
      <LocalShelfDetail
        activeSourceType="reading"
        item={shelfItems[1]}
        onBack={noop}
        onOpen={asyncNoop}
      />
    </div>
  ),
};

export const LearningMigrationBlockedDetail: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas">
      <LocalShelfDetail
        activeSourceType="reading"
        item={shelfItems[4]}
        onBack={noop}
        onOpen={asyncNoop}
      />
    </div>
  ),
};

export const RetainedShelfRefreshFailed: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6">
      <StorySection
        title="Saved shelf with refresh failure"
        description="Previously indexed items remain usable while the production alert offers an explicit retry."
      >
        <SourceLibraryMessageBanner
          message="The latest library update could not be loaded. Previously saved books are still shown."
          tone="alert"
          onRetry={noop}
        />
        <LocalShelfGrid
          activeSourceType="reading"
          items={shelfItems}
          onSelectItem={noop}
        />
      </StorySection>
    </div>
  ),
};
