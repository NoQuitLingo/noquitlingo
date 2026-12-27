import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { AudiobookTranscriptChoicesModel } from "@noquitlingo/shared";
import { AudiobookTranscriptPicker } from "../../components/audiobook/AudiobookTranscriptPicker";
import { useStoryPortalTheme } from "../useStoryPortalTheme";

type PickerData = AudiobookTranscriptChoicesModel["data"];
type TranscriptPage = NonNullable<PickerData["page"]>;
type Scenario =
  "first" | "last" | "empty" | "loading" | "saving" | "loadError" | "conflict";

const firstPage: TranscriptPage = {
  book_id: "storybook-secret-garden",
  track_id: "chapter-01",
  source_revision: "storybook-edition-1",
  selected_publication_id: "publication-selected",
  default_publication_id: "publication-imported",
  items: [
    {
      publication_id: "publication-recent",
      transcript_revision: "text-3",
      language: "en",
      segment_count: 248,
      created_at: "2026-09-12T12:00:00Z",
    },
    {
      publication_id: "publication-selected",
      transcript_revision: "text-2",
      language: "en",
      segment_count: 236,
      created_at: "2026-09-10T12:00:00Z",
    },
    {
      publication_id: "publication-imported",
      transcript_revision: "text-1",
      language: "en",
      segment_count: 224,
      created_at: "2026-09-08T12:00:00Z",
    },
  ],
  next_cursor: "publication-imported",
};
const lastPage: TranscriptPage = {
  ...firstPage,
  items: [
    {
      publication_id: "publication-earliest",
      transcript_revision: "text-0",
      language: "en",
      segment_count: 212,
      created_at: "2026-09-06T12:00:00Z",
    },
  ],
  next_cursor: null,
};

function createData(
  scenario: Scenario,
  selectedPublicationId = firstPage.selected_publication_id,
): PickerData {
  const error =
    scenario === "loadError"
      ? "load"
      : scenario === "conflict"
        ? "conflict"
        : null;
  const page =
    scenario === "loading" || scenario === "loadError"
      ? null
      : scenario === "empty"
        ? {
            ...firstPage,
            items: [],
            selected_publication_id: null,
            default_publication_id: null,
            next_cursor: null,
          }
        : {
            ...(scenario === "last" ? lastPage : firstPage),
            selected_publication_id: selectedPublicationId,
          };
  return {
    available: true,
    open: true,
    loading: scenario === "loading",
    saving: scenario === "saving",
    error,
    page,
    canBack: scenario === "last",
    canNext: Boolean(page?.next_cursor && !error),
  };
}

function canInteract(data: PickerData) {
  return data.open && !data.loading && !data.saving && !data.error;
}

function usePickerFixture(scenario: Scenario): AudiobookTranscriptChoicesModel {
  const [state, setState] = useState({
    phase: scenario,
    open: true,
    selectedPublicationId: firstPage.selected_publication_id,
  });
  const data: PickerData = {
    ...createData(state.phase, state.selectedPublicationId),
    open: state.open,
  };
  const move = (destination: "first" | "last") => {
    const allowed = destination === "last" ? data.canNext : data.canBack;
    if (canInteract(data) && allowed) {
      setState((current) => ({ ...current, phase: destination }));
    }
  };
  return {
    data,
    actions: {
      // Reopen replays the scenario while preserving an explicit local choice.
      open: () =>
        setState((current) =>
          current.open ? current : { ...current, phase: scenario, open: true },
        ),
      close: () => setState((current) => ({ ...current, open: false })),
      // Retry refreshes the list; it never replays a selection or writes data.
      retry: () => {
        if (data.open && data.error) {
          setState((current) => ({ ...current, phase: "first" }));
        }
      },
      next: () => move("last"),
      back: () => move("first"),
      choose: async (publicationId) => {
        if (
          canInteract(data) &&
          data.page?.items.some((item) => item.publication_id === publicationId)
        ) {
          setState((current) => ({
            ...current,
            open: false,
            selectedPublicationId: publicationId,
          }));
        }
      },
    },
  };
}

function PickerPreview({ scenario }: { scenario: Scenario }) {
  const model = usePickerFixture(scenario);
  useStoryPortalTheme();
  return (
    <div className="p-6">
      <AudiobookTranscriptPicker model={model} />
    </div>
  );
}

const meta = {
  title: "Patterns/Web/Audiobook Transcript Picker",
  parameters: {
    layout: "fullscreen",
    docs: {
      story: { inline: false, height: "680px" },
      description: {
        component:
          "Each picker starts open. Close (or Escape), then use Choose transcript to replay its starting state. Loading and saving stay pending until closed. Try again restores a local list; choosing closes the dialog and retains that choice when reopened. Back and Next traverse two local pages. No API or playback services are mounted.",
      },
    },
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const SelectedFirstPageLight = {
  parameters: { theme: "light" },
  render: () => <PickerPreview key="first-light" scenario="first" />,
} satisfies Story;
export const SelectedFirstPageDark = {
  parameters: { theme: "dark" },
  render: () => <PickerPreview key="first-dark" scenario="first" />,
} satisfies Story;
export const LastPageLight = {
  parameters: { theme: "light" },
  render: () => <PickerPreview key="last-light" scenario="last" />,
} satisfies Story;
export const LastPageDark = {
  parameters: { theme: "dark" },
  render: () => <PickerPreview key="last-dark" scenario="last" />,
} satisfies Story;
export const EmptyLight = {
  parameters: { theme: "light" },
  render: () => <PickerPreview key="empty-light" scenario="empty" />,
} satisfies Story;
export const EmptyDark = {
  parameters: { theme: "dark" },
  render: () => <PickerPreview key="empty-dark" scenario="empty" />,
} satisfies Story;
export const InitialLoadingLight = {
  parameters: { theme: "light" },
  render: () => <PickerPreview key="loading-light" scenario="loading" />,
} satisfies Story;
export const InitialLoadingDark = {
  parameters: { theme: "dark" },
  render: () => <PickerPreview key="loading-dark" scenario="loading" />,
} satisfies Story;
export const SavingWithRowsLight = {
  parameters: { theme: "light" },
  render: () => <PickerPreview key="saving-light" scenario="saving" />,
} satisfies Story;
export const SavingWithRowsDark = {
  parameters: { theme: "dark" },
  render: () => <PickerPreview key="saving-dark" scenario="saving" />,
} satisfies Story;
export const LoadErrorLight = {
  parameters: { theme: "light" },
  render: () => <PickerPreview key="loadError-light" scenario="loadError" />,
} satisfies Story;
export const LoadErrorDark = {
  parameters: { theme: "dark" },
  render: () => <PickerPreview key="loadError-dark" scenario="loadError" />,
} satisfies Story;
export const SaveConflictWithRowsLight = {
  parameters: { theme: "light" },
  render: () => <PickerPreview key="conflict-light" scenario="conflict" />,
} satisfies Story;
export const SaveConflictWithRowsDark = {
  parameters: { theme: "dark" },
  render: () => <PickerPreview key="conflict-dark" scenario="conflict" />,
} satisfies Story;
