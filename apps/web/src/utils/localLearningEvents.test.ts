import { beforeEach, describe, expect, it, vi } from "vitest";

const { learningStateAdapterMock } = vi.hoisted(() => ({
  learningStateAdapterMock: {
    logVocabularyLookup: vi.fn(),
  },
}));

vi.mock("./learningStateAdapter", () => learningStateAdapterMock);

import { recordDesktopLocalLookupEvent } from "./localLearningEvents";

describe("localLearningEvents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    learningStateAdapterMock.logVocabularyLookup.mockResolvedValue({
      status: "logged",
      id: 1,
    });
  });

  it("records lookup through the shared vocabulary API adapter", async () => {
    await expect(
      recordDesktopLocalLookupEvent({
        sourceType: "plain_text",
        sourceId: "plain_text:item-1:0",
        word: "offline",
        contextSentence: "Offline reading works.",
        sourceTitle: "Example Book",
        chapterTitle: "Chapter Two",
        sentenceIndex: 2,
      }),
    ).resolves.toBe(true);

    expect(learningStateAdapterMock.logVocabularyLookup).toHaveBeenCalledWith(
      expect.objectContaining({
        clientMutationId: expect.stringMatching(/^lookup_event_/),
        source_type: "plain_text",
        source_id: "plain_text:item-1:0",
        word: "offline",
        context_sentence: "Offline reading works.",
        source_title: "Example Book",
        chapter_title: "Chapter Two",
        sentence_index: 2,
      }),
    );
  });
});
