import type { Meta, StoryObj } from "@storybook/react-vite";
import { AudiobookExperiencePreview } from "../prototypes/AudiobookExperiencePreview";

const meta = {
  title: "Prototypes/Audiobook Experience/Web",
  component: AudiobookExperiencePreview,
  parameters: {
    layout: "fullscreen",
    theme: "light",
    docs: {
      description: {
        component:
          "Design review only. In-memory fixtures, no media or network operations. Shared production controls and theme tokens; not connected to application routes. Use separate stories to inspect ready, generating, and failed states; there are no developer simulation buttons inside the UI. Chapter metadata is illustrative; cover artwork is a local snapshot from the sample Loyal Books feed. Native counterpart: Prototypes/Audiobook Experience/Mobile.",
      },
    },
  },
} satisfies Meta<typeof AudiobookExperiencePreview>;
export default meta;
type Story = StoryObj<typeof meta>;
export const SubscribeAndListen: Story = {
  args: { initialScreen: "subscribe", initialTranscript: "missing" },
};
export const ListenLight: Story = { name: "Desktop bottom player · Light" };
export const ListenDark: Story = {
  name: "Desktop bottom player · Dark",
  parameters: { theme: "dark" },
};
export const ChapterPicker: Story = { args: { initialSheet: "chapters" } };
export const BookDetails: Story = { args: { initialScreen: "book" } };
export const BookOptions: Story = {
  name: "Subscription on book details",
  args: { initialScreen: "book" },
};
export const TranscriptMissing: Story = {
  args: { initialTranscript: "missing", initialSheet: "chapters" },
};
export const TranscriptGenerating: Story = {
  args: { initialTranscript: "generating", initialSheet: "chapters" },
};
export const TranscriptFailed: Story = {
  args: { initialTranscript: "failed", initialSheet: "chapters" },
};
export const AudioVersionMismatch: Story = {
  name: "Audio changed · normal transcript action",
  args: { initialTranscript: "mismatch", initialSheet: "chapters" },
};
export const PartialDownloads: Story = {
  args: { initialScreen: "downloads", initialDownloadFailure: true },
};
export const ChaptersFromDownloads: Story = {
  args: {
    initialScreen: "downloads",
    initialSheet: "chapters",
    initialDownloadFailure: true,
  },
};
export const OfflineLibrary: Story = {
  args: { initialScreen: "library", offline: true },
};
export const OfflineLibraryDark: Story = {
  ...OfflineLibrary,
  parameters: { theme: "dark" },
};
export const IntensiveLight: Story = { args: { initialScreen: "intensive" } };
export const IntensiveChapters: Story = {
  args: { initialScreen: "intensive", initialSheet: "chapters" },
};
export const IntensiveDark: Story = {
  ...IntensiveLight,
  parameters: { theme: "dark" },
};
export const RemoveDownloads: Story = {
  name: "Remove downloads · Inline confirmation",
  args: { initialScreen: "downloads", initialConfirmation: "remove" },
};
export const UnsubscribeKeepsDownloads: Story = {
  name: "Unsubscribe keeps downloads · Inline confirmation",
  args: { initialScreen: "book", initialConfirmation: "unsubscribe" },
};
