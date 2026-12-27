import { act, renderHook } from "@testing-library/react";
import { authService } from "@noquitlingo/api";
import {
  buildAudiobookStudyScopeId,
  type LocalAudiobookStudyDocument,
} from "@noquitlingo/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadWebAudiobookStudyBasket,
  stageWebAudiobookStudyBasket,
  syncWebAudiobookStudyBasket,
} from "../../utils/audiobookStudyBasketPersistence";
import { useStudyBasket } from "./useStudyBasket";

vi.mock("../../utils/audiobookStudyBasketPersistence", () => ({
  loadWebAudiobookStudyBasket: vi.fn(),
  stageWebAudiobookStudyBasket: vi.fn(),
  syncWebAudiobookStudyBasket: vi.fn(),
}));
vi.mock("../../utils/analyticsTracker", () => ({ trackEvent: vi.fn() }));

const identity = {
  bookId: "book-1",
  origin: "remote" as const,
  chapterId: "chapter-1",
  mediaRevision: "audio-1",
  transcriptRevision: "transcript-1",
};
const remoteBookmark = {
  key: "remote",
  sentence: "From another device.",
  sentenceIndex: 1,
  sourceId: "source:1",
  chapterId: identity.chapterId,
  mediaRevision: "audio-previous",
  transcriptRevision: "transcript-previous",
  startTime: 2,
  endTime: 4,
};
const bookmark = {
  key: "local",
  sentence: "From this device.",
  sentenceIndex: 2,
  sourceId: "source:2",
  startTime: 4,
  endTime: 6,
};

async function openBasket() {
  const { result } = renderHook(() =>
    useStudyBasket({
      sourceType: "audiobook",
      contentId: identity.bookId,
      audiobookIdentity: identity,
    }),
  );
  await act(async () => {});
  return result;
}

async function elapseSaveWindow() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
}

describe("Audiobook Study Basket saves", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.spyOn(authService, "getSessionScope").mockReturnValue("account-a");
    vi.mocked(loadWebAudiobookStudyBasket).mockResolvedValue(null);
    vi.mocked(stageWebAudiobookStudyBasket).mockImplementation(
      async (input) => {
        const staged: LocalAudiobookStudyDocument = {
          schema: 2,
          ...input,
          scopeId: buildAudiobookStudyScopeId(input.identity),
          serverVersion: 1,
          localSequence: 2,
          localUpdatedAt: 10,
          pending: { mutationId: "mutation", sequence: 2, basisVersion: 1 },
          removedItems: [],
          revivedItems: [],
        };
        return staged;
      },
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("publishes server merges without re-saving the acknowledged edit", async () => {
    vi.mocked(syncWebAudiobookStudyBasket).mockImplementation(
      async (staged) => ({
        ...staged,
        pending: null,
        collections: {
          ...staged.collections,
          bookmarkedSentences: [
            ...staged.collections.bookmarkedSentences.filter(
              (item) => item.key !== remoteBookmark.key,
            ),
            remoteBookmark,
          ],
        },
      }),
    );
    const basket = await openBasket();
    act(() => basket.current.toggleSentenceBookmark(bookmark));
    await elapseSaveWindow();
    expect(basket.current.bookmarkedSentences.map((item) => item.key)).toEqual([
      "local",
      "remote",
    ]);
    await elapseSaveWindow();
    expect(stageWebAudiobookStudyBasket).toHaveBeenCalledTimes(1);
    expect(syncWebAudiobookStudyBasket).toHaveBeenCalledTimes(1);

    act(() => basket.current.removeBookmarkedSentence(bookmark.key));
    await elapseSaveWindow();
    expect(syncWebAudiobookStudyBasket).toHaveBeenCalledTimes(2);
    expect(
      vi.mocked(stageWebAudiobookStudyBasket).mock.lastCall?.[0].collections
        .bookmarkedSentences,
    ).toEqual([remoteBookmark]);
    expect(basket.current.bookmarkedSentences.map((item) => item.key)).toEqual([
      "remote",
    ]);
  });

  it("keeps the original track when a historical unclear mark is revisited", async () => {
    const mark = {
      ...remoteBookmark,
      key: "earlier",
      markedAtTime: 2,
      markCount: 1,
      jumpCount: 0,
      lastMarkedAt: "2026-06-15T00:00:00Z",
      autoReplayCountUsed: 0,
      transcriptRevision: null,
    };
    vi.mocked(loadWebAudiobookStudyBasket).mockResolvedValueOnce({
      schema: 2,
      ownerScope: "account-a",
      scopeId: buildAudiobookStudyScopeId(identity),
      identity,
      serverVersion: 2,
      localSequence: 1,
      localUpdatedAt: 1,
      pending: null,
      removedItems: [],
      revivedItems: [],
      collections: {
        lookupItems: [],
        bookmarkedSentences: [],
        unclearMarks: [mark],
      },
    });
    const basket = await openBasket();
    act(() => basket.current.incrementUnclearMarkJump(mark.key));
    expect(
      vi.mocked(stageWebAudiobookStudyBasket).mock.lastCall?.[0].collections
        .unclearMarks,
    ).toEqual([{ ...mark, jumpCount: 1 }]);
  });

  it("leaves a failed save pending without re-staging it", async () => {
    vi.mocked(syncWebAudiobookStudyBasket).mockImplementation(
      async (staged) => staged,
    );
    const basket = await openBasket();
    act(() => basket.current.toggleSentenceBookmark(bookmark));
    await elapseSaveWindow();
    await elapseSaveWindow();

    expect(basket.current.bookmarkedSentences).toEqual([
      {
        ...bookmark,
        mediaRevision: identity.mediaRevision,
        transcriptRevision: identity.transcriptRevision,
      },
    ]);
    expect(stageWebAudiobookStudyBasket).toHaveBeenCalledTimes(1);
    expect(syncWebAudiobookStudyBasket).toHaveBeenCalledTimes(1);
  });
});
