import { describe, expect, it } from "vitest";

import { mediaContext } from "../domains/media";
import { reviewContext } from "../domains/review";
import { sentenceStudyContext } from "../domains/sentenceStudy";
import { comicContext, pdfContext } from "../domains/visual";
import { voicePracticeContext } from "../domains/voicePractice";
import { libraryContext } from "../domains/library";

describe("mediaContext events", () => {
  it("normalizes every replay trigger into one domain event type", () => {
    const baseInput = {
      sourceId: "web:unified-player",
      resource: {
        type: "podcast_episode",
        id: "episode-123",
        title: "First Light",
      },
      segmentIndex: 8,
      startSec: 42.1,
      endSec: 46.8,
      observedAt: "2026-08-24T12:00:00.000Z",
    } as const;

    const button = mediaContext.events.segmentReplayed({
      ...baseInput,
      trigger: "button",
    });
    const keyboard = mediaContext.events.segmentReplayed({
      ...baseInput,
      trigger: "keyboard",
    });
    const seek = mediaContext.events.segmentReplayed({
      ...baseInput,
      trigger: "seek",
    });

    expect([button.type, keyboard.type, seek.type]).toEqual([
      "media.segment_replayed.v1",
      "media.segment_replayed.v1",
      "media.segment_replayed.v1",
    ]);
    expect([
      button.payload?.trigger,
      keyboard.payload?.trigger,
      seek.payload?.trigger,
    ]).toEqual(["button", "keyboard", "seek"]);
    expect(button).toMatchObject({
      domain: "media",
      sourceId: "web:unified-player",
      surfaceId: "web:unified-player",
      observedAt: "2026-08-24T12:00:00.000Z",
      payload: {
        segmentIndex: 8,
        segmentNumber: 9,
        startSec: 42.1,
        endSec: 46.8,
      },
    });
  });

  it("records a normal-player rewind as a time range without inventing a transcript segment", () => {
    const event = mediaContext.events.playbackRewound({
      sourceId: "web:podcast-provider",
      resource: {
        type: "podcast_episode",
        id: "episode-123",
        title: "First Light",
      },
      fromSec: 51.2,
      toSec: 43.7,
      trigger: "skip",
      observedAt: "2026-08-24T12:00:00.000Z",
    });

    expect(event).toMatchObject({
      type: "media.playback_rewound.v1",
      payload: {
        fromSec: 51.2,
        toSec: 43.7,
        rewindSec: 7.5,
        targetBucketSec: 40,
        trigger: "skip",
      },
    });
    expect(event.payload).not.toHaveProperty("segmentIndex");
  });

  it("fails closed for missing provenance, resources, and invalid times", () => {
    const valid = {
      sourceId: "web:unified-player",
      resource: { type: "podcast_episode", id: "episode-123" },
      segmentIndex: 0,
      trigger: "button" as const,
    };

    expect(() =>
      mediaContext.events.segmentReplayed({ ...valid, sourceId: " " }),
    ).toThrow(/source/i);
    expect(() =>
      mediaContext.events.segmentReplayed({
        ...valid,
        resource: { type: "podcast_episode", id: "" },
      }),
    ).toThrow(/resource/i);
    expect(() =>
      mediaContext.events.segmentReplayed({
        ...valid,
        observedAt: "not-a-time",
      }),
    ).toThrow(/observedAt/i);
  });

  it("does not invent a sentence index and protects canonical sentence fields", () => {
    const resource = { type: "podcast_episode", id: "episode-123" };
    const lookup = mediaContext.events.lookup({
      sourceId: "web:unified-player",
      resource,
      term: "dawn",
    });
    const bookmark = mediaContext.events.bookmarkSentence({
      sourceId: "web:unified-player",
      resource,
      sentenceIndex: 8,
      details: { sentenceIndex: 99, segmentNumber: 100, custom: true },
    });

    expect(lookup.payload?.sentenceIndex).toBeUndefined();
    expect(bookmark.payload).toMatchObject({
      sentenceIndex: 8,
      segmentNumber: 9,
      custom: true,
    });
  });
});

describe("libraryContext events", () => {
  it("records an opened item with its originating source", () => {
    expect(
      libraryContext.events.itemOpened({
        sourceId: "web:source-library",
        resource: { type: "comic", id: "comic-1", title: "First Light" },
        librarySource: {
          id: "visual-reading",
          title: "Comics",
          type: "visual-reading",
        },
        mode: "comic",
        observedAt: "2026-08-24T12:00:00.000Z",
      }),
    ).toMatchObject({
      type: "library.item_opened.v1",
      domain: "library",
      payload: {
        librarySource: { title: "Comics" },
        mode: "comic",
      },
    });
  });
});

describe("learning domain events", () => {
  const article = { type: "article", id: "article-1" } as const;

  it("keeps Sentence Study responses semantic and traceable", () => {
    const event = sentenceStudyContext.events.response({
      sourceId: "web:sentence-study",
      resource: article,
      sentenceIndex: 4,
      sentence: "First light arrives.",
      response: "got_it",
      helpStage: 2,
      advances: true,
    });
    expect(event).toMatchObject({
      type: "sentence_study.response.v1",
      domain: "sentence_study",
      payload: {
        sentenceIndex: 4,
        response: "got_it",
        helpStage: 2,
        advances: true,
      },
    });
  });

  it("normalizes Review answers independently from their UI trigger", () => {
    const event = reviewContext.events.answerSubmitted({
      sourceId: "web:sentence-review",
      resource: { type: "review_set", id: "source-1" },
      reviewItemId: 42,
      action: "good",
      kind: "answer",
      reviewMode: "due",
      durationMs: 1480.4,
    });
    expect(event).toMatchObject({
      type: "review.answer_submitted.v1",
      domain: "review",
      payload: {
        reviewItemId: "42",
        action: "good",
        kind: "answer",
        reviewMode: "due",
        durationMs: 1480,
      },
    });
  });

  it("uses domain-specific event types for bounded visual lookups", () => {
    const input = {
      sourceId: "web:visual-reader",
      resource: { type: "pdf", id: "document-1" },
      pageIndex: 2,
      term: "aurora",
      sentence: "An aurora appeared.",
    } as const;
    const pdf = pdfContext.events.lookup(input);
    const comic = comicContext.events.lookup({
      ...input,
      resource: { type: "comic", id: "comic-1" },
    });
    expect(pdf).toMatchObject({
      type: "pdf.lookup.v1",
      payload: { pageIndex: 2, pageNumber: 3 },
    });
    expect(comic.type).toBe("comic.lookup.v1");
  });

  it("captures a Voice Practice response without exposing a UI control name", () => {
    const event = voicePracticeContext.events.response({
      sourceId: "web:voice-practice",
      resource: { type: "voice_practice", id: "dictionary" },
      intention: "huh",
      step: "original",
      prompt: "The first light arrives.",
      sourceWord: "light",
    });
    expect(event).toMatchObject({
      type: "voice.practice_response.v1",
      domain: "voice",
      payload: {
        intention: "huh",
        step: "original",
        sourceWord: "light",
      },
    });
  });
});
