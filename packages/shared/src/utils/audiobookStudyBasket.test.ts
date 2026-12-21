import { describe, expect, it } from "vitest";

import {
  acceptAudiobookStudyServerSnapshot,
  acknowledgeAudiobookStudyMutation,
  buildAudiobookStudyScopeId,
  stageAudiobookStudyMutation,
  restoreAudiobookStudyDocument,
  buildAudiobookStudySyncPayload,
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

  it("upgrades an English-only pending document with the original references, position and receipt", () => {
    const document = stageAudiobookStudyMutation({
      ownerScope: "account-a",
      identity,
      previous: null,
      mutationId: "mutation",
      collections: empty,
    });
    const raw = {
      ...document,
      schema: 1,
      collections: {
        ...empty,
        lookupItems: [
          {
            ...bookmark,
            key: "word:straße",
            kind: "word",
            text: "Straße",
            count: 3,
          },
        ],
      },
      removedItems: [{ collection: "lookup_items", key: "phrase:look up" }],
      revivedItems: [{ collection: "lookup_items", key: "word:straße" }],
    };
    const upgraded = restoreAudiobookStudyDocument(raw, "account-a");
    expect(upgraded.pending).toEqual(document.pending);
    const payload = buildAudiobookStudySyncPayload(upgraded);
    expect(payload.lookup_items[0]).toMatchObject({
      key: '["v2","en","word","strasse"]',
      learning_language: "en",
      canonical_text: "strasse",
      text: "Straße",
      count: 3,
      transcript_revision: "transcript-v1",
      start_time: 3,
    });
    expect(payload.revived_items[0].key).toBe(payload.lookup_items[0].key);
    expect(payload.removed_items[0].key).toBe('["v2","en","phrase","look up"]');
    expect(() =>
      restoreAudiobookStudyDocument(
        { ...raw, removedItems: [{ collection: "lookup_items", key: "??" }] },
        "account-a",
      ),
    ).toThrow();
    expect(raw.removedItems[0].key).toBe("phrase:look up");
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
    expect(acknowledged.pending).toEqual(newer.pending);
    expect(acknowledged.collections.bookmarkedSentences).toEqual([]);
    expect(acknowledged.removedItems).toHaveLength(1);
  });
});
