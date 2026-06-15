import React from "react";
import { act, render, waitFor } from "@testing-library/react-native/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";

const asyncStorage = vi.hoisted(() => ({
  getItem: vi.fn(),
  setItem: vi.fn(),
}));

const persistenceScope = vi.hoisted(() => ({
  migrateLegacyStorageKey: vi.fn(),
  resolveScopedPersistenceKey: vi.fn(),
}));

const studyBasketApi = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: asyncStorage,
}));

vi.mock("react-native", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock("../../lib/persistenceScope", () => persistenceScope);

vi.mock("@lumoralingo/api", () => ({
  studyBasketApi,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

import { useUnifiedPlayerLocalState } from "./useUnifiedPlayerLocalState";
import type { UnifiedPlayerLocalState } from "./useUnifiedPlayerLocalState";

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("useUnifiedPlayerLocalState", () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    persistenceScope.resolveScopedPersistenceKey.mockImplementation(
      async (baseKey: string, scopeKey: string) => `scoped:${baseKey}:${scopeKey}`,
    );
    persistenceScope.migrateLegacyStorageKey.mockResolvedValue(undefined);
    asyncStorage.getItem.mockImplementation(async (key: string) => {
      if (key.includes(":unclear:")) {
        return JSON.stringify([
          { id: "unclear-1", text: "Hard sentence", markTime: 12.5 },
        ]);
      }
      if (key.includes(":basket:")) {
        return JSON.stringify([
          {
            id: "segment-1",
            text: "Saved sentence",
            startTime: 1,
            endTime: 2,
            segmentIndex: 1,
          },
        ]);
      }
      if (key.includes(":bookmarks:")) {
        return JSON.stringify([
          {
            id: "segment-2",
            text: "Bookmarked sentence",
            startTime: 3,
            endTime: 4,
            segmentIndex: 2,
          },
        ]);
      }
      return null;
    });
    studyBasketApi.get.mockRejectedValue(new Error("offline"));
    studyBasketApi.save.mockResolvedValue({
      source_type: "podcast",
      content_id: "42",
      lookup_items: [],
      bookmarked_sentences: [],
      unclear_marks: [],
      updated_at: null,
    });
    asyncStorage.setItem.mockResolvedValue(undefined);
  });

  it("loads scoped persisted player collections before saving updates", async () => {
    let localState!: UnifiedPlayerLocalState;

    function Harness() {
      localState = useUnifiedPlayerLocalState({
        sourceType: "podcast",
        contentId: "42",
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    await waitFor(() => {
      expect(localState.unclearMarks).toEqual([
        { id: "unclear-1", text: "Hard sentence", markTime: 12.5 },
      ]);
    });

    expect(localState.unclearMarks).toEqual([
      { id: "unclear-1", text: "Hard sentence", markTime: 12.5 },
    ]);
    expect(localState.studyBasket).toEqual([
      {
        id: "segment-1",
        text: "Saved sentence",
        startTime: 1,
        endTime: 2,
        segmentIndex: 1,
      },
    ]);
    expect(localState.bookmarkedSentences).toEqual([
      {
        id: "segment-2",
        text: "Bookmarked sentence",
        startTime: 3,
        endTime: 4,
        segmentIndex: 2,
      },
    ]);

    const savedPayloads = asyncStorage.setItem.mock.calls.map(
      ([key, value]) => (String(key).includes(":lookups:") ? undefined : value),
    );
    expect(savedPayloads).not.toContain("[]");

    await act(async () => {
      localState.setStudyBasket([]);
      await flushPromises();
    });

    expect(asyncStorage.setItem).toHaveBeenCalledWith(
      "scoped:mobile:unified-player:basket:podcast:42",
      "[]",
    );
  });

  it("clears previous collections while a new scope is loading", async () => {
    let localState!: UnifiedPlayerLocalState;
    studyBasketApi.get.mockRejectedValue(new Error("offline"));

    asyncStorage.getItem.mockImplementation(async (key: string) => {
      if (key.includes("podcast:42") && key.includes(":unclear:")) {
        return JSON.stringify([
          { id: "unclear-1", text: "Old sentence", markTime: 9 },
        ]);
      }
      if (key.includes("podcast:42") && key.includes(":basket:")) {
        return JSON.stringify([
          {
            id: "segment-1",
            text: "Old basket",
            startTime: 1,
            endTime: 2,
            segmentIndex: 1,
          },
        ]);
      }
      if (key.includes("podcast:42") && key.includes(":bookmarks:")) {
        return JSON.stringify([
          {
            id: "segment-2",
            text: "Old bookmark",
            startTime: 3,
            endTime: 4,
            segmentIndex: 2,
          },
        ]);
      }
      if (key.includes("podcast:42") && key.includes(":lookups:")) {
        return null;
      }
      return new Promise<string | null>(() => undefined);
    });

    function Harness({ contentId }: { contentId: string }) {
      localState = useUnifiedPlayerLocalState({
        sourceType: "podcast",
        contentId,
      });
      return React.createElement("TestHarness");
    }

    let tree!: ReturnType<typeof render>;
    tree = render(<Harness contentId="42" />);

    await waitFor(() => {
      expect(localState.unclearMarks).toHaveLength(1);
    });
    expect(localState.unclearMarks).toHaveLength(1);
    expect(localState.studyBasket).toHaveLength(1);
    expect(localState.bookmarkedSentences).toHaveLength(1);

    asyncStorage.setItem.mockClear();

    await act(async () => {
      tree.rerender(<Harness contentId="43" />);
      await Promise.resolve();
    });

    expect(localState.unclearMarks).toEqual([]);
    expect(localState.studyBasket).toEqual([]);
    expect(localState.bookmarkedSentences).toEqual([]);
    expect(asyncStorage.setItem).not.toHaveBeenCalled();
  });

  it("hydrates study basket collections from the server when available", async () => {
    let localState!: UnifiedPlayerLocalState;

    studyBasketApi.get.mockResolvedValue({
      source_type: "podcast",
      content_id: "42",
      lookup_items: [
        {
          key: "lookup:1",
          kind: "word",
          text: "dense",
          sentence: "A dense sentence.",
          sentence_index: 3,
          source_id: "podcast:42:3",
          count: 2,
        },
      ],
      bookmarked_sentences: [
        {
          key: "bookmark:podcast:42:4:segment-4",
          sentence: "Server bookmark.",
          sentence_index: 4,
          source_id: "podcast:42:4",
        },
      ],
      unclear_marks: [
        {
          key: "unclear:podcast:42:5:mark-1",
          sentence: "Server unclear.",
          sentence_index: 5,
          source_id: "podcast:42:5",
          marked_at_time: 30,
          start_time: 28,
          end_time: 34,
          mark_count: 1,
          jump_count: 0,
          last_marked_at: "2026-06-15T00:00:00.000Z",
          auto_replay_count_used: 2,
        },
      ],
      updated_at: "2026-06-15T00:00:00.000Z",
    });

    function Harness() {
      localState = useUnifiedPlayerLocalState({
        sourceType: "podcast",
        contentId: "42",
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    await waitFor(() => {
      expect(localState.lookupItems).toEqual([
        {
          key: "lookup:1",
          kind: "word",
          text: "dense",
          sentence: "A dense sentence.",
          sentenceIndex: 3,
          sourceId: "podcast:42:3",
          count: 2,
        },
      ]);
    });
    expect(localState.bookmarkedSentences).toEqual([
      {
        id: "bookmark:podcast:42:4:segment-4",
        text: "Server bookmark.",
        startTime: 0,
        endTime: 0,
        segmentIndex: 4,
      },
    ]);
    expect(localState.unclearMarks).toEqual([
      {
        id: "unclear:podcast:42:5:mark-1",
        text: "Server unclear.",
        markTime: 30,
        sentenceIndex: 5,
        sourceId: "podcast:42:5",
        startTime: 28,
        endTime: 34,
        markCount: 1,
        jumpCount: 0,
        lastMarkedAt: "2026-06-15T00:00:00.000Z",
        autoReplayCountUsed: 2,
      },
    ]);
  });

  it("maps server sentences back to transcript segment ids when segments are available", async () => {
    let localState!: UnifiedPlayerLocalState;
    studyBasketApi.get.mockResolvedValue({
      source_type: "podcast",
      content_id: "42",
      lookup_items: [],
      bookmarked_sentences: [
        {
          key: "bookmark:podcast:42:4:server-key",
          sentence: "Server bookmark.",
          sentence_index: 4,
          source_id: "podcast:42:4",
        },
      ],
      unclear_marks: [],
      updated_at: "2026-06-15T00:00:00.000Z",
    });

    function Harness() {
      localState = useUnifiedPlayerLocalState({
        sourceType: "podcast",
        contentId: "42",
        segments: [
          {
            id: "segment-4",
            text: "Server bookmark.",
            startTime: 40,
            endTime: 44,
            segmentIndex: 4,
          },
        ],
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    await waitFor(() => {
      expect(localState.bookmarkedSentences).toEqual([
        {
          id: "segment-4",
          text: "Server bookmark.",
          startTime: 40,
          endTime: 44,
          segmentIndex: 4,
        },
      ]);
    });
  });

  it("does not rehydrate from the server when only segment timing changes", async () => {
    let localState!: UnifiedPlayerLocalState;
    studyBasketApi.get.mockResolvedValue({
      source_type: "podcast",
      content_id: "42",
      lookup_items: [],
      bookmarked_sentences: [],
      unclear_marks: [],
      updated_at: "2026-06-15T00:00:00.000Z",
    });

    function Harness({ startTime }: { startTime: number }) {
      localState = useUnifiedPlayerLocalState({
        sourceType: "podcast",
        contentId: "42",
        segments: [
          {
            id: "segment-1",
            text: "Segment one.",
            startTime,
            endTime: startTime + 4,
            segmentIndex: 1,
          },
        ],
      });
      return React.createElement("TestHarness");
    }

    const tree = render(<Harness startTime={10} />);

    await waitFor(() => {
      expect(studyBasketApi.get).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      localState.setUnclearMarks([
        { id: "local-mark", text: "Local mark.", markTime: 10 },
      ]);
      tree.rerender(<Harness startTime={12} />);
      await flushPromises();
    });

    expect(studyBasketApi.get).toHaveBeenCalledTimes(1);
    expect(localState.unclearMarks).toEqual([
      { id: "local-mark", text: "Local mark.", markTime: 10 },
    ]);
  });

  it("preserves and migrates local collections when the server has no basket yet", async () => {
    let localState!: UnifiedPlayerLocalState;
    studyBasketApi.get.mockResolvedValue({
      source_type: "podcast",
      content_id: "42",
      lookup_items: [],
      bookmarked_sentences: [],
      unclear_marks: [],
      updated_at: null,
    });

    function Harness() {
      localState = useUnifiedPlayerLocalState({
        sourceType: "podcast",
        contentId: "42",
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    await waitFor(() => {
      expect(studyBasketApi.get).toHaveBeenCalledWith("podcast", "42");
    });

    expect(localState.studyBasket).toEqual([
      {
        id: "segment-1",
        text: "Saved sentence",
        startTime: 1,
        endTime: 2,
        segmentIndex: 1,
      },
    ]);
    expect(localState.bookmarkedSentences).toEqual([
      {
        id: "segment-2",
        text: "Bookmarked sentence",
        startTime: 3,
        endTime: 4,
        segmentIndex: 2,
      },
    ]);
    expect(localState.unclearMarks).toEqual([
      { id: "unclear-1", text: "Hard sentence", markTime: 12.5 },
    ]);

    await waitFor(() => {
      expect(studyBasketApi.save).toHaveBeenCalledWith("podcast", "42", {
        lookup_items: [],
        bookmarked_sentences: [
          {
            key: "basket:podcast:42:1:segment-1",
            sentence: "Saved sentence",
            sentence_index: 1,
            source_id: "podcast:42:1",
          },
          {
            key: "bookmark:podcast:42:2:segment-2",
            sentence: "Bookmarked sentence",
            sentence_index: 2,
            source_id: "podcast:42:2",
          },
        ],
        unclear_marks: [
          {
            key: "unclear:podcast:42:0:unclear-1",
            sentence: "Hard sentence",
            sentence_index: 0,
            source_id: "podcast:42:0",
            marked_at_time: 12.5,
            start_time: 12.5,
            end_time: 12.5,
            mark_count: 1,
            jump_count: 0,
            last_marked_at: expect.any(String),
            auto_replay_count_used: 0,
          },
        ],
      });
    });
  });

  it("does not overwrite local mutations made before server hydration resolves", async () => {
    let localState!: UnifiedPlayerLocalState;
    let resolveGet!: (value: Awaited<ReturnType<typeof studyBasketApi.get>>) => void;
    asyncStorage.getItem.mockResolvedValue(null);
    studyBasketApi.get.mockReturnValue(
      new Promise((resolve) => {
        resolveGet = resolve;
      }),
    );

    function Harness() {
      localState = useUnifiedPlayerLocalState({
        sourceType: "podcast",
        contentId: "42",
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    await waitFor(() => {
      expect(studyBasketApi.get).toHaveBeenCalledWith("podcast", "42");
    });

    await act(async () => {
      localState.setUnclearMarks([
        { id: "local-mark", text: "Marked while loading.", markTime: 8 },
      ]);
    });

    vi.useFakeTimers();
    await act(async () => {
      resolveGet({
        source_type: "podcast",
        content_id: "42",
        lookup_items: [],
        bookmarked_sentences: [],
        unclear_marks: [],
        updated_at: null,
      });
      await flushPromises();
    });

    expect(localState.unclearMarks).toEqual([
      { id: "local-mark", text: "Marked while loading.", markTime: 8 },
    ]);

    await act(async () => {
      vi.advanceTimersByTime(500);
      await flushPromises();
    });

    expect(studyBasketApi.save).toHaveBeenCalledWith("podcast", "42", {
      lookup_items: [],
      bookmarked_sentences: [],
      unclear_marks: [
        {
          key: "unclear:podcast:42:0:local-mark",
          sentence: "Marked while loading.",
          sentence_index: 0,
          source_id: "podcast:42:0",
          marked_at_time: 8,
          start_time: 8,
          end_time: 8,
          mark_count: 1,
          jump_count: 0,
          last_marked_at: expect.any(String),
          auto_replay_count_used: 0,
        },
      ],
    });
  });

  it("does not resurrect local deletions when slow server hydration resolves", async () => {
    let localState!: UnifiedPlayerLocalState;
    let resolveGet!: (value: Awaited<ReturnType<typeof studyBasketApi.get>>) => void;
    asyncStorage.getItem.mockImplementation(async (key: string) => {
      if (key.includes(":unclear:")) {
        return JSON.stringify([
          {
            id: "unclear:podcast:42:3:server-mark",
            text: "Server unclear.",
            markTime: 18,
            sentenceIndex: 3,
            sourceId: "podcast:42:3",
          },
        ]);
      }
      return null;
    });
    studyBasketApi.get.mockReturnValue(
      new Promise((resolve) => {
        resolveGet = resolve;
      }),
    );

    function Harness() {
      localState = useUnifiedPlayerLocalState({
        sourceType: "podcast",
        contentId: "42",
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    await waitFor(() => {
      expect(localState.unclearMarks).toHaveLength(1);
    });

    vi.useFakeTimers();
    await act(async () => {
      localState.setUnclearMarks([]);
      resolveGet({
        source_type: "podcast",
        content_id: "42",
        lookup_items: [],
        bookmarked_sentences: [],
        unclear_marks: [
          {
            key: "unclear:podcast:42:3:server-mark",
            sentence: "Server unclear.",
            sentence_index: 3,
            source_id: "podcast:42:3",
            marked_at_time: 18,
            start_time: 18,
            end_time: 22,
            mark_count: 1,
            jump_count: 0,
            last_marked_at: "2026-06-15T00:00:00.000Z",
            auto_replay_count_used: 0,
          },
        ],
        updated_at: "2026-06-15T00:00:00.000Z",
      });
      await flushPromises();
    });

    expect(localState.unclearMarks).toEqual([]);

    await act(async () => {
      vi.advanceTimersByTime(500);
      await flushPromises();
    });

    expect(studyBasketApi.save).toHaveBeenCalledWith("podcast", "42", {
      lookup_items: [],
      bookmarked_sentences: [],
      unclear_marks: [],
    });
  });

  it("keeps server sentence keys stable when saving after hydration without segments", async () => {
    let localState!: UnifiedPlayerLocalState;
    asyncStorage.getItem.mockResolvedValue(null);
    studyBasketApi.get.mockResolvedValue({
      source_type: "podcast",
      content_id: "42",
      lookup_items: [],
      bookmarked_sentences: [
        {
          key: "bookmark:podcast:42:4:server-key",
          sentence: "Server bookmark.",
          sentence_index: 4,
          source_id: "podcast:42:4",
        },
      ],
      unclear_marks: [],
      updated_at: "2026-06-15T00:00:00.000Z",
    });

    function Harness() {
      localState = useUnifiedPlayerLocalState({
        sourceType: "podcast",
        contentId: "42",
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    await waitFor(() => {
      expect(localState.bookmarkedSentences).toEqual([
        {
          id: "bookmark:podcast:42:4:server-key",
          text: "Server bookmark.",
          startTime: 0,
          endTime: 0,
          segmentIndex: 4,
        },
      ]);
    });

    studyBasketApi.save.mockClear();
    vi.useFakeTimers();

    await act(async () => {
      localState.setLookupItems([
        {
          key: "lookup:1",
          kind: "word",
          text: "dense",
          sentence: "Server bookmark.",
          sentenceIndex: 4,
          sourceId: "podcast:42:4",
          count: 1,
        },
      ]);
    });

    await act(async () => {
      vi.advanceTimersByTime(500);
      await flushPromises();
    });

    expect(studyBasketApi.save).toHaveBeenCalledWith("podcast", "42", {
      lookup_items: [
        {
          key: "lookup:1",
          kind: "word",
          text: "dense",
          sentence: "Server bookmark.",
          sentence_index: 4,
          source_id: "podcast:42:4",
          count: 1,
        },
      ],
      bookmarked_sentences: [
        {
          key: "bookmark:podcast:42:4:server-key",
          sentence: "Server bookmark.",
          sentence_index: 4,
          source_id: "podcast:42:4",
        },
      ],
      unclear_marks: [],
    });
  });

  it("falls back to local collections when server hydration fails", async () => {
    let localState!: UnifiedPlayerLocalState;
    studyBasketApi.get.mockRejectedValue(new Error("offline"));

    function Harness() {
      localState = useUnifiedPlayerLocalState({
        sourceType: "podcast",
        contentId: "42",
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    await waitFor(() => {
      expect(localState.studyBasket).toEqual([
        {
          id: "segment-1",
          text: "Saved sentence",
          startTime: 1,
          endTime: 2,
          segmentIndex: 1,
        },
      ]);
    });
    expect(localState.bookmarkedSentences).toHaveLength(1);
    expect(localState.unclearMarks).toHaveLength(1);
  });

  it("does not write fallback data back to the server after hydration fails", async () => {
    let localState!: UnifiedPlayerLocalState;
    studyBasketApi.get.mockRejectedValue(new Error("offline"));

    function Harness() {
      localState = useUnifiedPlayerLocalState({
        sourceType: "podcast",
        contentId: "42",
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    await waitFor(() => {
      expect(localState.studyBasket).toHaveLength(1);
    });

    vi.useFakeTimers();
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await flushPromises();
    });

    expect(studyBasketApi.save).not.toHaveBeenCalled();
  });

  it("debounces server saves after local collection changes", async () => {
    let localState!: UnifiedPlayerLocalState;
    asyncStorage.getItem.mockResolvedValue(null);
    studyBasketApi.get.mockResolvedValue({
      source_type: "podcast",
      content_id: "42",
      lookup_items: [],
      bookmarked_sentences: [],
      unclear_marks: [],
      updated_at: null,
    });

    function Harness() {
      localState = useUnifiedPlayerLocalState({
        sourceType: "podcast",
        contentId: "42",
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    await waitFor(() => {
      expect(studyBasketApi.get).toHaveBeenCalledWith("podcast", "42");
    });

    studyBasketApi.save.mockClear();
    vi.useFakeTimers();

    await act(async () => {
      localState.setLookupItems([
        {
          key: "lookup:1",
          kind: "word",
          text: "dense",
          sentence: "A dense sentence.",
          sentenceIndex: 3,
          sourceId: "podcast:42:3",
          count: 1,
        },
      ]);
    });

    expect(studyBasketApi.save).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(500);
      await flushPromises();
    });

    expect(studyBasketApi.save).toHaveBeenCalledWith("podcast", "42", {
      lookup_items: [
        {
          key: "lookup:1",
          kind: "word",
          text: "dense",
          sentence: "A dense sentence.",
          sentence_index: 3,
          source_id: "podcast:42:3",
          count: 1,
        },
      ],
      bookmarked_sentences: [],
      unclear_marks: [],
    });
  });

  it("saves unclear marks with preserved segment metadata", async () => {
    let localState!: UnifiedPlayerLocalState;
    asyncStorage.getItem.mockResolvedValue(null);
    studyBasketApi.get.mockResolvedValue({
      source_type: "podcast",
      content_id: "42",
      lookup_items: [],
      bookmarked_sentences: [],
      unclear_marks: [],
      updated_at: null,
    });

    function Harness() {
      localState = useUnifiedPlayerLocalState({
        sourceType: "podcast",
        contentId: "42",
      });
      return React.createElement("TestHarness");
    }

    render(<Harness />);

    await waitFor(() => {
      expect(studyBasketApi.get).toHaveBeenCalledWith("podcast", "42");
    });

    studyBasketApi.save.mockClear();
    vi.useFakeTimers();

    await act(async () => {
      localState.setUnclearMarks([
        {
          id: "mark-1",
          text: "A difficult sentence.",
          markTime: 42,
          sentenceIndex: 7,
          sourceId: "podcast:42:7",
          startTime: 40,
          endTime: 45,
          markCount: 2,
          jumpCount: 4,
          lastMarkedAt: "2026-06-15T01:02:03.000Z",
          autoReplayCountUsed: 3,
        },
      ]);
    });

    await act(async () => {
      vi.advanceTimersByTime(500);
      await flushPromises();
    });

    expect(studyBasketApi.save).toHaveBeenCalledWith("podcast", "42", {
      lookup_items: [],
      bookmarked_sentences: [],
      unclear_marks: [
        {
          key: "unclear:podcast:42:7:mark-1",
          sentence: "A difficult sentence.",
          sentence_index: 7,
          source_id: "podcast:42:7",
          marked_at_time: 42,
          start_time: 40,
          end_time: 45,
          mark_count: 2,
          jump_count: 4,
          last_marked_at: "2026-06-15T01:02:03.000Z",
          auto_replay_count_used: 3,
        },
      ],
    });
  });
});
