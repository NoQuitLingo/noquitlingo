import { describe, expect, it } from "vitest";

import { groupEpubContinueItems } from "./groupEpubContinueItems";

type TestItem = { id: string; path: string };

const item = (id: string): TestItem => ({ id, path: `/${id}` });

const epubRecord = (
  id: string,
  updatedAt: string,
  overrides: Partial<{
    content_id: string;
    source_card_id: string | null;
    mode: string;
  }> = {},
) => ({
  source_type: "epub",
  content_id: overrides.content_id ?? "book-one",
  source_card_id:
    overrides.source_card_id === undefined
      ? "epub:book-one"
      : overrides.source_card_id,
  mode: overrides.mode ?? "reading",
  updated_at: updatedAt,
  id,
});

describe("groupEpubContinueItems", () => {
  it("uses the newest unfinished unit as the front card", () => {
    const records = [
      epubRecord("chapter-2", "2026-07-28T09:00:00Z"),
      epubRecord("chapter-4", "2026-07-28T11:00:00Z"),
      epubRecord("chapter-3", "2026-07-28T10:00:00Z"),
    ];

    expect(
      groupEpubContinueItems(
        records,
        records.map((record) => item(record.id)),
      ),
    ).toEqual([
      {
        ...item("chapter-4"),
        stackCount: 3,
        stackedItems: [item("chapter-4"), item("chapter-3"), item("chapter-2")],
      },
    ]);
  });

  it("uses content_id when an older payload has no source_card_id", () => {
    const records = [
      epubRecord("chapter-1", "2026-07-28T09:00:00Z", {
        source_card_id: null,
      }),
      epubRecord("chapter-2", "2026-07-28T10:00:00Z", {
        source_card_id: null,
      }),
    ];

    expect(
      groupEpubContinueItems(
        records,
        records.map((record) => item(record.id)),
      ),
    ).toEqual([expect.objectContaining({ id: "chapter-2", stackCount: 2 })]);
  });

  it("keeps learning modes and different books in separate slots", () => {
    const records = [
      epubRecord("reading", "2026-07-28T11:00:00Z"),
      epubRecord("sentence", "2026-07-28T10:00:00Z", {
        mode: "sentence_study",
      }),
      epubRecord("other-book", "2026-07-28T09:00:00Z", {
        content_id: "book-two",
        source_card_id: "epub:book-two",
      }),
    ];

    expect(
      groupEpubContinueItems(
        records,
        records.map((record) => item(record.id)),
      ),
    ).toEqual([item("reading"), item("sentence"), item("other-book")]);
  });

  it("does not group non-EPUB entries and preserves global recency", () => {
    const records = [
      epubRecord("chapter-1", "2026-07-28T09:00:00Z"),
      {
        source_type: "podcast",
        content_id: "episode-1",
        source_card_id: "podcast:feed-1",
        mode: "podcast_normal",
        updated_at: "2026-07-28T12:00:00Z",
      },
      epubRecord("chapter-2", "2026-07-28T11:00:00Z"),
    ];
    const items = [item("chapter-1"), item("podcast"), item("chapter-2")];

    expect(groupEpubContinueItems(records, items)).toEqual([
      item("podcast"),
      {
        ...item("chapter-2"),
        stackCount: 2,
        stackedItems: [item("chapter-2"), item("chapter-1")],
      },
    ]);
  });

  it("rejects record/item alignment bugs", () => {
    expect(() => groupEpubContinueItems([epubRecord("one", "")], [])).toThrow(
      "must stay aligned",
    );
  });
});
