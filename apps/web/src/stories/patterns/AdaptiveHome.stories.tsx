import type { Meta, StoryObj } from "@storybook/react-vite";
import { NewUserHomePrototype } from "../prototypes/NewUserHome.prototype";

const meta = {
  title: "Prototypes/Desktop/Adaptive Home",
  component: NewUserHomePrototype,
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "The selected One small start design revised into optional setup and inventory-aware home states. Content availability is independent from first visit and learning activity. Local fixtures only; no imports, subscriptions, playback, or saved setup state.",
      },
    },
  },
  args: { variant: 1 },
  argTypes: {
    variant: { table: { disable: true } },
    onVariantChange: { table: { disable: true } },
    initialHomeSituation: {
      control: "select",
      options: [
        "first-visit",
        "first-visit-with-books",
        "empty-returning",
        "books",
        "podcasts",
        "both",
        "learning",
      ],
    },
  },
  render: (args) => (
    <NewUserHomePrototype
      key={args.initialHomeSituation}
      {...args}
      reviewContent={
        <p className="mx-auto max-w-6xl text-xs text-text-muted">
          Adaptive home · Change the preview situation above to compare · No
          account data changes
        </p>
      }
    />
  ),
} satisfies Meta<typeof NewUserHomePrototype>;
export default meta;
type Story = StoryObj<typeof meta>;
export const FirstVisit: Story = {
  args: { initialHomeSituation: "first-visit" },
};
export const FirstVisitWithBooks: Story = {
  args: { initialHomeSituation: "first-visit-with-books" },
};
export const SetupSkipped: Story = {
  args: { initialHomeSituation: "empty-returning" },
};
export const BooksOnly: Story = { args: { initialHomeSituation: "books" } };
export const PodcastsOnly: Story = {
  args: { initialHomeSituation: "podcasts" },
};
export const BooksAndPodcasts: Story = {
  args: { initialHomeSituation: "both" },
};
export const LearningStarted: Story = {
  args: { initialHomeSituation: "learning" },
};
