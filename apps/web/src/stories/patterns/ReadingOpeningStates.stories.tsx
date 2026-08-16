import type { CSSProperties } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { ReadingOpeningState } from "../../components/reading/ReadingOpeningState";

const meta = {
  title: "Patterns/Web/Reading Opening States",
  component: ReadingOpeningState,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ReadingOpeningState>;

export default meta;
type Story = StoryObj<typeof meta>;

type OverlayFrameStyle = CSSProperties & {
  "--lumoralingo-titlebar-height": string;
};

const overlayFrameStyle: OverlayFrameStyle = {
  "--lumoralingo-titlebar-height": "40px",
  minHeight: "100dvh",
};

export const FullscreenOpening: Story = {
  args: {
    overlay: false,
  },
};

export const OverlayBelowDesktopTitlebar: Story = {
  args: {
    overlay: true,
  },
  decorators: [
    (StoryComponent) => (
      <div style={overlayFrameStyle}>
        <div
          aria-hidden="true"
          className="fixed inset-x-0 top-0 z-[101] h-10 border-b border-border bg-surface-card"
        />
        <StoryComponent />
      </div>
    ),
  ],
};

export const NarrowViewport: Story = {
  args: {
    overlay: false,
  },
  parameters: {
    viewport: { defaultViewport: "mobile2" },
  },
};
