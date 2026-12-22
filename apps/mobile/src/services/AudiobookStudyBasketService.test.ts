import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalAudiobookStudyDocument } from "@noquitlingo/shared";

const mocks = vi.hoisted(() => ({
  activeScope: "account-a",
  runtimeCurrent: true,
  randomUUID: vi.fn(() => "mutation-1"),
  saveRemote: vi.fn(),
  getRemote: vi.fn(),
  stageLocal: vi.fn(),
  getLocal: vi.fn(),
  acknowledge: vi.fn(),
  storeServer: vi.fn(),
}));

vi.mock("expo-crypto", () => ({ randomUUID: mocks.randomUUID }));
vi.mock("@noquitlingo/api", () => ({
  ApiError: class ApiError extends Error {
    status = 500;
  },
  authService: {
    captureRuntimeGuard: () => () => mocks.runtimeCurrent,
  },
  studyBasketApi: {
    save: mocks.saveRemote,
    get: mocks.getRemote,
  },
}));
vi.mock("../lib/persistenceScope", () => ({
  getActiveMobilePersistenceScope: vi.fn(async () => ({
    scopeId: mocks.activeScope,
  })),
}));
vi.mock("./AudiobookDownloadService", () => ({
  audiobookDownloadService: {
    stageStudyDocument: mocks.stageLocal,
    getStudyDocument: mocks.getLocal,
    acknowledgeStudyDocument: mocks.acknowledge,
    storeServerStudyDocument: mocks.storeServer,
  },
}));

import { audiobookStudyBasketService } from "./AudiobookStudyBasketService";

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
    bookmarkedSentences: [],
    unclearMarks: [],
  },
};
const response = {
  version: 3,
  content_id: pending.scopeId,
  source_type: "audiobook",
  mutation_id: "mutation-1",
  lookup_items: [],
  bookmarked_sentences: [],
  unclear_marks: [],
};
const acknowledged: LocalAudiobookStudyDocument = {
  ...pending,
  serverVersion: 3,
  pending: null,
};

describe("AudiobookStudyBasketService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.activeScope = "account-a";
    mocks.runtimeCurrent = true;
    mocks.stageLocal.mockResolvedValue(pending);
    mocks.saveRemote.mockResolvedValue(response);
    mocks.acknowledge.mockResolvedValue(acknowledged);
  });

  it("stages before syncing the same idempotent mutation", async () => {
    const staged = await audiobookStudyBasketService.stage({
      identity,
      collections: pending.collections,
    });
    const result = await audiobookStudyBasketService.sync(staged);

    expect(mocks.stageLocal).toHaveBeenCalledWith({
      scopeId: "account-a",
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
    expect(result).toBe(acknowledged);
  });

  it("rejects a stale owner before writing local learning data", async () => {
    mocks.activeScope = "account-b";

    await expect(
      audiobookStudyBasketService.stage({
        scopeId: "account-a",
        identity,
        collections: pending.collections,
      }),
    ).rejects.toMatchObject({ name: "AbortError", code: "account_changed" });
    expect(mocks.stageLocal).not.toHaveBeenCalled();
  });

  it("fences a late server acknowledgement after account handoff", async () => {
    mocks.saveRemote.mockImplementation(async () => {
      mocks.activeScope = "account-b";
      return response;
    });

    const result = await audiobookStudyBasketService.sync(pending);

    expect(result).toBe(pending);
    expect(mocks.acknowledge).not.toHaveBeenCalled();
  });
});
