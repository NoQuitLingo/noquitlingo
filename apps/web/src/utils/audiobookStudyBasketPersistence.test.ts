import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalAudiobookStudyDocument } from "@noquitlingo/shared";

const mocks = vi.hoisted(() => ({
  activeScope: "account-a",
  runtimeCurrent: true,
  saveRemote: vi.fn(),
  getRemote: vi.fn(),
  stageLocal: vi.fn(),
  getLocal: vi.fn(),
  acknowledge: vi.fn(),
  storeServer: vi.fn(),
  eventId: vi.fn(() => "mutation-1"),
}));

vi.mock("@noquitlingo/api", () => ({
  ApiError: class ApiError extends Error {
    status = 500;
  },
  authService: {
    getSessionScope: () => mocks.activeScope,
    captureRuntimeGuard: () => () => mocks.runtimeCurrent,
  },
  studyBasketApi: {
    save: mocks.saveRemote,
    get: mocks.getRemote,
  },
}));

vi.mock("./audiobookDownloads", () => ({
  acknowledgeLocalAudiobookStudyDocument: mocks.acknowledge,
  createAudiobookProgressEventId: mocks.eventId,
  getLocalAudiobookStudyDocument: mocks.getLocal,
  stageLocalAudiobookStudyDocument: mocks.stageLocal,
  storeServerAudiobookStudyDocument: mocks.storeServer,
}));

import {
  stageWebAudiobookStudyBasket,
  syncWebAudiobookStudyBasket,
} from "./audiobookStudyBasketPersistence";

const identity = {
  bookId: "rss-book",
  origin: "remote" as const,
  chapterId: "atrk-1",
  mediaRevision: "media-1",
  transcriptRevision: "transcript-1",
};

const pending: LocalAudiobookStudyDocument = {
  schema: 2,
  ownerScope: "account-a",
  scopeId: "audiobook-chapter-v1|remote|8:rss-book|6:atrk-1",
  identity,
  serverVersion: 2,
  localSequence: 3,
  localUpdatedAt: 3,
  pending: { mutationId: "mutation-1", sequence: 3, basisVersion: 2 },
  removedItems: [],
  revivedItems: [],
  collections: {
    lookupItems: [],
    bookmarkedSentences: [
      {
        key: "bookmark:a",
        sentence: "Sentence A",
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
};

const response = {
  version: 3,
  content_id: pending.scopeId,
  source_type: "audiobook",
  mutation_id: "mutation-1",
  lookup_items: [],
  bookmarked_sentences: [
    {
      key: "bookmark:a",
      sentence: "Sentence A",
      sentence_index: 1,
      source_id: "stable:1",
      chapter_id: "atrk-1",
      media_revision: "media-1",
      transcript_revision: "transcript-1",
      start_time: 1,
      end_time: 2,
    },
  ],
  unclear_marks: [],
};

const acknowledged: LocalAudiobookStudyDocument = {
  ...pending,
  serverVersion: 3,
  pending: null,
};

describe("audiobookStudyBasketPersistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.activeScope = "account-a";
    mocks.runtimeCurrent = true;
    mocks.stageLocal.mockResolvedValue(pending);
    mocks.saveRemote.mockResolvedValue(response);
    mocks.acknowledge.mockResolvedValue(acknowledged);
  });

  it("stages account-scoped learning data before network sync", async () => {
    const staged = await stageWebAudiobookStudyBasket({
      ownerScope: "account-a",
      identity,
      collections: pending.collections,
    });
    const synced = await syncWebAudiobookStudyBasket(staged);

    expect(mocks.stageLocal).toHaveBeenCalledWith({
      ownerScope: "account-a",
      identity,
      collections: pending.collections,
      mutationId: "mutation-1",
    });
    expect(mocks.saveRemote).toHaveBeenCalledWith(
      "audiobook",
      pending.scopeId,
      expect.objectContaining({
        base_version: 2,
        mutation_id: "mutation-1",
      }),
    );
    expect(synced).toBe(acknowledged);
  });

  it("fences staging after an account switch", async () => {
    mocks.activeScope = "account-b";

    await expect(
      stageWebAudiobookStudyBasket({
        ownerScope: "account-a",
        identity,
        collections: pending.collections,
      }),
    ).rejects.toMatchObject({ name: "AbortError", code: "account_changed" });
    expect(mocks.stageLocal).not.toHaveBeenCalled();
  });

  it("does not publish an acknowledgement after runtime handoff", async () => {
    mocks.saveRemote.mockImplementation(async () => {
      mocks.activeScope = "account-b";
      return response;
    });

    const result = await syncWebAudiobookStudyBasket(pending);

    expect(result).toBe(pending);
    expect(mocks.acknowledge).not.toHaveBeenCalled();
  });
});
