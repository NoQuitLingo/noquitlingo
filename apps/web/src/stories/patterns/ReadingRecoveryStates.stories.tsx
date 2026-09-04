import type { Meta, StoryObj } from "@storybook/react-vite";
import { message } from "@lumoralingo/i18n";

import { ReadingLoadState } from "../../components/reading/ReadingLoadState";

const noop = () => {};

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
