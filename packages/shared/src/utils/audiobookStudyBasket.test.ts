import { describe, expect, it } from "vitest";

import {
  acceptAudiobookStudyServerSnapshot,
  acknowledgeAudiobookStudyMutation,
  buildAudiobookStudyScopeId,
  stageAudiobookStudyMutation,
  type AudiobookStudyCollections,
  type AudiobookStudyIdentity,
} from "./audiobookStudyBasket";

const identity: AudiobookStudyIdentity = {
  bookId: "rss-book",
  origin: "remote",
  chapterId: "atrk_stable",
  mediaRevision: "media-v1",
  transcriptRevision: "transcript-v1",
};

const empty: AudiobookStudyCollections = {
  lookupItems: [],
  bookmarkedSentences: [],
  unclearMarks: [],
};

const bookmark = {
  key: "bookmark:segment-1",
  sentence: "A retained sentence.",
  sentenceIndex: 1,
  sourceId: "source-1",
  chapterId: identity.chapterId,
  mediaRevision: identity.mediaRevision,
  transcriptRevision: identity.transcriptRevision,
  startTime: 3,
  endTime: 5,
};

describe("audiobook study basket state", () => {
  it("scopes by stable chapter rather than display order or revision", () => {
    const revisedIdentity: AudiobookStudyIdentity = {
      ...identity,
      mediaRevision: "media-v2",
      transcriptRevision: "transcript-v2",
    };
    expect(buildAudiobookStudyScopeId(identity)).toBe(
      buildAudiobookStudyScopeId(revisedIdentity),
    );
    expect(buildAudiobookStudyScopeId(identity)).not.toBe(
      buildAudiobookStudyScopeId({ ...identity, chapterId: "atrk_other" }),
    );
  });

  it("retains explicit remove tombstones and marks intentional revival", () => {
    const accepted = acceptAudiobookStudyServerSnapshot({
      ownerScope: "account-a",
      identity,
      server: {
        version: 1,
        collections: { ...empty, bookmarkedSentences: [bookmark] },
      },
      now: 1,
    });
    const removed = stageAudiobookStudyMutation({
      previous: accepted,
      ownerScope: "account-a",
      identity,
      collections: empty,
      mutationId: "remove-1",
      now: 2,
    });
    expect(removed.removedItems).toEqual([
      { collection: "bookmarked_sentences", key: bookmark.key },
    ]);

    const revived = stageAudiobookStudyMutation({
      previous: removed,
      ownerScope: "account-a",
      identity,
      collections: { ...empty, bookmarkedSentences: [bookmark] },
      mutationId: "revive-1",
      now: 3,
    });
    expect(revived.removedItems).toEqual([]);
    expect(revived.revivedItems).toEqual([
      { collection: "bookmarked_sentences", key: bookmark.key },
    ]);
  });

  it("does not let a late ACK erase a newer local removal", () => {
    const first = stageAudiobookStudyMutation({
      previous: null,
      ownerScope: "account-a",
      identity,
      collections: { ...empty, bookmarkedSentences: [bookmark] },
      mutationId: "add-1",
      now: 1,
    });
    const newer = stageAudiobookStudyMutation({
      previous: first,
      ownerScope: "account-a",
      identity,
      collections: empty,
      mutationId: "remove-2",
      now: 2,
    });

    const acknowledged = acknowledgeAudiobookStudyMutation({
      record: newer,
      mutationId: "add-1",
      server: {
        version: 1,
        collections: { ...empty, bookmarkedSentences: [bookmark] },
      },
      now: 3,
    });

    expect(acknowledged.pending?.mutationId).toBe("remove-2");
    expect(acknowledged.pending?.basisVersion).toBe(1);
    expect(acknowledged.collections.bookmarkedSentences).toEqual([]);
    expect(acknowledged.removedItems).toHaveLength(1);
  });
});
