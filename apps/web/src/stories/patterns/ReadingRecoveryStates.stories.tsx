import type { Meta, StoryObj } from "@storybook/react-vite";
import { message } from "@lumoralingo/i18n";
import { ReadingLoadState } from "../../components/reading/ReadingLoadState";
import { ReadingProgressConflictView } from "../../components/reading/ReadingProgressConflictControls";

const noop = () => {};

const conflictCandidates = [{ index: 4 }, { index: 17 }];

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
