import { describe, expect, it } from "vitest";

import { mediaContext } from "../domains/media";
import type { LookupObservation } from "../../hooks/useWordExplainer";
import { projectLookupObservationToContextEvent } from "../domains/lookup";
import type { ReviewQueueObservation } from "../../hooks/useReviewQueue";
import {
  projectReviewObservationToContextEvent,
  reviewContext,
} from "../domains/review";
import {
  buildSentenceStudyObservationAnalyticsEvent,
  projectSentenceStudyObservationToContextEvent,
  sentenceStudyContext,
  type SentenceStudyObservation,
} from "../domains/sentenceStudy";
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

describe("lookup observations", () => {
  const base = {
    inspectorSessionId: "lookup-session-1",
    sceneKind: "reading",
    term: "tenacious",
    sourceType: "epub",
    resourceId: "epub:book:0",
    sequence: 2,
    observedAt: "2026-08-24T12:00:00.000Z",
  } as const;

  it("projects semantic inspector actions with session provenance", () => {
    const observation = {
      ...base,
      type: "section_viewed",
      section: "usages",
    } satisfies LookupObservation;

    expect(
      projectLookupObservationToContextEvent({
        observation,
        sourceId: "web:lookup-inspector",
      }),
    ).toMatchObject({
      type: "lookup.section_viewed.v1",
      domain: "lookup",
      sourceId: "web:lookup-inspector",
      resource: { type: "epub", id: "epub:book:0" },
      payload: {
        inspectorSessionId: "lookup-session-1",
        sequence: 2,
        sceneKind: "reading",
        term: "tenacious",
        section: "usages",
      },
    });
  });

  it("projects related-term, visualization, and follow-up terminal branches", () => {
    const observations: LookupObservation[] = [
      {
        ...base,
        type: "related_term_selected",
        selectedTerm: "persistent",
        relation: "synonym",
      },
      { ...base, type: "visualization_requested" },
      { ...base, type: "visualization_completed" },
      {
        ...base,
        type: "visualization_failed",
        errorCode: "request_failed",
      },
      {
        ...base,
        type: "follow_up_submitted",
        turnIndex: 2,
        isRetry: false,
      },
      {
        ...base,
        type: "follow_up_failed",
        turnIndex: 2,
        isRetry: true,
        durationMs: 500,
        errorCode: "network_error",
      },
    ];

    expect(
      observations.map(
        (observation) =>
          projectLookupObservationToContextEvent({
            observation,
            sourceId: "web:lookup-inspector",
          }).type,
      ),
    ).toEqual([
      "lookup.related_term_selected.v1",
      "lookup.visualization_requested.v1",
      "lookup.visualization_completed.v1",
      "lookup.visualization_failed.v1",
      "contextual_lookup.follow_up_submitted.v1",
      "contextual_lookup.follow_up_failed.v1",
    ]);
  });

  it("keeps contextual follow-up outcomes distinct from vocabulary outcomes", () => {
    const followUp = projectLookupObservationToContextEvent({
      observation: {
        ...base,
        type: "follow_up_completed",
        turnIndex: 1,
        isRetry: false,
        durationMs: 420,
        responseChars: 180,
      },
      sourceId: "mobile:lookup-inspector",
    });
    const mastery = projectLookupObservationToContextEvent({
      observation: {
        ...base,
        type: "vocabulary_mastery_changed",
        mastered: true,
      },
      sourceId: "mobile:lookup-inspector",
    });

    expect(followUp).toMatchObject({
      type: "contextual_lookup.follow_up_completed.v1",
      domain: "contextual_lookup",
      payload: { turnIndex: 1, responseChars: 180 },
    });
    expect(mastery).toMatchObject({
      type: "vocabulary.mastery_changed.v1",
      domain: "vocabulary",
      payload: { mastered: true },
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

  it("projects Sentence Study workflow observations with ordered session provenance", () => {
    const observation = {
      type: "assistance_requested",
      studySessionId: "study-session-1",
      sequence: 4,
      observedAt: "2026-08-24T12:00:00.000Z",
      sourceType: "epub",
      resourceId: "epub:book:1",
      resourceTitle: "Private chapter title",
      sentenceIndex: 3,
      totalSentences: 12,
      stage: 2,
      reason: "go_deeper",
    } satisfies SentenceStudyObservation;

    expect(
      projectSentenceStudyObservationToContextEvent(
        observation,
        "mobile:sentence-study",
      ),
    ).toMatchObject({
      type: "sentence_study.assistance_requested.v1",
      domain: "sentence_study",
      sourceId: "mobile:sentence-study",
      resource: { type: "epub", id: "epub:book:1" },
      payload: {
        studySessionId: "study-session-1",
        sequence: 4,
        sentenceIndex: 3,
        totalSentences: 12,
        stage: 2,
        reason: "go_deeper",
      },
    });
  });

  it("projects Sentence Study advance, revisit, context, and exit branches", () => {
    const base = {
      studySessionId: "study-session-1",
      observedAt: "2026-08-24T12:00:00.000Z",
      sourceType: "epub",
      resourceId: "epub:book:1",
      sentenceIndex: 3,
      totalSentences: 12,
    } as const;
    const observations: SentenceStudyObservation[] = [
      {
        ...base,
        type: "item_advanced",
        sequence: 6,
        toSentenceIndex: 4,
        reason: "got_it",
        completed: false,
      },
      {
        ...base,
        type: "item_revisited",
        sequence: 7,
        toSentenceIndex: 2,
        reason: "undo",
      },
      { ...base, type: "context_revealed", sequence: 8 },
      {
        ...base,
        type: "session_exited",
        sequence: 9,
        studiedCount: 3,
        reason: "manual_exit",
      },
    ];

    expect(
      observations.map(
        (observation) =>
          projectSentenceStudyObservationToContextEvent(
            observation,
            "web:sentence-study",
          ).type,
      ),
    ).toEqual([
      "sentence_study.item_advanced.v1",
      "sentence_study.item_revisited.v1",
      "sentence_study.context_revealed.v1",
      "sentence_study.session_exited.v1",
    ]);
  });

  it("projects clear and max-stage Sentence Study outcomes", () => {
    const base = {
      studySessionId: "study-session-1",
      observedAt: "2026-08-24T12:00:00.000Z",
      sourceType: "epub",
      resourceId: "epub:book:1",
      sentenceIndex: 3,
      totalSentences: 12,
    } as const;
    const clearResponse = projectSentenceStudyObservationToContextEvent(
      {
        ...base,
        type: "response_recorded",
        sequence: 4,
        response: "clear",
        advances: true,
      },
      "web:sentence-study",
    );
    const maxStageAdvance = projectSentenceStudyObservationToContextEvent(
      {
        ...base,
        type: "item_advanced",
        sequence: 5,
        reason: "max_stage",
        completed: false,
        toSentenceIndex: 4,
      },
      "mobile:sentence-study",
    );

    expect(clearResponse).toMatchObject({
      type: "sentence_study.response.v1",
      payload: { response: "clear", advances: true },
    });
    expect(maxStageAdvance).toMatchObject({
      type: "sentence_study.item_advanced.v1",
      payload: { reason: "max_stage", completed: false },
    });
  });

  it("projects Sentence Study session start and completion", () => {
    const base = {
      studySessionId: "study-session-1",
      observedAt: "2026-08-24T12:00:00.000Z",
      sourceType: "epub",
      resourceId: "epub:book:1",
      sentenceIndex: 3,
      totalSentences: 12,
    } as const;
    const observations: SentenceStudyObservation[] = [
      { ...base, type: "session_started", sequence: 1, resume: true },
      {
        ...base,
        type: "session_completed",
        sequence: 10,
        studiedCount: 12,
      },
    ];

    expect(
      observations.map(
        (observation) =>
          projectSentenceStudyObservationToContextEvent(
            observation,
            "mobile:sentence-study",
          ).type,
      ),
    ).toEqual([
      "sentence_study.session_started.v1",
      "sentence_study.session_completed.v1",
    ]);
  });

  it("builds content-free Sentence Study analytics with deterministic dedupe", () => {
    const observation = {
      type: "response_recorded",
      studySessionId: "study-session-1",
      sequence: 5,
      observedAt: "2026-08-24T12:00:01.000Z",
      sourceType: "epub",
      resourceId: "epub:book:1",
      resourceTitle: "Private chapter title",
      sentenceIndex: 3,
      totalSentences: 12,
      response: "still_unclear",
      helpStage: 2,
      advances: false,
    } satisfies SentenceStudyObservation;

    const event = buildSentenceStudyObservationAnalyticsEvent(
      observation,
      "web",
    );
    expect(event).toMatchObject({
      event_name: "sentence_study_response_recorded",
      source: "web",
      content_id: "epub:book:1",
      session_id: "study-session-1",
      client_event_id:
        "sentence-study-observation-v1:study-session-1:5:response_recorded",
      attributes: {
        sequence: 5,
        sentence_index: 3,
        response: "still_unclear",
        help_stage: 2,
        advances: false,
      },
    });
    expect(JSON.stringify(event)).not.toContain("Private chapter title");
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

  it("projects Review workflow observations into semantic timeline events", () => {
    const base = {
      reviewSessionId: "review-session-1",
      reviewMode: "due",
      sequence: 3,
      observedAt: "2026-08-24T12:00:00.000Z",
      item: {
        id: "42",
        sourceId: "epub:book:1",
        sourceType: "epub",
        sentenceText: "First light arrives.",
      },
    } as const;
    const response = {
      ...base,
      type: "help_responded",
      response: "still_unclear",
      helpStage: 2,
      advances: false,
    } satisfies ReviewQueueObservation;

    expect(
      projectReviewObservationToContextEvent({
        observation: response,
        sourceId: "web:sentence-review",
      }),
    ).toMatchObject({
      type: "review.help_response.v1",
      domain: "review",
      sourceId: "web:sentence-review",
      payload: {
        reviewItemId: "42",
        reviewSessionId: "review-session-1",
        sequence: 3,
        response: "still_unclear",
        helpStage: 2,
        advances: false,
      },
    });

    expect(
      projectReviewObservationToContextEvent({
        observation: {
          ...base,
          type: "help_requested",
          helpStage: 1,
          trigger: "explicit",
        },
        sourceId: "web:sentence-review",
      }),
    ).toMatchObject({
      type: "review.help_requested.v1",
      payload: { helpStage: 1, trigger: "explicit" },
    });

    expect(
      projectReviewObservationToContextEvent({
        observation: {
          ...base,
          type: "context_visibility_changed",
          visible: false,
        },
        sourceId: "web:sentence-review",
      }),
    ).toBeNull();
  });

  it("distinguishes explicit and automatic lookup-term audio in Reading Review", () => {
    const explicit = reviewContext.events.audioPlayed({
      sourceId: "web:reading-review",
      resource: { type: "article", id: "article-1" },
      reviewItemId: "reading-item-1",
      reviewMode: "reading",
      reviewSessionId: "reading-session-1",
      sequence: 4,
      target: "lookup_term",
      trigger: "explicit",
    });
    const automatic = reviewContext.events.audioPlayed({
      sourceId: "mobile:reading-review",
      resource: { type: "article", id: "article-1" },
      reviewItemId: "reading-item-1",
      reviewMode: "reading",
      reviewSessionId: "reading-session-1",
      sequence: 5,
      target: "lookup_term",
      trigger: "auto",
    });

    expect(explicit).toMatchObject({
      type: "review.audio_played.v1",
      payload: {
        reviewMode: "reading",
        target: "lookup_term",
        trigger: "explicit",
      },
    });
    expect(automatic.payload).toMatchObject({
      target: "lookup_term",
      trigger: "auto",
    });
  });

  it("supports lifecycle events for non-Sentence Review modes", () => {
    const started = reviewContext.events.sessionStarted({
      sourceId: "web:podcast-review",
      reviewSessionId: "podcast-session-1",
      reviewMode: "podcast",
      sequence: 1,
      initialItemCount: 3,
    });
    const completed = reviewContext.events.sessionCompleted({
      sourceId: "mobile:reading-review",
      reviewSessionId: "reading-session-1",
      reviewMode: "reading",
      sequence: 6,
      reviewedItemCount: 1,
    });
    const exited = reviewContext.events.sessionExited({
      sourceId: "web:podcast-review",
      reviewSessionId: "podcast-session-1",
      reviewMode: "podcast",
      sequence: 7,
      reviewedItemCount: 2,
      reason: "route_exit",
    });

    expect(started).toMatchObject({
      type: "review.session_started.v1",
      payload: { reviewMode: "podcast", initialItemCount: 3 },
    });
    expect(completed).toMatchObject({
      type: "review.session_completed.v1",
      payload: { reviewMode: "reading", reviewedItemCount: 1 },
    });
    expect(exited).toMatchObject({
      type: "review.session_exited.v1",
      payload: {
        reviewMode: "podcast",
        reviewedItemCount: 2,
        reason: "route_exit",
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
