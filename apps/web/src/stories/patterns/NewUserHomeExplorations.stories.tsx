import type { Meta, StoryObj } from "@storybook/react-vite";
import { useArgs } from "storybook/preview-api";
import { NewUserHomeExplorationsPrototype } from "../prototypes/NewUserHomeExplorations.prototype";
const meta = {
  title: "Prototypes/Desktop/Home New Directions",
  component: NewUserHomeExplorationsPrototype,
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Six independently composed home directions after feedback that the previous feature variants were too similar. Editorial, listening stage, conversation workspace, reading desk, topic discovery, and a short session. Reuses production navigation, controls, and semantic tokens; does not mount the option-1 layout. Samples and interactions are local; audio and conversation are simulations.",
      },
    },
  },
  argTypes: {
    design: { control: "select", options: [0, 1, 2, 3, 4, 5] },
    onDesignChange: { table: { disable: true } },
  },
  render: function Render(args) {
    const [, updateArgs] = useArgs();
    return (
      <NewUserHomeExplorationsPrototype
        key={args.design}
        {...args}
        onDesignChange={(design) => updateArgs({ design })}
      />
    );
  },
} satisfies Meta<typeof NewUserHomeExplorationsPrototype>;
export default meta;
type Story = StoryObj<typeof meta>;
export const FirstEdition: Story = {
  name: "01 · The first edition",
  args: { design: 0 },
};
export const ListeningLounge: Story = {
  name: "02 · The listening lounge",
  args: { design: 1 },
};
export const ConversationRoom: Story = {
  name: "03 · The conversation room",
  args: { design: 2 },
};
export const ReadingDesk: Story = {
  name: "04 · The reading desk",
  args: { design: 3 },
};
export const FollowAThread: Story = {
  name: "05 · Follow a thread",
  args: { design: 4 },
};
export const FewGoodMinutes: Story = {
  name: "06 · A few good minutes",
  args: { design: 5 },
};
