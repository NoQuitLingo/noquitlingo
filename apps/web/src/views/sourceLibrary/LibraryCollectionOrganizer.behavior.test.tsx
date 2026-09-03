import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { LocalSourceLibrarySource } from "@lumoralingo/api";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const libraryCollectionAIMocks = vi.hoisted(() => ({
  apply: vi.fn(),
  applyPending: vi.fn(),
  preview: vi.fn(),
  previewPending: vi.fn(),
}));

vi.mock("../../api/libraryCollectionAI", () => ({
  libraryCollectionAI: libraryCollectionAIMocks,
}));

import { ApiError } from "../../api/auth";
import { LibraryCollectionOrganizer } from "./LibraryCollectionOrganizer";

const inventoryFingerprint = "a".repeat(64);
const collectionFingerprint = "b".repeat(64);

const book = {
  item_id: "book-1",
  title: "Designing Data-Intensive Applications",
  author: "Martin Kleppmann",
  language: "en",
  source_format: "epub",
};

const initialSource = (): LocalSourceLibrarySource => ({
  source_db_id: 1,
  source_id: "builtin:reading:local",
  source_type: "reading",
  title: "Local EPUB Library",
  summary: "Local books",
  library_collections: [],
  classification_status: null,
  item_count: 1,
  items: [
    {
      item_db_id: 11,
      item_id: book.item_id,
      title: book.title,
      item_type: "book",
      mode_capabilities: { reading: "native" },
    },
  ],
});

const appliedResponse = {
  schema_version: "1.0",
  source_id: "builtin:reading:local",
  inventory_fingerprint: inventoryFingerprint,
  collections: [
    {
      collection_db_id: 91,
      collection_key: "intent:scheme:1",
      title: "Technology",
      summary: "Software and systems",
      item_count: 1,
      origin: "intent_llm",
      pinned_home: false,
      home_sort_order: null,
      match_rules: { item_ids: [book.item_id] },
    },
  ],
  unclassified_item_count: 0,
  classification_status: {
    status: "completed",
    pending_item_count: 0,
    model: "configured-model",
    last_error: null,
    updated_at: "2026-08-06T00:00:00Z",
  },
};

const renderOrganizer = (
  source: LocalSourceLibrarySource,
  onApplied = vi.fn(),
) => {
  render(
    <MemoryRouter>
      <LibraryCollectionOrganizer source={source} onApplied={onApplied} />
    </MemoryRouter>,
  );
  return onApplied;
};

describe("LibraryCollectionOrganizer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("previews and applies an initial organization only after user actions", async () => {
    const user = userEvent.setup();
    const onApplied = renderOrganizer(initialSource());
    libraryCollectionAIMocks.preview.mockResolvedValue({
      schema_version: "1.0",
      source_id: "builtin:reading:local",
      instruction: "Group by topic",
      inventory_fingerprint: inventoryFingerprint,
      model: "configured-model",
      quality: {
        status: "verified",
        checked_item_count: 1,
        fallback_item_count: 0,
        fallback_item_ids: [],
        warnings: [],
      },
      collections: [
        {
          candidate_key: "candidate:technology",
          title: "Technology",
          summary: "Software and systems",
          item_ids: [book.item_id],
          item_count: 1,
          items: [book],
        },
      ],
      unclassified_items: [],
    });
    libraryCollectionAIMocks.apply.mockResolvedValue(appliedResponse);

    expect(libraryCollectionAIMocks.preview).not.toHaveBeenCalled();
    const aiTrigger = screen.getByRole("button", { name: "Organize with AI" });
    expect(aiTrigger).not.toHaveTextContent(/\S/);
    expect(aiTrigger.querySelector(".animate-ai-icon-sheen")).not.toBeNull();
    await user.click(aiTrigger);
    await user.type(
      screen.getByLabelText("How should this shelf be organized?"),
      "Group by topic",
    );
    await user.click(
      screen.getByRole("button", { name: "Preview organization" }),
    );

    expect(
      await screen.findByText("Second-pass check completed"),
    ).toBeVisible();
    expect(screen.getByText("Technology")).toBeVisible();
    expect(libraryCollectionAIMocks.preview).toHaveBeenCalledWith(
      {
        source_id: "builtin:reading:local",
        instruction: "Group by topic",
      },
      expect.any(AbortSignal),
    );

    await user.click(screen.getByRole("button", { name: "Apply collections" }));

    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(libraryCollectionAIMocks.apply).toHaveBeenCalledWith(
      {
        source_id: "builtin:reading:local",
        instruction: "Group by topic",
        inventory_fingerprint: inventoryFingerprint,
        collections: [
          {
            title: "Technology",
            summary: "Software and systems",
            item_ids: [book.item_id],
          },
        ],
      },
      expect.any(AbortSignal),
    );
    expect(onApplied).toHaveBeenCalledWith(
      "1 collection applied. 0 books remain in Unclassified.",
    );
  });

  it("surfaces degraded verification and fallback information", async () => {
    const user = userEvent.setup();
    renderOrganizer(initialSource());
    libraryCollectionAIMocks.preview.mockResolvedValue({
      schema_version: "1.0",
      source_id: "builtin:reading:local",
      instruction: "Group by topic",
      inventory_fingerprint: inventoryFingerprint,
      quality: {
        status: "degraded",
        checked_item_count: 1,
        fallback_item_count: 1,
        fallback_item_ids: [book.item_id],
        warnings: [
          "1 book had inconsistent AI assignments; disputed memberships were left unclassified.",
        ],
      },
      collections: [
        {
          candidate_key: "candidate:technology",
          title: "Technology",
          summary: "Software and systems",
          item_ids: [],
          item_count: 0,
          items: [],
        },
      ],
      unclassified_items: [book],
    });

    await user.click(screen.getByRole("button", { name: "Organize with AI" }));
    await user.click(
      screen.getByRole("button", {
        name: "Group by topic, and keep books from the same series together.",
      }),
    );
    await user.click(
      screen.getByRole("button", { name: "Preview organization" }),
    );

    expect(
      await screen.findByText("Review these suggestions carefully"),
    ).toBeVisible();
    expect(
      screen.getByText("Some assignments could not be independently verified."),
    ).toBeVisible();
    expect(
      screen.queryByText(
        "1 book had inconsistent AI assignments; disputed memberships were left unclassified.",
      ),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Unclassified")).toBeVisible();
  });

  it("requires a fresh preview when applying a stale result", async () => {
    const user = userEvent.setup();
    const onApplied = renderOrganizer(initialSource());
    libraryCollectionAIMocks.preview.mockResolvedValue({
      schema_version: "1.0",
      source_id: "builtin:reading:local",
      instruction: "Group by topic",
      inventory_fingerprint: inventoryFingerprint,
      quality: {
        status: "verified",
        checked_item_count: 1,
        fallback_item_count: 0,
        fallback_item_ids: [],
        warnings: [],
      },
      collections: [
        {
          candidate_key: "candidate:technology",
          title: "Technology",
          summary: "Software and systems",
          item_ids: [book.item_id],
          item_count: 1,
          items: [book],
        },
      ],
      unclassified_items: [],
    });
    libraryCollectionAIMocks.apply.mockRejectedValue(
      new ApiError(409, "Conflict"),
    );

    await user.click(screen.getByRole("button", { name: "Organize with AI" }));
    await user.type(
      screen.getByLabelText("How should this shelf be organized?"),
      "Group by topic",
    );
    await user.click(
      screen.getByRole("button", { name: "Preview organization" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Apply collections" }),
    );

    expect(
      await screen.findByText(
        "Your shelf changed while this preview was open. Create a new preview, then try again.",
      ),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Preview organization" }),
    ).toBeVisible();
    expect(onApplied).not.toHaveBeenCalled();
  });

  it("previews and applies pending books only after manual review", async () => {
    const user = userEvent.setup();
    const source: LocalSourceLibrarySource = {
      ...initialSource(),
      item_count: 2,
      classification_status: {
        status: "awaiting_manual",
        pending_item_count: 1,
        model: "configured-model",
      },
      library_collections: [
        {
          collection_db_id: 91,
          collection_key: "intent:science-fiction",
          title: "Science Fiction",
          summary: "Speculative novels",
          item_count: 1,
          origin: "intent_llm",
          pinned_home: false,
          home_sort_order: null,
          match_rules: { item_ids: ["old-book"] },
        },
        {
          collection_db_id: 92,
          collection_key: "system:unclassified",
          title: "Unclassified",
          summary: "Books awaiting review",
          item_count: 1,
          origin: "system",
          pinned_home: false,
          home_sort_order: null,
          match_rules: { item_ids: ["new-book"] },
        },
      ],
    };
    const pendingBook = {
      item_id: "new-book",
      title: "The Left Hand of Darkness",
      author: "Ursula K. Le Guin",
      language: "en",
      source_format: "epub",
    };
    const onApplied = renderOrganizer(source);
    libraryCollectionAIMocks.previewPending.mockResolvedValue({
      schema_version: "1.0",
      source_id: "builtin:reading:local",
      instruction: "Group by genre",
      inventory_fingerprint: inventoryFingerprint,
      collection_fingerprint: collectionFingerprint,
      model: "configured-model",
      quality: {
        status: "verified",
        checked_item_count: 1,
        fallback_item_count: 0,
        fallback_item_ids: [],
        warnings: [],
      },
      pending_item_count: 1,
      existing_collections: [
        {
          collection_key: "intent:science-fiction",
          title: "Science Fiction",
          summary: "Speculative novels",
          item_ids: [pendingBook.item_id],
          item_count: 1,
          items: [pendingBook],
        },
      ],
      proposed_collections: [],
      unclassified_items: [],
    });
    libraryCollectionAIMocks.applyPending.mockResolvedValue(appliedResponse);

    expect(libraryCollectionAIMocks.previewPending).not.toHaveBeenCalled();
    const aiTrigger = screen.getByRole("button", { name: "Review 1 new" });
    expect(aiTrigger).not.toHaveTextContent(/\S/);
    await user.click(aiTrigger);

    expect(await screen.findByText("Join existing collection")).toBeVisible();
    expect(screen.getByText("Science Fiction")).toBeVisible();
    expect(libraryCollectionAIMocks.previewPending).toHaveBeenCalledWith(
      { source_id: "builtin:reading:local" },
      expect.any(AbortSignal),
    );

    await user.click(screen.getByRole("button", { name: "Apply decisions" }));

    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(libraryCollectionAIMocks.applyPending).toHaveBeenCalledWith(
      {
        source_id: "builtin:reading:local",
        inventory_fingerprint: inventoryFingerprint,
        collection_fingerprint: collectionFingerprint,
        pending_item_ids: [pendingBook.item_id],
        existing_assignments: [
          {
            collection_key: "intent:science-fiction",
            item_ids: [pendingBook.item_id],
          },
        ],
        proposed_collections: [],
      },
      expect.any(AbortSignal),
    );
    expect(onApplied).toHaveBeenCalledWith(
      "1 new book reviewed. 0 books remain in Unclassified.",
    );
  });
});
