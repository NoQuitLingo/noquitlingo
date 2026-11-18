import { useEffect, useState } from "react";
import { View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  libraryCollectionOrganizerTitle,
  MAX_AI_PREVIEW_BOOKS,
} from "@lumoralingo/shared";
import type {
  LibraryCollectionAIBook,
  LibraryCollectionAIPendingPreviewResponse,
  LibraryCollectionAIPreviewResponse,
} from "@lumoralingo/api";

import {
  LibraryCollectionOrganizerSurface,
  type LibraryCollectionOrganizerSurfaceState,
  type LibraryCollectionOrganizerTrigger,
} from "../../features/sources/screens/LibraryCollectionOrganizerSurface";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

const meta = {
  title: "Patterns/Mobile/Library Collection Organizer",
};

export default meta;

const books: Record<string, LibraryCollectionAIBook> = {
  systems: {
    item_id: "book-systems",
    title: "Designing Data-Intensive Applications",
    author: "Martin Kleppmann",
    language: "en",
    source_format: "epub",
  },
  architecture: {
    item_id: "book-architecture",
    title:
      "Software Architecture: The Hard Parts and the Trade-offs Behind Every Decision",
    author: "Neal Ford",
    language: "en",
    source_format: "pdf",
  },
  listening: {
    item_id: "book-listening",
    title: "Listening for Meaning in Fast, Connected Speech",
    author: "Maya Chen",
    language: "en",
    source_format: "epub",
  },
  grammar: {
    item_id: "book-grammar",
    title: "Practical English Usage",
    author: "Michael Swan",
    language: "en",
    source_format: "epub",
  },
  fiction: {
    item_id: "book-fiction",
    title: "The Left Hand of Darkness",
    author: "Ursula K. Le Guin",
    language: "en",
    source_format: "epub",
  },
  uncertain: {
    item_id: "book-uncertain",
    title: "Collected Notes Without a Reliable Subject Label",
    language: "en",
    source_format: "txt",
  },
};

const verifiedPreview: LibraryCollectionAIPreviewResponse = {
  schema_version: "1.0",
  source_id: "builtin:reading:local",
  instruction: "Group by topic and keep related series together.",
  inventory_fingerprint: "storybook-inventory-v1",
  model: "fixture-model",
  quality: {
    status: "verified",
    checked_item_count: 6,
    fallback_item_count: 0,
    fallback_item_ids: [],
    warnings: [],
  },
  collections: [
    {
      candidate_key: "candidate:systems",
      title:
        "Software Systems, Architecture, and Long-Running Technical References",
      summary: "Engineering systems, architecture, and operational trade-offs.",
      item_ids: [books.systems.item_id, books.architecture.item_id],
      item_count: 2,
      items: [books.systems, books.architecture],
    },
    {
      candidate_key: "candidate:language",
      title: "English Listening and Reference",
      summary: "Listening practice and language reference material.",
      item_ids: [books.listening.item_id, books.grammar.item_id],
      item_count: 2,
      items: [books.listening, books.grammar],
    },
    {
      candidate_key: "candidate:fiction",
      title: "Literary and Speculative Fiction",
      summary: "Novels organized separately from study material.",
      item_ids: [books.fiction.item_id],
      item_count: 1,
      items: [books.fiction],
    },
  ],
  unclassified_items: [books.uncertain],
};

const degradedPreview: LibraryCollectionAIPreviewResponse = {
  ...verifiedPreview,
  quality: {
    status: "degraded",
    checked_item_count: 6,
    fallback_item_count: 1,
    fallback_item_ids: [books.uncertain.item_id],
    warnings: [
      "One book had inconsistent AI assignments; disputed memberships were left unclassified.",
      "Review the long collection title before applying this structure.",
    ],
  },
};

const pendingPreview: LibraryCollectionAIPendingPreviewResponse = {
  schema_version: "1.0",
  source_id: "builtin:reading:local",
  instruction: "Group by topic and keep related series together.",
  inventory_fingerprint: "storybook-inventory-v2",
  collection_fingerprint: "storybook-collections-v1",
  pending_item_count: 3,
  model: "fixture-model",
  quality: {
    status: "verified",
    checked_item_count: 3,
    fallback_item_count: 1,
    fallback_item_ids: [books.uncertain.item_id],
    warnings: [],
  },
  existing_collections: [
    {
      collection_key: "intent:systems",
      title: "Software Systems",
      summary: "Existing technical collection.",
      item_ids: [books.architecture.item_id],
      item_count: 1,
      items: [books.architecture],
    },
  ],
  proposed_collections: [
    {
      candidate_key: "candidate:language-reference",
      title: "Listening and Language Reference",
      summary: "A new collection for focused English study.",
      item_ids: [books.listening.item_id],
      item_count: 1,
      items: [books.listening],
    },
  ],
  unclassified_items: [books.uncertain],
};

const APPLYING_STORY_SETTLE_MS = 6_000;

const organizeTrigger: LibraryCollectionOrganizerTrigger = {
  disabled: false,
  label: "Organize with AI",
};
const reorganizeTrigger: LibraryCollectionOrganizerTrigger = {
  disabled: false,
  label: "Reorganize with AI",
};
const pendingTrigger: LibraryCollectionOrganizerTrigger = {
  disabled: false,
  label: "Review 3 new",
};
const disabledTrigger: LibraryCollectionOrganizerTrigger = {
  disabled: true,
  disabledHint: `AI organization supports up to ${MAX_AI_PREVIEW_BOOKS} items per preview.`,
  label: "Organize with AI",
};

function OrganizerFixture({
  openState,
  settledState,
  state: initialState,
  trigger = organizeTrigger,
  sourceType = "reading",
}: {
  openState?: LibraryCollectionOrganizerSurfaceState;
  settledState?: LibraryCollectionOrganizerSurfaceState;
  state: LibraryCollectionOrganizerSurfaceState;
  trigger?: LibraryCollectionOrganizerTrigger;
  sourceType?: string;
}) {
  const { t } = useI18n();
  const themedStyles = useThemedStyles(styles);
  const [state, setState] = useState(initialState);
  const fallbackOpenState: LibraryCollectionOrganizerSurfaceState =
    initialState.phase === "closed"
      ? {
          phase: "prompt",
          title: "Organize books with AI",
          instruction: "",
          error: null,
          previewDisabled: true,
        }
      : initialState;
  const nextOpenState = openState ?? fallbackOpenState;
  const noop = () => {};

  useEffect(() => {
    if (state.phase !== "applying" || !settledState) return;
    const timeout = setTimeout(
      () => setState(settledState),
      APPLYING_STORY_SETTLE_MS,
    );
    return () => clearTimeout(timeout);
  }, [settledState, state.phase]);

  return (
    <View
      testID="library-collection-organizer-story-frame"
      style={themedStyles.frame}
    >
      <LibraryCollectionOrganizerSurface
        sourceType={sourceType}
        trigger={trigger}
        state={
          state.phase === "closed"
            ? state
            : {
                ...state,
                title: libraryCollectionOrganizerTitle(
                  sourceType,
                  state.phase.startsWith("pending")
                    ? "pending"
                    : trigger === reorganizeTrigger
                      ? "reorganize"
                      : "initial",
                  t,
                ),
              }
        }
        actions={{
          applyInitialPreview: noop,
          applyPendingPreview: noop,
          changeInstruction: (instruction) =>
            setState((current) =>
              current.phase === "prompt"
                ? {
                    ...current,
                    instruction,
                    previewDisabled: instruction.trim().length === 0,
                  }
                : current,
            ),
          close: () => setState({ phase: "closed" }),
          editInstruction: () =>
            setState((current) => {
              if (current.phase !== "initial-preview") return current;
              const instruction = current.preview.instruction;
              return {
                phase: "prompt",
                title: current.title,
                instruction,
                error: null,
                previewDisabled: instruction.trim().length === 0,
              };
            }),
          open: () => setState(nextOpenState),
          openSettings: () => setState({ phase: "closed" }),
          previewInitial: () =>
            setState((current) =>
              current.phase === "prompt"
                ? { phase: "loading", title: current.title }
                : current,
            ),
          retryPendingPreview: () =>
            setState((current) =>
              current.phase === "pending-error"
                ? { phase: "loading", title: current.title }
                : current,
            ),
        }}
      />
    </View>
  );
}

export const InitialTrigger = {
  render: () => <OrganizerFixture state={{ phase: "closed" }} />,
};

export const InitialPrompt = {
  render: () => (
    <OrganizerFixture
      state={{
        phase: "prompt",
        title: "Organize books with AI",
        instruction: "",
        error: null,
        previewDisabled: true,
      }}
    />
  ),
};

export const ReorganizeTrigger = {
  render: () => (
    <OrganizerFixture
      openState={{
        phase: "prompt",
        title: "Reorganize books with AI",
        instruction: "",
        error: null,
        previewDisabled: true,
      }}
      trigger={reorganizeTrigger}
      state={{ phase: "closed" }}
    />
  ),
};

export const PendingBooksTrigger = {
  render: () => (
    <OrganizerFixture
      openState={{ phase: "loading", title: "Review new books" }}
      trigger={pendingTrigger}
      state={{ phase: "closed" }}
    />
  ),
};

export const LoadingSuggestions = {
  render: () => (
    <OrganizerFixture
      state={{ phase: "loading", title: "Organize books with AI" }}
    />
  ),
};

export const ApplyingCollections = {
  render: () => (
    <OrganizerFixture
      state={{ phase: "applying", title: "Organize books with AI" }}
      settledState={{
        phase: "initial-preview",
        title: "Organize books with AI",
        preview: verifiedPreview,
      }}
    />
  ),
};

export const VerifiedInitialPreview = {
  render: () => (
    <OrganizerFixture
      state={{
        phase: "initial-preview",
        title: "Organize books with AI",
        preview: verifiedPreview,
      }}
    />
  ),
};

export const DegradedInitialPreview = {
  render: () => (
    <OrganizerFixture
      state={{
        phase: "initial-preview",
        title: "Reorganize books with AI",
        preview: degradedPreview,
      }}
      trigger={reorganizeTrigger}
    />
  ),
};

export const PendingBooksPreview = {
  render: () => (
    <OrganizerFixture
      state={{
        phase: "pending-preview",
        title: "Review new books",
        preview: pendingPreview,
      }}
      trigger={pendingTrigger}
    />
  ),
};

export const InitialRequestError = {
  render: () => (
    <OrganizerFixture
      state={{
        phase: "prompt",
        title: "Organize books with AI",
        instruction: "Group by topic",
        error: {
          message:
            "The AI organization request failed before a preview was created.",
          openSettings: false,
        },
        previewDisabled: false,
      }}
    />
  ),
};

export const PendingRequestError = {
  render: () => (
    <OrganizerFixture
      state={{
        phase: "pending-error",
        title: "Review new books",
        error: {
          message:
            "The new-book preview could not be created. No collection memberships changed.",
          openSettings: false,
        },
      }}
      trigger={pendingTrigger}
    />
  ),
};

export const ProviderUnavailable = {
  render: () => (
    <OrganizerFixture
      state={{
        phase: "prompt",
        title: "Organize books with AI",
        instruction: "Group by topic",
        error: {
          message:
            "AI organization isn't available right now. Check AI settings, then try again.",
          openSettings: true,
        },
        previewDisabled: false,
      }}
    />
  ),
};

export const ShelfOverPreviewLimit = {
  render: () => (
    <OrganizerFixture trigger={disabledTrigger} state={{ phase: "closed" }} />
  ),
};

function sourcePreview(
  sourceType: "visual-reading" | "audiobook",
): LibraryCollectionAIPreviewResponse {
  const comic = sourceType === "visual-reading";
  const entry: LibraryCollectionAIBook = comic
    ? {
        item_id: "comic-1",
        title: "Star Voyagers — Issue 3",
        author: "Avery Lee",
        series: "Star Voyagers",
        volume: "1",
        number: "3",
        source_format: "cbz",
      }
    : {
        item_id: "audio-1",
        title: "Across the Quiet Ocean",
        author: "Morgan Reed",
        narrator: "Sam Rivera",
      };
  return {
    ...verifiedPreview,
    source_id: `builtin:${sourceType}:local`,
    instruction: comic
      ? "Group comics by series and genre"
      : "Group audiobooks by author and topic",
    quality: {
      status: "verified",
      checked_item_count: 2,
      fallback_item_count: 0,
      fallback_item_ids: [],
      warnings: [],
    },
    collections: [
      {
        candidate_key: "candidate:1",
        title: comic ? "Star Voyagers" : "Travel and Adventure",
        summary: comic
          ? "Issues from the Star Voyagers series."
          : "Narrated journeys and exploration.",
        item_ids: [entry.item_id],
        item_count: 1,
        items: [entry],
      },
    ],
    unclassified_items: [
      { item_id: "unknown", title: "Untitled — limited metadata" },
    ],
  };
}

function sourceStory(
  sourceType: "visual-reading" | "audiobook",
  phase: "prompt" | "initial-preview" | "pending-preview",
) {
  const preview = sourcePreview(sourceType);
  const state: LibraryCollectionOrganizerSurfaceState =
    phase === "prompt"
      ? {
          phase,
          title: "",
          instruction: "",
          error: null,
          previewDisabled: true,
        }
      : phase === "initial-preview"
        ? { phase, title: "", preview }
        : {
            phase,
            title: "",
            preview: {
              ...pendingPreview,
              source_id: preview.source_id,
              instruction: preview.instruction,
              pending_item_count: 2,
              quality: preview.quality,
              existing_collections: (preview.collections ?? []).map((row) => ({
                ...row,
                collection_key: "intent:1",
              })),
              proposed_collections: [],
              unclassified_items: preview.unclassified_items,
            },
          };
  return (
    <OrganizerFixture
      sourceType={sourceType}
      state={state}
      trigger={
        phase === "pending-preview"
          ? { ...pendingTrigger, label: "Review 2 new" }
          : organizeTrigger
      }
    />
  );
}

export const ComicsPrompt = {
  render: () => sourceStory("visual-reading", "prompt"),
  parameters: { theme: "light" },
};
export const ComicsPreview = {
  render: () => sourceStory("visual-reading", "initial-preview"),
  parameters: { theme: "light" },
};
export const ComicsNewItems = {
  render: () => sourceStory("visual-reading", "pending-preview"),
  parameters: { theme: "light" },
};
export const AudioPrompt = {
  render: () => sourceStory("audiobook", "prompt"),
  parameters: { theme: "light" },
};
export const AudioPreview = {
  render: () => sourceStory("audiobook", "initial-preview"),
  parameters: { theme: "light" },
};
export const AudioNewItems = {
  render: () => sourceStory("audiobook", "pending-preview"),
  parameters: { theme: "light" },
};
export const ComicsPromptDark = {
  ...ComicsPrompt,
  parameters: { theme: "dark" },
};
export const ComicsPreviewDark = {
  ...ComicsPreview,
  parameters: { theme: "dark" },
};
export const ComicsNewItemsDark = {
  ...ComicsNewItems,
  parameters: { theme: "dark" },
};
export const AudioPromptDark = {
  ...AudioPrompt,
  parameters: { theme: "dark" },
};
export const AudioPreviewDark = {
  ...AudioPreview,
  parameters: { theme: "dark" },
};
export const AudioNewItemsDark = {
  ...AudioNewItems,
  parameters: { theme: "dark" },
};

const styles = createThemedStyles(({ colors }) => ({
  frame: {
    alignItems: "flex-end",
    backgroundColor: colors.surface.canvas,
    flex: 1,
    minHeight: 700,
    paddingBottom: 20,
    paddingHorizontal: 20,
    paddingTop: 72,
  },
}));
