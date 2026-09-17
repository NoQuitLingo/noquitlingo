import type { Meta, StoryObj } from "@storybook/react-vite";

import { AppTopNavTabList } from "../../components/layout/AppTopNav";
import type { TopNavTabId } from "../../components/layout/appTopNavConfig";
import { StorySection } from "../storybook-layout";

const meta = {
  title: "Components/Web/App Top Nav",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};

function NavPreview({ activeTab }: { activeTab: TopNavTabId }) {
  return (
    <div className="space-y-6">
      <StorySection
        title="Desktop tabs"
        description="The extracted, container-free navigation tabs without auth, router, or account-menu state."
      >
        <div className="flex min-h-24 items-center justify-center rounded-2xl border border-border bg-surface-desktopCanvas p-6">
          <AppTopNavTabList
            activeTab={activeTab}
            onTabClick={noop}
            variant="desktop"
          />
        </div>
      </StorySection>

      <StorySection title="Mobile tab chrome">
        <div className="mx-auto max-w-sm rounded-[28px] border border-border bg-surface-canvas p-4 shadow-soft">
          <AppTopNavTabList
            activeTab={activeTab}
            onTabClick={noop}
            variant="mobile"
          />
        </div>
      </StorySection>
    </div>
  );
}

export const HomeActive: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6 lg:bg-surface-desktopCanvas">
      <NavPreview activeTab="home" />
    </div>
  ),
};

export const SettingsActiveNarrow: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-4 lg:bg-surface-desktopCanvas">
      <div className="mx-auto max-w-md">
        <NavPreview activeTab="settings" />
      </div>
    </div>
  ),
};
