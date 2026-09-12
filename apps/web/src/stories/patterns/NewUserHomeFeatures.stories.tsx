import type { Meta, StoryObj } from "@storybook/react-vite";
import { useArgs } from "storybook/preview-api";
import { NewUserHomeFeaturesPrototype } from "../prototypes/NewUserHomeFeatures.prototype";

const meta = {
  title: "Prototypes/Desktop/Home Functionality",
  component: NewUserHomeFeaturesPrototype,
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Six feature-led variations of selected home concept 1. Same split welcome, preview panel, navigation, typography, and semantic tokens; different first learning activity. Audio and conversation are explicitly simulated. No microphone, network provider, subscription, import, or learning mutation. See each Design notes panel for shipping requirements.",
      },
    },
  },
  argTypes: {
    feature: { control: "select", options: [0, 1, 2, 3, 4, 5] },
    onFeatureChange: { table: { disable: true } },
  },
  render: function Render(args) {
    const [, updateArgs] = useArgs();
    return (
      <NewUserHomeFeaturesPrototype
        key={args.feature}
        {...args}
        onFeatureChange={(feature) => updateArgs({ feature })}
      />
    );
  },
} satisfies Meta<typeof NewUserHomeFeaturesPrototype>;
export default meta;
type Story = StoryObj<typeof meta>;
export const SentenceStudy: Story = {
  name: "01 · Sentence Study",
  args: { feature: 0 },
};
export const PodcastListening: Story = {
  name: "02 · Podcast listening",
  args: { feature: 1 },
};
export const VoiceConversation: Story = {
  name: "03 · Voice conversation",
  args: { feature: 2 },
};
export const Audiobooks: Story = {
  name: "04 · Audiobooks",
  args: { feature: 3 },
};
export const WordsInContext: Story = {
  name: "05 · Words in context",
  args: { feature: 4 },
};
export const YourOwnText: Story = {
  name: "06 · Your own text",
  args: { feature: 5 },
};
