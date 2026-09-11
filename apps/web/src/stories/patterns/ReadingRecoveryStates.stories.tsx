import type { Meta, StoryObj } from "@storybook/react-vite";
import { message } from "@lumoralingo/i18n";
import type { ReadingCore } from "@lumoralingo/shared/client-cache";

import { ReadingCachedPreview } from "../../components/reading/ReadingCachedPreview";
import { ReadingLoadState } from "../../components/reading/ReadingLoadState";
import { ReadingProgressConflictView } from "../../components/reading/ReadingProgressConflictControls";

const noop = () => {};

const cachedCore: ReadingCore = {
  requested_source_id: "epub:storybook-cache:chapter-2",
  id: "epub:storybook-cache:chapter-2",
  source_type: "epub",
  core_revision: "storybook-revision-2",
  title: "Listening Under Pressure",
  full_text:
    "Saved text appears immediately while the latest reading state is checked.",
  sentence_count: 3,
  sentences: null,
  metadata: { filename: "listening-under-pressure.epub" },
  blocks: [
    {
      type: "heading",
      text: "Why saved pages help",
      block_id: "heading-1",
      white_space: "normal",
    },
    {
      type: "paragraph",
      text: "Saved text appears immediately while the latest reading state is checked. A temporary network problem does not hide work that is still safe to display.",
      sentences: [
        "Saved text appears immediately while the latest reading state is checked.",
        "A temporary network problem does not hide work that is still safe to display.",
      ],
      block_id: "paragraph-1",
      white_space: "normal",
    },
  ],
};

const conflictCandidates = [{ index: 4 }, { index: 17 }];

const cachedPreview = (failed: boolean) => (
  <div className="h-[680px] overflow-hidden rounded-2xl border border-border">
    <ReadingCachedPreview
      core={cachedCore}
      error={failed ? message("reading:errors.loadFailed") : null}
      onRetry={noop}
      onBack={noop}
    />
  </div>
);

const meta = {
  title: "Patterns/Web/Reading Recovery States",
  component: ReadingLoadState,
  parameters: { layout: "fullscreen" },
  args: {
    onRetry: noop,
    onBack: noop,
  },
} satisfies Meta<typeof ReadingLoadState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const LearningMigrationBlocked: Story = {
  args: {
    message: message("reading:errors.migrationBlocked"),
  },
};

export const LearningMigrationBlockedNarrow: Story = {
  args: {
    message: message("reading:errors.migrationBlocked"),
  },
  parameters: {
    viewport: { defaultViewport: "mobile2" },
  },
};

export const ServiceFailure: Story = {
  args: {
    message: message("reading:errors.loadFailed"),
  },
};

export const StillPreparing: Story = {
  args: {
    message: message("reading:errors.preparing"),
  },
};

export const MissingFromLibrary: Story = {
  args: {
    message: message("reading:errors.notInLibrary"),
  },
};

export const CachedContentRefreshing = {
  render: () => cachedPreview(false),
  parameters: { theme: "light" },
};

export const CachedContentRefreshingDark = {
  render: () => cachedPreview(false),
  parameters: { theme: "dark" },
};

export const CachedContentRefreshFailed = {
  render: () => cachedPreview(true),
};

export const ProgressConflictChoices = {
  render: () => (
    <ReadingProgressConflictView
      candidates={conflictCandidates}
      busy={false}
      failed={false}
      onChoose={noop}
      onRefresh={noop}
    />
  ),
};

export const ProgressConflictBusy = {
  render: () => (
    <ReadingProgressConflictView
      candidates={conflictCandidates}
      busy
      failed={false}
      onChoose={noop}
      onRefresh={noop}
    />
  ),
};

export const ProgressConflictFailed = {
  render: () => (
    <ReadingProgressConflictView
      candidates={conflictCandidates}
      busy={false}
      failed
      onChoose={noop}
      onRefresh={noop}
    />
  ),
};
