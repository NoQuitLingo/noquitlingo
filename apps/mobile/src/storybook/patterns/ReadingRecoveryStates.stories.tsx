import { message } from "@lumoralingo/i18n";
import type { ArticleDetail } from "@lumoralingo/shared";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { MobileReadingCachedPreview } from "../../features/reading/ReadingCacheBoundary";
import { ReadingProgressConflictView } from "../../features/reading/ReadingProgressConflictControls";
import { MobileReadingLoadState } from "../../features/reading/native/MobileReadingLoadState";

const meta = {
  title: "Patterns/Mobile/Reading Recovery States",
};

export default meta;

const noop = () => {};

const cachedArticle: ArticleDetail = {
  id: "epub:storybook-cache:chapter-2",
  source_id: "epub:storybook-cache:chapter-2",
  source_type: "epub",
  title: "Listening Under Pressure",
  author: "Lumora Storybook",
  content:
    "Saved text appears immediately while the latest reading state is checked.",
  created_at: "2026-09-10T00:00:00Z",
  updated_at: "2026-09-10T00:00:00Z",
  book_code: "storybook-cache",
  status: "in_progress",
  sentence_count: 2,
  word_count: 24,
  metadata: {
    filename: "listening-under-pressure.epub",
    artifact_key: "storybook-revision-2",
  },
  blocks: [
    {
      type: "heading",
      text: "Why saved pages help",
      block_id: "heading-1",
    },
    {
      type: "paragraph",
      text: "Saved text appears immediately while the latest reading state is checked. A temporary network problem does not hide work that is still safe to display.",
      sentences: [
        "Saved text appears immediately while the latest reading state is checked.",
        "A temporary network problem does not hide work that is still safe to display.",
      ],
      block_id: "paragraph-1",
    },
  ],
};

const conflictCandidates = [{ index: 4 }, { index: 17 }];

function StoryFrame({ children }: { children: ReactNode }) {
  return <View style={styles.frame}>{children}</View>;
}

export const Loading = {
  render: () => (
    <StoryFrame>
      <MobileReadingLoadState error={null} onRetry={noop} onBack={noop} />
    </StoryFrame>
  ),
};

export const LearningMigrationBlocked = {
  render: () => (
    <StoryFrame>
      <MobileReadingLoadState
        error={message("reading:errors.migrationBlocked")}
        isMigrationBlocked
        onRetry={noop}
        onBack={noop}
      />
    </StoryFrame>
  ),
};

export const StillPreparing = {
  render: () => (
    <StoryFrame>
      <MobileReadingLoadState
        error={message("reading:errors.preparing")}
        onRetry={noop}
        onBack={noop}
      />
    </StoryFrame>
  ),
};

export const MissingFromLibrary = {
  render: () => (
    <StoryFrame>
      <MobileReadingLoadState
        error={message("reading:errors.notInLibrary")}
        onRetry={noop}
        onBack={noop}
      />
    </StoryFrame>
  ),
};

export const CachedContentRefreshingLight = {
  render: () => (
    <StoryFrame>
      <MobileReadingCachedPreview
        article={cachedArticle}
        failed={false}
        onRetry={noop}
        onBack={noop}
      />
    </StoryFrame>
  ),
  parameters: { theme: "light" },
};

export const CachedContentRefreshingDark = {
  ...CachedContentRefreshingLight,
  parameters: { theme: "dark" },
};

export const CachedContentRefreshFailed = {
  render: () => (
    <StoryFrame>
      <MobileReadingCachedPreview
        article={cachedArticle}
        failed
        onRetry={noop}
        onBack={noop}
      />
    </StoryFrame>
  ),
  parameters: { theme: "light" },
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
  parameters: { theme: "light" },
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
  parameters: { theme: "light" },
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
  parameters: { theme: "light" },
};

export const CachedContentRefreshFailedDark = {
  ...CachedContentRefreshFailed,
  parameters: { theme: "dark" },
};

export const ProgressConflictChoicesDark = {
  ...ProgressConflictChoices,
  parameters: { theme: "dark" },
};

export const ProgressConflictBusyDark = {
  ...ProgressConflictBusy,
  parameters: { theme: "dark" },
};

export const ProgressConflictFailedDark = {
  ...ProgressConflictFailed,
  parameters: { theme: "dark" },
};

const styles = StyleSheet.create({
  frame: {
    height: 640,
    overflow: "hidden",
    borderRadius: 24,
  },
});
