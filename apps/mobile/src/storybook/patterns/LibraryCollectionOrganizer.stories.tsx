import { useEffect, useState } from "react";
import { View } from "react-native";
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
  disabledHint: "AI organization supports up to 200 books per preview.",
  label: "Organize with AI",
};

function OrganizerFixture({
  openState,
  settledState,
  state: initialState,
  trigger = organizeTrigger,
}: {
  openState?: LibraryCollectionOrganizerSurfaceState;
  settledState?: LibraryCollectionOrganizerSurfaceState;
  state: LibraryCollectionOrganizerSurfaceState;
  trigger?: LibraryCollectionOrganizerTrigger;
}) {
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
        trigger={trigger}
        state={state}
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
