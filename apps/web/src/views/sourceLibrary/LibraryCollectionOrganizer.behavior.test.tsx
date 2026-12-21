import { act, render, screen, waitFor } from "@testing-library/react";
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

vi.mock("../../hooks/useAiPermissions", () => ({
  useAiFeaturePermission: () => ({
    canUse: () => true,
    request: async () => true,
  }),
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

  it.each([
    [
      "visual-reading",
      "Comics",
      "Group comics by series and genre, keeping issues of the same series together.",
    ],
    [
      "audiobook",
      "Audio",
      "Group audiobooks by author and topic, keeping related titles together.",
    ],
  ] as const)(
    "organizes the %s shelf through the existing workflow",
    async (sourceType, label, example) => {
      const user = userEvent.setup();
      const sourceId = `builtin:${sourceType}:local`;
      const onApplied = renderOrganizer({
        ...initialSource(),
        source_id: sourceId,
        source_type: sourceType,
      });
      libraryCollectionAIMocks.preview.mockResolvedValue({
        source_id: sourceId,
        instruction: example,
        inventory_fingerprint: inventoryFingerprint,
        collections: [
          {
            candidate_key: "candidate:1",
            title: "Adventure",
            summary: "Adventure stories",
            item_ids: [book.item_id],
            item_count: 1,
            items: [
              { ...book, series: "Star Voyagers", narrator: "Sam Rivera" },
            ],
          },
        ],
        unclassified_items: [],
      });
      libraryCollectionAIMocks.apply.mockResolvedValue({
        ...appliedResponse,
        source_id: sourceId,
      });
      await user.click(
        screen.getByRole("button", { name: "Organize with AI" }),
      );
      expect(
        screen.getByRole("dialog", { name: `${label}: organize with AI` }),
      ).toBeVisible();
      await user.click(screen.getByRole("button", { name: example }));
      await user.click(
        screen.getByRole("button", { name: "Preview organization" }),
      );
      await screen.findByText("Adventure");
      expect(libraryCollectionAIMocks.preview).toHaveBeenCalledWith(
        { source_id: sourceId, instruction: example },
        expect.any(AbortSignal),
      );
      await user.click(screen.getByText("Adventure"));
      expect(screen.getByText(/Star Voyagers.*Sam Rivera/)).toBeVisible();
      await user.click(
        screen.getByRole("button", { name: "Apply collections" }),
      );
      await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
      expect(libraryCollectionAIMocks.apply).toHaveBeenCalledWith(
        expect.objectContaining({ source_id: sourceId }),
        expect.any(AbortSignal),
      );
    },
  );

  it("discards a late preview after switching shelves", async () => {
    const user = userEvent.setup();
    let finish!: (value: unknown) => void;
    libraryCollectionAIMocks.preview.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const onApplied = vi.fn();
    const view = render(
      <MemoryRouter>
        <LibraryCollectionOrganizer
          source={initialSource()}
          onApplied={onApplied}
        />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("button", { name: "Organize with AI" }));
    await user.type(
      screen.getByLabelText("How should this shelf be organized?"),
      "Group by topic",
    );
    await user.click(
      screen.getByRole("button", { name: "Preview organization" }),
    );
    const signal = libraryCollectionAIMocks.preview.mock
      .calls[0][1] as AbortSignal;
    view.rerender(
      <MemoryRouter>
        <LibraryCollectionOrganizer
          source={{
            ...initialSource(),
            source_id: "builtin:visual-reading:local",
            source_type: "visual-reading",
          }}
          onApplied={onApplied}
        />
      </MemoryRouter>,
    );
    expect(signal.aborted).toBe(true);
    await act(async () => {
      finish({ source_id: "builtin:reading:local", collections: [] });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Organize with AI" }));
    expect(
      screen.getByRole("dialog", { name: "Comics: organize with AI" }),
    ).toBeVisible();
    expect(
      screen.getByLabelText("How should this shelf be organized?"),
    ).toHaveValue("");
    expect(libraryCollectionAIMocks.apply).not.toHaveBeenCalled();
    expect(onApplied).not.toHaveBeenCalled();
  });

  it("refines the last proposal and forgets it when the organizer closes", async () => {
    const user = userEvent.setup();
    const revised = "Use English names and cover more topics.";
    const preview = {
      source_id: "builtin:reading:local",
      instruction: "Group by topic",
      inventory_fingerprint: inventoryFingerprint,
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
      unclassified_items: [{ item_id: "other-book", title: "Another book" }],
    };
    libraryCollectionAIMocks.preview
      .mockResolvedValueOnce(preview)
      .mockResolvedValue({ ...preview, instruction: revised });
    renderOrganizer(initialSource());
    await user.click(screen.getByRole("button", { name: "Organize with AI" }));
    await user.type(
      screen.getByLabelText("How should this shelf be organized?"),
      "Group by topic",
    );
    await user.click(
      screen.getByRole("button", { name: "Preview organization" }),
    );
    expect(await screen.findByText("Technology")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Change instruction" }),
    );
    const input = screen.getByLabelText("How should this shelf be organized?");
    await user.clear(input);
    await user.type(input, revised);
    await user.click(
      screen.getByRole("button", { name: "Preview organization" }),
    );
    await waitFor(() =>
      expect(libraryCollectionAIMocks.preview).toHaveBeenNthCalledWith(
        2,
        {
          source_id: "builtin:reading:local",
          instruction: revised,
          previous_preview: {
            instruction: "Group by topic",
            collections: [
              {
                title: "Technology",
                summary: "Software and systems",
                item_ids: [book.item_id],
              },
            ],
            unclassified_item_ids: ["other-book"],
          },
        },
        expect.any(AbortSignal),
      ),
    );
    expect(await screen.findByText("Technology")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Close dialog" }));
    await user.click(screen.getByRole("button", { name: "Organize with AI" }));
    await user.click(
      screen.getByRole("button", { name: "Preview organization" }),
    );
    await waitFor(() =>
      expect(libraryCollectionAIMocks.preview).toHaveBeenNthCalledWith(
        3,
        { source_id: "builtin:reading:local", instruction: revised },
        expect.any(AbortSignal),
      ),
    );
    expect(await screen.findByText("Technology")).toBeVisible();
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
    expect(screen.getByText(/^AI receives catalog metadata/)).toBeVisible();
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
    const row = screen.getByText("Technology").closest("summary")!;
    expect(row).toHaveTextContent("1 item");
    expect(screen.getByText("Software and systems")).not.toBeVisible();
    expect(
      screen.getByText(
        "Items that do not safely match a confirmed collection.",
      ),
    ).toBeVisible();
    expect(
      screen.queryByText(/^Review the proposed structure/),
    ).not.toBeInTheDocument();
    await user.click(row);
    expect(screen.getByText("Software and systems")).toBeVisible();
    expect(screen.getByText(book.title)).toBeVisible();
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
      "1 collection applied. 0 items remain in Unclassified.",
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
    const row = screen.getByText("Science Fiction").closest("summary")!;
    expect(screen.getByText("Speculative novels")).not.toBeVisible();
    await user.click(row);
    expect(screen.getByText(pendingBook.title)).toBeVisible();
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
      "1 new item reviewed. 0 items remain in Unclassified.",
    );
  });
});
