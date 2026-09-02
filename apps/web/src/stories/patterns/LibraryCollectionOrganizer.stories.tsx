import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type {
  LibraryCollectionAIBook,
  LibraryCollectionAIPendingPreviewResponse,
  LibraryCollectionAIPreviewResponse,
} from "../../api/libraryCollectionAI";

import {
  LibraryCollectionOrganizerSurface,
  type LibraryCollectionOrganizerSurfaceState,
  type LibraryCollectionOrganizerTrigger,
} from "../../views/sourceLibrary/LibraryCollectionOrganizerSurface";

const meta = {
  title: "Patterns/Web/Library Collection Organizer",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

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
  state,
  trigger = organizeTrigger,
}: {
  state: LibraryCollectionOrganizerSurfaceState;
  trigger?: LibraryCollectionOrganizerTrigger;
}) {
  const [instruction, setInstruction] = useState(
    state.phase === "prompt" ? state.instruction : "",
  );
  const effectiveState: LibraryCollectionOrganizerSurfaceState =
    state.phase === "prompt" ? { ...state, instruction } : state;
  const noop = () => {};

  return (
    <div className="flex min-h-[720px] items-start justify-end bg-surface-canvas p-6">
      <LibraryCollectionOrganizerSurface
        trigger={trigger}
        state={effectiveState}
        actions={{
          applyInitialPreview: noop,
          applyPendingPreview: noop,
          changeInstruction: setInstruction,
          close: noop,
          editInstruction: noop,
          open: noop,
          openSettings: noop,
          previewInitial: noop,
          retryPendingPreview: noop,
        }}
      />
    </div>
  );
}

export const InitialTrigger: Story = {
  render: () => <OrganizerFixture state={{ phase: "closed" }} />,
};

export const InitialPrompt: Story = {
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

export const ReorganizeTrigger: Story = {
  render: () => (
    <OrganizerFixture trigger={reorganizeTrigger} state={{ phase: "closed" }} />
  ),
};

export const PendingBooksTrigger: Story = {
  render: () => (
    <OrganizerFixture trigger={pendingTrigger} state={{ phase: "closed" }} />
  ),
};

export const LoadingSuggestions: Story = {
  render: () => (
    <OrganizerFixture
      state={{ phase: "loading", title: "Organize books with AI" }}
    />
  ),
};

export const ApplyingCollections: Story = {
  render: () => (
    <OrganizerFixture
      state={{ phase: "applying", title: "Organize books with AI" }}
    />
  ),
};

export const VerifiedInitialPreview: Story = {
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

export const DegradedInitialPreview: Story = {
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

export const PendingBooksPreview: Story = {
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

export const InitialRequestError: Story = {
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

export const PendingRequestError: Story = {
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

export const ProviderUnavailable: Story = {
  render: () => (
    <OrganizerFixture
      state={{
        phase: "prompt",
        title: "Organize books with AI",
        instruction: "Group by topic",
        error: {
          message:
            "AI organization isn't available right now. Check the AI service settings, then try again.",
          openSettings: true,
        },
        previewDisabled: false,
      }}
    />
  ),
};

export const ShelfOverPreviewLimit: Story = {
  render: () => (
    <OrganizerFixture trigger={disabledTrigger} state={{ phase: "closed" }} />
  ),
};
