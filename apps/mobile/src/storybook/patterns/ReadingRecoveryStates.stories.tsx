import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { MobileReadingLoadState } from "../../features/reading/native/MobileReadingLoadState";

const meta = {
  title: "Patterns/Mobile/Reading Recovery States",
};

export default meta;

const noop = () => {};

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
        error="Your saved reading and review positions are safe, but this book needs to finish a learning-data migration before it can be opened."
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
        error="This book is still being prepared. Please try again shortly."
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
        error="This book is not available in the current library."
        onRetry={noop}
        onBack={noop}
      />
    </StoryFrame>
  ),
};

const styles = StyleSheet.create({
  frame: {
    height: 640,
    overflow: "hidden",
    borderRadius: 24,
  },
});
