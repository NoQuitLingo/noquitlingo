import type { Meta, StoryObj } from "@storybook/react-vite";
import { useArgs } from "storybook/preview-api";
import { OnboardingGuidesPrototype } from "../prototypes/OnboardingGuides.prototype";
const meta = {
  title: "Prototypes/Desktop/Onboarding Guides",
  component: OnboardingGuidesPrototype,
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Three interpretations of Shopify's brief, dismissible setup guidance: inline checklist, side companion, and focused steps. Two milestones are content available and content opened; books and podcasts are alternative entry paths. Production navigation and tokens, local simulations only. Reference: https://shopify.dev/docs/apps/design/user-experience/onboarding",
      },
    },
  },
  args: { initialInventory: "empty" },
  argTypes: {
    design: { control: "select", options: [0, 1, 2] },
    initialInventory: {
      control: "select",
      options: ["empty", "books", "podcasts", "both"],
    },
    onDesignChange: { table: { disable: true } },
  },
  render: function Render(args) {
    const [, updateArgs] = useArgs();
    return (
      <OnboardingGuidesPrototype
        key={args.design + "-" + args.initialInventory}
        {...args}
        onDesignChange={(design) => updateArgs({ design })}
      />
    );
  },
} satisfies Meta<typeof OnboardingGuidesPrototype>;
export default meta;
type Story = StoryObj<typeof meta>;
export const InlineChecklist: Story = {
  name: "01 · Inline setup guide",
  args: { design: 0 },
};
export const SetupCompanion: Story = {
  name: "02 · Setup companion",
  args: { design: 1 },
};
export const FocusedSteps: Story = {
  name: "03 · Focused steps",
  args: { design: 2 },
};
