import { describe, expect, it } from "vitest";

import { freezeContextualLookupSession } from "../../contextualLookup";
import {
  createFocusedSentenceLearningContextSurface,
  createMediaLearningContextSurface,
  createReadingLearningContextSurface,
  createVisualTextRegionLearningContextSurface,
} from "../surfaceBuilders";
import type {
  LearningContextPlatform,
  LearningContextSceneKind,
  LearningContextSnapshot,
  LearningContextSurface,
} from "../types";

const now = "2026-07-27T00:00:00.000Z";

function makeSurface(
  platform: LearningContextPlatform,
  kind: LearningContextSceneKind,
): LearningContextSurface {
  const base = {
    id: `${platform}:${kind}`,
    platform,
    title: `${kind} title`,
    priority: 50,
    updatedAt: now,
    resource: {
      type:
        kind === "podcast"
          ? "podcast_episode"
          : kind === "audiobook"
            ? "audiobook_chapter"
            : kind === "review"
              ? "review_set"
              : kind === "reading" || kind === "sentence_study"
                ? "article"
                : kind,
      id: `${kind}-resource`,
      title: `${kind} title`,
    },
  } as const;

  if (kind === "reading") {
    return createReadingLearningContextSurface({
      ...base,
      sentences: Array.from({ length: 24 }, (_, index) => `Sentence ${index}.`),
      selectedLookup: {
        term: "word",
        sentenceIndex: 12,
        sentenceText: "Sentence 12.",
      },
    })!;
  }
  if (kind === "podcast" || kind === "audiobook") {
    return createMediaLearningContextSurface({
      ...base,
      sourceType: kind,
      playback: { isPlaying: true, positionSec: 12 },
      activeSegmentIndex: 12,
      segments: Array.from({ length: 24 }, (_, index) => ({
        index,
        text: `Segment ${index}.`,
        startSeconds: index,
        endSeconds: index + 0.8,
      })),
    })!;
  }
  if (kind === "sentence_study" || kind === "review") {
    return createFocusedSentenceLearningContextSurface({
      ...base,
      kind,
      sentences: Array.from({ length: 8 }, (_, index) => `Sentence ${index}.`),
      currentSentenceIndex: 4,
    })!;
  }
  return createVisualTextRegionLearningContextSurface({
    ...base,
    kind,
    pageIndex: 5,
    regionText: `${kind} focused region.`,
  })!;
}

function snapshot(surface: LearningContextSurface): LearningContextSnapshot {
  return {
    version: 1,
    updatedAt: now,
    activeSurface: surface,
    surfaces: [surface],
    recentEvents: [],
  };
}

const expectedWindows: Record<LearningContextSceneKind, number> = {
  reading: 10,
  podcast: 7,
  audiobook: 7,
  sentence_study: 3,
  review: 1,
  pdf: 1,
  comic: 1,
};

describe("reading lookup history context", () => {
  it("keeps only the latest three lookups", () => {
    const surface = createReadingLearningContextSurface({
      id: "web:reading-history",
      platform: "web",
      resource: { type: "article", id: "article-1" },
      sentences: ["A sentence."],
      recentLookups: [2, 5, 1, 4, 3].map((day) => ({
        term: `lookup-${day}`,
        sentenceText: `Lookup sentence ${day}.`,
        createdAt: `2026-07-0${day}T00:00:00.000Z`,
      })),
    });

    expect(
      surface?.focus?.type === "reading"
        ? surface.focus.recentLookups?.map((lookup) => lookup.term)
        : [],
    ).toEqual(["lookup-5", "lookup-4", "lookup-3"]);
  });
});

describe("review current context", () => {
  it("keeps session, workflow phase, context visibility, and help depth", () => {
    const surface = createFocusedSentenceLearningContextSurface({
      id: "web:sentence-review",
      platform: "web",
      kind: "review",
      resource: { type: "review_set", id: "review-item-42" },
      sentences: ["First light arrives."],
      session: {
        id: "review-session-1",
        current: 2,
        total: 8,
        mode: "due",
      },
      review: {
        phase: "assistance",
        selectedAction: "forgot",
        contextVisible: true,
      },
      help: { active: true, stage: 3, loading: false },
    });

    expect(surface?.focus).toMatchObject({
      type: "review",
      session: {
        id: "review-session-1",
        current: 2,
        total: 8,
        mode: "due",
      },
      review: {
        phase: "assistance",
        selectedAction: "forgot",
        contextVisible: true,
      },
      help: { active: true, stage: 3, loading: false },
    });
  });
});

describe.each(["web", "mobile"] as const)(
  "%s contextual lookup scene fixtures",
  (platform) => {
    it.each([
      "reading",
      "sentence_study",
      "podcast",
      "audiobook",
      "review",
      "pdf",
      "comic",
    ] as const)("freezes a bounded %s request contract", (kind) => {
      const surface = makeSurface(platform, kind);
      const session = freezeContextualLookupSession(
        {
          text: "word",
          sentence:
            kind === "pdf" || kind === "comic"
              ? `${kind} focused region.`
              : kind === "podcast" || kind === "audiobook"
                ? "Segment 12."
                : kind === "reading"
                  ? "Sentence 12."
                  : "Sentence 4.",
          sceneKind: kind,
          source: {
            sourceType: kind,
            resourceId: `${kind}-resource`,
            sourceId: `${kind}-resource:locator`,
          },
          location:
            kind === "pdf" || kind === "comic"
              ? { pageIndex: 5 }
              : kind === "podcast" || kind === "audiobook"
                ? { segmentIndex: 12, positionSeconds: 12 }
                : { sentenceIndex: kind === "reading" ? 12 : 4 },
        },
        snapshot(surface),
      );

      expect(session?.context.scene.kind).toBe(kind);
      expect(session?.context.scene.snippets).toHaveLength(
        expectedWindows[kind],
      );
      expect(session?.context.source?.id).toBe(`${kind}-resource`);
      expect(session?.context.source?.locator_id).toBe(
        `${kind}-resource:locator`,
      );
      expect(Object.isFrozen(session?.context.scene.snippets)).toBe(true);
    });
  },
);
