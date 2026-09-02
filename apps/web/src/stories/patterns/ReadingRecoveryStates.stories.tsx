import type { Meta, StoryObj } from "@storybook/react-vite";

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
    message:
      "Your saved reading and review positions are safe, but this book needs to finish a learning-data migration before it can be opened.",
  },
};

export const LearningMigrationBlockedNarrow: Story = {
  args: {
    message:
      "Your saved reading and review positions are safe, but this book needs to finish a learning-data migration before it can be opened.",
  },
  parameters: {
    viewport: { defaultViewport: "mobile2" },
  },
};

export const ServiceFailure: Story = {
  args: {
    message: "We couldn't load this book. Try again.",
  },
};

export const StillPreparing: Story = {
  args: {
    message: "This book is still being prepared. Please try again shortly.",
  },
};

export const MissingFromLibrary: Story = {
  args: {
    message: "This book is not available in the current library.",
  },
};
