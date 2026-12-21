import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react-native/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mobileStorageAsync = vi.hoisted(() => ({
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

const audiobookStudyBasketService = vi.hoisted(() => ({
  load: vi.fn(),
  stage: vi.fn(),
  sync: vi.fn(),
}));

vi.mock("../../lib/mmkvStorage", () => ({
  mobileStorageAsync,
}));

vi.mock("react-native", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock("../../lib/persistenceScope", () => persistenceScope);

vi.mock("@lumoralingo/api", () => ({
  studyBasketApi,
}));

vi.mock("../../services/AudiobookStudyBasketService", () => ({
  audiobookStudyBasketService,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

import { useUnifiedPlayerLocalState } from "./useUnifiedPlayerLocalState";

type HookProps = Parameters<typeof useUnifiedPlayerLocalState>[0];
type StudyBasketSnapshot = Awaited<ReturnType<typeof studyBasketApi.get>>;

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
};

const deferred = <T,>(): Deferred<T> => {
  let resolve!: Deferred<T>["resolve"];
  let reject!: Deferred<T>["reject"];
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const defaultHookProps: HookProps = {
  sourceType: "podcast",
  contentId: "42",
};

const emptyServerSnapshot = (): StudyBasketSnapshot => ({
  source_type: "podcast",
  content_id: "42",
  lookup_items: [],
  bookmarked_sentences: [],
  unclear_marks: [],
  updated_at: null,
});

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

const resolveInAct = async <T,>(gate: Deferred<T>, value: T) => {
  await act(async () => {
    gate.resolve(value);
    await gate.promise;
    await flushPromises();
  });
};

const rejectInAct = async <T,>(gate: Deferred<T>, error: unknown) => {
  await act(async () => {
    gate.reject(error);
    await gate.promise.catch(() => undefined);
    await flushPromises();
  });
};

const advanceTimersInAct = async (milliseconds: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
    await flushPromises();
  });
};

const renderLocalState = (props: HookProps = defaultHookProps) =>
  renderHook((hookProps: HookProps) => useUnifiedPlayerLocalState(hookProps), {
    initialProps: props,
  });

describe("useUnifiedPlayerLocalState", () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    persistenceScope.resolveScopedPersistenceKey.mockImplementation(
      async (baseKey: string, scopeKey: string) =>
        `scoped:${baseKey}:${scopeKey}`,
    );
    persistenceScope.migrateLegacyStorageKey.mockResolvedValue(undefined);
    mobileStorageAsync.getItem.mockImplementation(async (key: string) => {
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
    audiobookStudyBasketService.load.mockResolvedValue(null);
    audiobookStudyBasketService.stage.mockImplementation(async (input) => ({
      schema: 2,
      ownerScope: "account-a",
      scopeId: "audiobook-chapter-v1|remote|8:rss-book|6:atrk-1",
      identity: input.identity,
      serverVersion: 0,
      localSequence: 1,
      localUpdatedAt: 1,
      pending: {
        mutationId: "mutation-1",
        sequence: 1,
        basisVersion: 0,
      },
      removedItems: [],
      revivedItems: [],
      collections: input.collections,
    }));
    audiobookStudyBasketService.sync.mockImplementation(
      async (document) => document,
    );
    studyBasketApi.save.mockResolvedValue({
      source_type: "podcast",
      content_id: "42",
      lookup_items: [],
      bookmarked_sentences: [],
      unclear_marks: [],
      updated_at: null,
    });
    mobileStorageAsync.setItem.mockResolvedValue(undefined);
  });

  it("keeps ambiguous lookup evidence without blocking offline bookmark saves", async () => {
    const key = "scoped:mobile:unified-player:lookups:podcast:42";
    const original = JSON.stringify(
      ["office", "ofﬁce"].map((text) => ({
        key: `word:${text}`,
        kind: "word",
        text,
        sourceId: "podcast:42:1",
      })),
    );
    const rows = new Map([[key, original]]);
    mobileStorageAsync.getItem.mockImplementation(
      async (k) => rows.get(k) ?? null,
    );
    mobileStorageAsync.setItem.mockImplementation(async (k, value) => {
      rows.set(k, value);
    });
    const first = renderLocalState();
    await waitFor(() => expect(studyBasketApi.get).toHaveBeenCalled());
    const bookmark = {
      id: "segment-2",
      text: "Saved",
      startTime: 2,
      endTime: 3,
      segmentIndex: 2,
    };
    act(() => first.result.current.setBookmarkedSentences([bookmark]));
    first.unmount();
    const second = renderLocalState();
    await waitFor(() =>
      expect(second.result.current.bookmarkedSentences).toEqual([bookmark]),
    );
    expect(rows.get(key)).toEqual(original);
  });

  it("loads scoped persisted player collections before saving updates", async () => {
    const serverHydration = deferred<StudyBasketSnapshot>();
    studyBasketApi.get.mockReturnValueOnce(serverHydration.promise);

    const { result } = renderLocalState();

    await waitFor(() => {
      expect(result.current.unclearMarks).toEqual([
        { id: "unclear-1", text: "Hard sentence", markTime: 12.5 },
      ]);
    });
    await rejectInAct(serverHydration, new Error("offline"));

    expect(result.current.unclearMarks).toEqual([
      { id: "unclear-1", text: "Hard sentence", markTime: 12.5 },
    ]);
    expect(result.current.studyBasket).toEqual([
      {
        id: "segment-1",
        text: "Saved sentence",
        startTime: 1,
        endTime: 2,
        segmentIndex: 1,
      },
    ]);
    expect(result.current.bookmarkedSentences).toEqual([
      {
        id: "segment-2",
        text: "Bookmarked sentence",
        startTime: 3,
        endTime: 4,
        segmentIndex: 2,
      },
    ]);

    const savedPayloads = mobileStorageAsync.setItem.mock.calls.map(
      ([key, value]) => (String(key).includes(":lookups:") ? undefined : value),
    );
    expect(savedPayloads).not.toContain("[]");

    await act(async () => {
      result.current.setStudyBasket([]);
      await flushPromises();
    });

    expect(mobileStorageAsync.setItem).toHaveBeenCalledWith(
      "scoped:mobile:unified-player:basket:podcast:42",
      "[]",
    );
  });

  it("hydrates and persists audiobook learning by stable chapter identity", async () => {
    const identity = {
      bookId: "rss-book",
      origin: "remote" as const,
      chapterId: "atrk-1",
      mediaRevision: "media-2",
      transcriptRevision: "transcript-2",
    };
    audiobookStudyBasketService.load.mockResolvedValueOnce({
      schema: 2,
      ownerScope: "account-a",
      scopeId: "audiobook-chapter-v1|remote|8:rss-book|6:atrk-1",
      identity,
      serverVersion: 2,
      localSequence: 0,
      localUpdatedAt: 1,
      pending: null,
      removedItems: [],
      revivedItems: [],
      collections: {
        lookupItems: [],
        bookmarkedSentences: [
          {
            key: "bookmark:a",
            sentence: "Stable chapter sentence",
            sentenceIndex: 1,
            sourceId: "stable:1",
            chapterId: "atrk-1",
            mediaRevision: "media-1",
            transcriptRevision: "transcript-1",
            startTime: 1,
            endTime: 2,
          },
        ],
        unclearMarks: [],
      },
    });

    const { result } = renderLocalState({
      sourceType: "audiobook",
      contentId: "rss-book",
      audiobookIdentity: identity,
      segments: [
        {
          id: "segment-1",
          text: "Stable chapter sentence",
          startTime: 30,
          endTime: 34,
          segmentIndex: 1,
        },
      ],
    });

    await waitFor(() => {
      expect(result.current.bookmarkedSentences).toEqual([
        {
          id: "segment-1",
          basketKey: "bookmark:a",
          sourceId: "stable:1",
          mediaRevision: "media-1",
          transcriptRevision: "transcript-1",
          text: "Stable chapter sentence",
          startTime: 1,
          endTime: 2,
          segmentIndex: 1,
        },
      ]);
    });
    expect(studyBasketApi.get).not.toHaveBeenCalled();
    expect(persistenceScope.resolveScopedPersistenceKey).toHaveBeenCalledWith(
      "mobile:unified-player:bookmarks",
      "audiobook:audiobook-chapter-v1|remote|8:rss-book|6:atrk-1",
    );

    await act(async () => {
      result.current.setUnclearMarks([
        { id: "new", text: "New sentence", markTime: 32 },
      ]);
      await flushPromises();
    });
    await waitFor(() => {
      expect(audiobookStudyBasketService.stage).toHaveBeenCalledWith(
        expect.objectContaining({
          identity,
          collections: expect.objectContaining({
            bookmarkedSentences: [
              expect.objectContaining({
                key: "bookmark:a",
                sourceId: "stable:1",
                mediaRevision: "media-1",
                transcriptRevision: "transcript-1",
                startTime: 1,
                endTime: 2,
              }),
            ],
          }),
        }),
      );
    });
    await act(async () => {
      result.current.setBookmarkedSentences([]);
      await flushPromises();
    });
    expect(audiobookStudyBasketService.stage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        identity,
        collections: expect.objectContaining({ bookmarkedSentences: [] }),
      }),
    );
  });

  it("clears previous collections while a new scope is loading", async () => {
    const oldServerHydration = deferred<StudyBasketSnapshot>();
    studyBasketApi.get.mockReturnValueOnce(oldServerHydration.promise);

    mobileStorageAsync.getItem.mockImplementation(async (key: string) => {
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

    const view = renderLocalState({ sourceType: "podcast", contentId: "42" });

    await waitFor(() => {
      expect(view.result.current.unclearMarks).toHaveLength(1);
    });
    await rejectInAct(oldServerHydration, new Error("offline"));
    expect(view.result.current.unclearMarks).toHaveLength(1);
    expect(view.result.current.studyBasket).toHaveLength(1);
    expect(view.result.current.bookmarkedSentences).toHaveLength(1);

    mobileStorageAsync.setItem.mockClear();

    const nextServerHydration = deferred<StudyBasketSnapshot>();
    studyBasketApi.get.mockReturnValueOnce(nextServerHydration.promise);
    await view.rerender({ sourceType: "podcast", contentId: "43" });

    expect(view.result.current.unclearMarks).toEqual([]);
    expect(view.result.current.studyBasket).toEqual([]);
    expect(view.result.current.bookmarkedSentences).toEqual([]);
    expect(mobileStorageAsync.setItem).not.toHaveBeenCalled();
  });

  it("hydrates study basket collections from the server when available", async () => {
    const serverHydration = deferred<StudyBasketSnapshot>();
    studyBasketApi.get.mockReturnValueOnce(serverHydration.promise);

    const { result } = renderLocalState();

    await waitFor(() => {
      expect(studyBasketApi.get).toHaveBeenCalledWith("podcast", "42");
    });
    await resolveInAct(serverHydration, {
      source_type: "podcast",
      content_id: "42",
      lookup_items: [
        {
          key: '["v2","en","word","dense"]',
          learning_language: "en",
          canonical_text: "dense",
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

    await waitFor(() => {
      expect(result.current.lookupItems).toEqual([
        {
          key: '["v2","en","word","dense"]',
          learningLanguage: "en",
          canonicalText: "dense",
          kind: "word",
          text: "dense",
          sentence: "A dense sentence.",
          sentenceIndex: 3,
          sourceId: "podcast:42:3",
          count: 2,
        },
      ]);
    });
    expect(result.current.bookmarkedSentences).toEqual([
      {
        id: "bookmark:podcast:42:4:segment-4",
        basketKey: "bookmark:podcast:42:4:segment-4",
        sourceId: "podcast:42:4",
        text: "Server bookmark.",
        startTime: 0,
        endTime: 0,
        segmentIndex: 4,
      },
    ]);
    expect(result.current.unclearMarks).toEqual([
      {
        id: "unclear:podcast:42:5:mark-1",
        basketKey: "unclear:podcast:42:5:mark-1",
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
    const serverHydration = deferred<StudyBasketSnapshot>();
    studyBasketApi.get.mockReturnValueOnce(serverHydration.promise);

    const { result } = renderLocalState({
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

    await waitFor(() => {
      expect(studyBasketApi.get).toHaveBeenCalledWith("podcast", "42");
    });
    await resolveInAct(serverHydration, {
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

    await waitFor(() => {
      expect(result.current.bookmarkedSentences).toEqual([
        {
          id: "segment-4",
          basketKey: "bookmark:podcast:42:4:server-key",
          sourceId: "podcast:42:4",
          text: "Server bookmark.",
          startTime: 40,
          endTime: 44,
          segmentIndex: 4,
        },
      ]);
    });
  });

  it("does not rehydrate from the server when only segment timing changes", async () => {
    const serverHydration = deferred<StudyBasketSnapshot>();
    studyBasketApi.get.mockReturnValueOnce(serverHydration.promise);

    const view = renderLocalState({
      sourceType: "podcast",
      contentId: "42",
      segments: [
        {
          id: "segment-1",
          text: "Segment one.",
          startTime: 10,
          endTime: 14,
          segmentIndex: 1,
        },
      ],
    });

    await waitFor(() => {
      expect(studyBasketApi.get).toHaveBeenCalledTimes(1);
    });
    await resolveInAct(serverHydration, {
      ...emptyServerSnapshot(),
      updated_at: "2026-06-15T00:00:00.000Z",
    });

    await act(async () => {
      view.result.current.setUnclearMarks([
        { id: "local-mark", text: "Local mark.", markTime: 10 },
      ]);
      await flushPromises();
    });
    await view.rerender({
      sourceType: "podcast",
      contentId: "42",
      segments: [
        {
          id: "segment-1",
          text: "Segment one.",
          startTime: 12,
          endTime: 16,
          segmentIndex: 1,
        },
      ],
    });

    expect(studyBasketApi.get).toHaveBeenCalledTimes(1);
    expect(view.result.current.unclearMarks).toEqual([
      { id: "local-mark", text: "Local mark.", markTime: 10 },
    ]);
  });

  it("preserves and migrates local collections when the server has no basket yet", async () => {
    const serverHydration = deferred<StudyBasketSnapshot>();
    studyBasketApi.get.mockReturnValueOnce(serverHydration.promise);

    const { result } = renderLocalState();

    await waitFor(() => {
      expect(studyBasketApi.get).toHaveBeenCalledWith("podcast", "42");
    });
    await resolveInAct(serverHydration, {
      source_type: "podcast",
      content_id: "42",
      lookup_items: [],
      bookmarked_sentences: [],
      unclear_marks: [],
      updated_at: null,
    });

    expect(result.current.studyBasket).toEqual([
      {
        id: "segment-1",
        text: "Saved sentence",
        startTime: 1,
        endTime: 2,
        segmentIndex: 1,
      },
    ]);
    expect(result.current.bookmarkedSentences).toEqual([
      {
        id: "segment-2",
        text: "Bookmarked sentence",
        startTime: 3,
        endTime: 4,
        segmentIndex: 2,
      },
    ]);
    expect(result.current.unclearMarks).toEqual([
      { id: "unclear-1", text: "Hard sentence", markTime: 12.5 },
    ]);

    await waitFor(() => {
      expect(studyBasketApi.save).toHaveBeenCalledWith("podcast", "42", {
        lookup_items: [],
        bookmarked_sentences: [
          {
            key: "basket:podcast:42:1:segment-1",
            start_time: 1,
            end_time: 2,
            sentence: "Saved sentence",
            sentence_index: 1,
            source_id: "podcast:42:1",
          },
          {
            key: "bookmark:podcast:42:2:segment-2",
            start_time: 3,
            end_time: 4,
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
    const serverHydration = deferred<StudyBasketSnapshot>();
    mobileStorageAsync.getItem.mockResolvedValue(null);
    studyBasketApi.get.mockReturnValueOnce(serverHydration.promise);

    const { result } = renderLocalState();

    await waitFor(() => {
      expect(studyBasketApi.get).toHaveBeenCalledWith("podcast", "42");
    });

    await act(async () => {
      result.current.setUnclearMarks([
        { id: "local-mark", text: "Marked while loading.", markTime: 8 },
      ]);
    });

    vi.useFakeTimers();
    await resolveInAct(serverHydration, {
      source_type: "podcast",
      content_id: "42",
      lookup_items: [],
      bookmarked_sentences: [],
      unclear_marks: [],
      updated_at: null,
    });

    expect(result.current.unclearMarks).toEqual([
      { id: "local-mark", text: "Marked while loading.", markTime: 8 },
    ]);

    await advanceTimersInAct(500);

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
    const serverHydration = deferred<StudyBasketSnapshot>();
    mobileStorageAsync.getItem.mockImplementation(async (key: string) => {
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
    studyBasketApi.get.mockReturnValueOnce(serverHydration.promise);

    const { result } = renderLocalState();

    await waitFor(() => {
      expect(result.current.unclearMarks).toHaveLength(1);
    });

    vi.useFakeTimers();
    await act(async () => {
      result.current.setUnclearMarks([]);
    });
    await resolveInAct(serverHydration, {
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

    expect(result.current.unclearMarks).toEqual([]);

    await advanceTimersInAct(500);

    expect(studyBasketApi.save).toHaveBeenCalledWith("podcast", "42", {
      lookup_items: [],
      bookmarked_sentences: [],
      unclear_marks: [],
    });
  });

  it("keeps server sentence keys stable when saving after hydration without segments", async () => {
    const serverHydration = deferred<StudyBasketSnapshot>();
    mobileStorageAsync.getItem.mockResolvedValue(null);
    studyBasketApi.get.mockReturnValueOnce(serverHydration.promise);

    const { result } = renderLocalState();

    await waitFor(() => {
      expect(studyBasketApi.get).toHaveBeenCalledWith("podcast", "42");
    });
    await resolveInAct(serverHydration, {
      source_type: "podcast",
      content_id: "42",
      lookup_items: [],
      bookmarked_sentences: [
        {
          key: "bookmark:podcast:42:4:server-key",
          transcript_revision: "original",
          media_revision: null,
          start_time: 10,
          end_time: 12,
          sentence: "Server bookmark.",
          sentence_index: 4,
          source_id: "podcast:42:4",
        },
      ],
      unclear_marks: [],
      updated_at: "2026-06-15T00:00:00.000Z",
    });

    await waitFor(() => {
      expect(result.current.bookmarkedSentences).toEqual([
        {
          id: "bookmark:podcast:42:4:server-key",
          basketKey: "bookmark:podcast:42:4:server-key",
          sourceId: "podcast:42:4",
          transcriptRevision: "original",
          mediaRevision: null,
          text: "Server bookmark.",
          startTime: 10,
          endTime: 12,
          segmentIndex: 4,
        },
      ]);
    });

    studyBasketApi.save.mockClear();
    vi.useFakeTimers();

    await act(async () => {
      result.current.setLookupItems([
        {
          key: '["v2","en","word","dense"]',
          learningLanguage: "en",
          canonicalText: "dense",
          kind: "word",
          text: "dense",
          sentence: "Server bookmark.",
          sentenceIndex: 4,
          sourceId: "podcast:42:4",
          count: 1,
        },
      ]);
    });

    await advanceTimersInAct(500);

    expect(studyBasketApi.save).toHaveBeenCalledWith("podcast", "42", {
      lookup_items: [
        {
          key: '["v2","en","word","dense"]',
          learning_language: "en",
          canonical_text: "dense",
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
          transcript_revision: "original",
          media_revision: null,
          start_time: 10,
          end_time: 12,
          sentence: "Server bookmark.",
          sentence_index: 4,
          source_id: "podcast:42:4",
        },
      ],
      unclear_marks: [],
    });
  });

  it("falls back to local collections when server hydration fails", async () => {
    const serverHydration = deferred<StudyBasketSnapshot>();
    studyBasketApi.get.mockReturnValueOnce(serverHydration.promise);

    const { result } = renderLocalState();

    await waitFor(() => {
      expect(result.current.studyBasket).toEqual([
        {
          id: "segment-1",
          text: "Saved sentence",
          startTime: 1,
          endTime: 2,
          segmentIndex: 1,
        },
      ]);
    });
    await rejectInAct(serverHydration, new Error("offline"));
    expect(result.current.bookmarkedSentences).toHaveLength(1);
    expect(result.current.unclearMarks).toHaveLength(1);
  });

  it("does not write fallback data back to the server after hydration fails", async () => {
    const serverHydration = deferred<StudyBasketSnapshot>();
    studyBasketApi.get.mockReturnValueOnce(serverHydration.promise);

    const { result } = renderLocalState();

    await waitFor(() => {
      expect(result.current.studyBasket).toHaveLength(1);
    });
    await rejectInAct(serverHydration, new Error("offline"));

    vi.useFakeTimers();
    await advanceTimersInAct(1000);

    expect(studyBasketApi.save).not.toHaveBeenCalled();
  });

  it("debounces server saves after local collection changes", async () => {
    const serverHydration = deferred<StudyBasketSnapshot>();
    mobileStorageAsync.getItem.mockResolvedValue(null);
    studyBasketApi.get.mockReturnValueOnce(serverHydration.promise);

    const { result } = renderLocalState();

    await waitFor(() => {
      expect(studyBasketApi.get).toHaveBeenCalledWith("podcast", "42");
    });
    await resolveInAct(serverHydration, emptyServerSnapshot());

    studyBasketApi.save.mockClear();
    vi.useFakeTimers();

    await act(async () => {
      result.current.setLookupItems([
        {
          key: '["v2","en","word","dense"]',
          learningLanguage: "en",
          canonicalText: "dense",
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

    await advanceTimersInAct(500);

    expect(studyBasketApi.save).toHaveBeenCalledWith("podcast", "42", {
      lookup_items: [
        {
          key: '["v2","en","word","dense"]',
          learning_language: "en",
          canonical_text: "dense",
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
    const serverHydration = deferred<StudyBasketSnapshot>();
    mobileStorageAsync.getItem.mockResolvedValue(null);
    studyBasketApi.get.mockReturnValueOnce(serverHydration.promise);

    const { result } = renderLocalState();

    await waitFor(() => {
      expect(studyBasketApi.get).toHaveBeenCalledWith("podcast", "42");
    });
    await resolveInAct(serverHydration, emptyServerSnapshot());

    studyBasketApi.save.mockClear();
    vi.useFakeTimers();

    await act(async () => {
      result.current.setUnclearMarks([
        {
          id: "mark-1",
          transcriptRevision: "earlier",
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

    await advanceTimersInAct(500);

    expect(studyBasketApi.save).toHaveBeenCalledWith("podcast", "42", {
      lookup_items: [],
      bookmarked_sentences: [],
      unclear_marks: [
        {
          key: "unclear:podcast:42:7:mark-1",
          transcript_revision: "earlier",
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
