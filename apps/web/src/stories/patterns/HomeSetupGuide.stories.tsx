import type { Meta, StoryObj } from "@storybook/react-vite";
import HomeOnboarding from "../../features/desktop-onboarding/DesktopOnboarding";
import { EmptyHome } from "../../features/desktop-onboarding/DesktopOnboardingArt";

const meta = {
  title: "Patterns/Web/Home Setup Guide",
  component: HomeOnboarding,
  parameters: { layout: "fullscreen" },
  args: {
    step: "welcome",
    hasBook: false,
    hasPodcast: false,
    onStep: () => {},
    onFinish: () => {},
  },
} satisfies Meta<typeof HomeOnboarding>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NewUser: Story = {};
export const EmptyLibrary: Story = {
  render: () => (
    <main className="flex min-h-screen items-center bg-surface-canvas px-5 py-8 text-text-primary">
      <EmptyHome onOpenGuide={() => {}} />
    </main>
  ),
};
