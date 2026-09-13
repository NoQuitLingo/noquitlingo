import { message } from "@lumoralingo/i18n";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { ReadingProgressConflictView } from "../../features/reading/ReadingProgressConflictControls";
import { MobileReadingLoadState } from "../../features/reading/native/MobileReadingLoadState";

const meta = {
  title: "Patterns/Mobile/Reading Recovery States",
};

export default meta;

const noop = () => {};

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
