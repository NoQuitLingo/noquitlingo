import type { Meta, StoryObj } from "@storybook/react-vite";
import { NewUserHomeMobilePrototype } from "../prototypes/NewUserHomeMobile.prototype";

const meta = {
  title: "Prototypes/Mobile/New User Home",
  component: NewUserHomeMobilePrototype,
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Phone design companion to selected desktop option 1. Compact sample, full-width first action, two alternative starts, and persistent bottom navigation. Browser-rendered design preview, not a React Native implementation. All interactions are local; no account changes.",
      },
    },
    viewport: {
      options: {
        compactPhone: {
          name: "Compact phone",
          styles: { width: "320px", height: "740px" },
          type: "mobile",
        },
      },
    },
  },
  globals: { viewport: { value: "noQuitLingoMobileWeb", isRotated: false } },
} satisfies Meta<typeof NewUserHomeMobilePrototype>;
export default meta;
type Story = StoryObj<typeof meta>;
export const OneSmallStart: Story = { name: "01 · One small start" };
export const Dark: Story = {
  name: "01 · One small start · Dark",
  parameters: { theme: "dark" },
};
export const CompactPhone: Story = {
  name: "01 · Compact phone",
  globals: { viewport: { value: "compactPhone", isRotated: false } },
};
