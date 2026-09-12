import type { Meta, StoryObj } from "@storybook/react-vite";
import { useArgs } from "storybook/preview-api";
import { NewUserHomePrototype } from "../prototypes/NewUserHome.prototype";

const meta = {
  title: "Prototypes/Desktop/New User Home",
  component: NewUserHomePrototype,
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Home design explorations. Option 1 now uses optional setup and adapts to available books, podcast subscriptions, and activity; use its Preview user situation selector. Options 2–7 retain earlier first-use explorations. Uses production navigation, controls, and generated theme tokens. All actions and content are local fixtures. The theme toolbar supports Light and Dark.",
      },
    },
  },
  argTypes: {
    variant: { control: "select", options: [1, 2, 3, 4, 5, 6, 7] },
    onVariantChange: { table: { disable: true } },
  },
  render: function Render(args) {
    const [, updateArgs] = useArgs();
    return (
      <NewUserHomePrototype
        key={args.variant}
        {...args}
        onVariantChange={(variant) => updateArgs({ variant })}
      />
    );
  },
} satisfies Meta<typeof NewUserHomePrototype>;

export default meta;
type Story = StoryObj<typeof meta>;
export const OneSmallStart: Story = {
  name: "01 · One small start",
  args: { variant: 1 },
};
export const ChooseYourWay: Story = {
  name: "02 · Choose your way",
  args: { variant: 2 },
};
export const FirstSession: Story = {
  name: "03 · Your first session",
  args: { variant: 3 },
};
export const StarterShelf: Story = {
  name: "04 · The starter shelf",
  args: { variant: 4 },
};
export const FollowCuriosity: Story = {
  name: "05 · Follow your curiosity",
  args: { variant: 5 },
};
export const BringYourOwn: Story = {
  name: "06 · Bring something you love",
  args: { variant: 6 },
};
export const QuietWelcome: Story = {
  name: "07 · A quiet welcome",
  args: { variant: 7 },
};
