import type { Meta, StoryObj } from "@storybook/react-vite";
import { useI18n } from "@noquitlingo/i18n/react";
import NavSetupGuide from "../../components/nav/NavSetupGuide";

const meta = {
  title: "Patterns/Web/Home Setup Guide",
  component: NavSetupGuide,
  parameters: { layout: "fullscreen" },
  args: {
    storageKey: null,
    hasContent: false,
    hasHistory: false,
    refreshing: false,
    onFindPodcast: () => {},
    onOpenLibrary: () => {},
    onRefresh: () => {},
  },
  decorators: [
    (Story) => {
      const { t } = useI18n();
      return (
        <main className="min-h-screen bg-surface-canvas text-text-primary">
          <div className="mx-auto max-w-6xl px-5 py-8 lg:px-10">
            <h1 className="mb-8 font-sans text-2xl font-semibold">
              {t("navigation:tabs.home")}
            </h1>
            <Story />
          </div>
        </main>
      );
    },
  ],
} satisfies Meta<typeof NavSetupGuide>;
export default meta;
type Story = StoryObj<typeof meta>;
export const NewUser: Story = {};
export const ContentReady: Story = { args: { hasContent: true } };
export const RefreshingBooks: Story = { args: { refreshing: true } };
