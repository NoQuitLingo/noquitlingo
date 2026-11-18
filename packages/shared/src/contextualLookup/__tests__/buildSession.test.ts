import { describe, expect, it } from "vitest";

import type {
  ActivitySnapshotV1,
  ActivityState,
  CurrentActivityContextV1,
} from "../../currentActivity";
import {
  freezeContextualLookupSession,
  normalizeContextualLookupSentence,
} from "../buildSession";
import type { ContextualLookupSceneKind, OpenLookupInput } from "../contracts";

const NOW = "2026-07-27T00:00:00.000Z";

function activity(
  domain: string,
  state: ActivityState,
  resourceId = "resource-1",
): ActivitySnapshotV1 {
  return {
    domain,
    activity: domain === "media" ? "listening" : "studying",
    source: {
      producerId: "test-runtime",
      sourceId: `test:${domain}`,
      platform: "web",
      role: "primary",
      attention: "focused",
    },
    updatedAt: NOW,
    resource: { type: domain, id: resourceId, title: "Current resource" },
    state,
  };
}

function context(
  primary?: ActivitySnapshotV1,
  companions: ActivitySnapshotV1[] = [],
): CurrentActivityContextV1 {
  return {
    version: 1,
    revision: 1,
    generatedAt: NOW,
    ongoing: { primary, companions },
    recent: [
      {
        id: "action-1",
        kind: "action",
        type: "reading.lookup_opened.v1",
        domain: "reading",
        startedAt: NOW,
        updatedAt: NOW,
        payload: {
          sentence: "unrelated recent action",
          rawHtml: "<p>unsafe</p>",
          accessToken: "secret",
        },
      },
    ],
    freshness: { updatedAt: NOW, stale: false, staleSourceIds: [] },
  };
}

function baseInput(
  sceneKind: ContextualLookupSceneKind = "reading",
): OpenLookupInput {
  return {
    text: "Opaque",
    keyWord: "opaque",
    sentence: "The clicked sentence is authoritative.",
    sceneKind,
    source: {
      sourceType: sceneKind === "reading" ? "epub" : sceneKind,
      resourceId: "resource-1",
      sourceId: "resource-1:locator",
      sourceTitle: "Book",
      chapterTitle: "Chapter",
    },
    location: { sentenceIndex: 12 },
    lookupOrigin: { sourceTerm: "opacity", relation: "related_term" },
  };
}

function readingState(count = 20): ActivityState {
  return {
    type: "reading",
    mode: "article",
    sentences: Array.from({ length: count }, (_, index) => ({
      index,
      text: `Reading sentence ${index}.`,
    })),
    currentSentence: { index: 2, text: "Stale current sentence." },
    selectedLookup: {
      term: "stale",
      sentenceIndex: 2,
      sentenceText: "Stale selected lookup sentence.",
    },
  };
}

describe("freezeContextualLookupSession", () => {
  it("lets direct click data override a stale active selected lookup", () => {
    const session = freezeContextualLookupSession(
      baseInput(),
      context(activity("reading", readingState())),
    );

    expect(session?.context.target.text).toBe("opaque");
    expect(session?.context.selection.sentence).toBe(
      "The clicked sentence is authoritative.",
    );
    expect(session?.context.selection.sentence_index).toBe(12);
    expect(session?.context.target.lookup_origin).toEqual({
      source_term: "opacity",
      relation: "related_term",
    });
    expect(JSON.stringify(session)).not.toContain("Stale selected lookup");
  });

  it("uses only the matching primary Activity, never companions or behaviors", () => {
    const companion = activity(
      "reading",
      {
        type: "reading",
        sentences: [{ index: 0, text: "Companion secret sentence." }],
      },
      "resource-2",
    );
    const session = freezeContextualLookupSession(
      baseInput(),
      context(activity("reading", readingState()), [companion]),
    );
    const json = JSON.stringify(session);

    expect(json).not.toContain("Companion secret sentence");
    expect(json).not.toContain("unrelated recent behavior");
    expect(json.toLowerCase()).not.toContain("rawhtml");
    expect(json.toLowerCase()).not.toContain("accesstoken");
  });

  it("falls back to the direct minimum when active resource does not match", () => {
    const session = freezeContextualLookupSession(
      baseInput(),
      context(activity("reading", readingState(), "another-resource")),
    );

    expect(session?.context.scene.snippets).toHaveLength(1);
    expect(session?.context.scene.snippets[0]?.text).toBe(
      "The clicked sentence is authoritative.",
    );
  });

  it.each([
    ["reading", "reading", readingState(30), 10],
    [
      "podcast",
      "media",
      {
        type: "media",
        sourceType: "podcast",
        playback: { isPlaying: true, positionSec: 10 },
        surroundingSegments: Array.from({ length: 12 }, (_, index) => ({
          index,
          startSec: index,
          endSec: index + 0.5,
          text: `Podcast segment ${index}.`,
        })),
      },
      7,
    ],
    [
      "audiobook",
      "media",
      {
        type: "media",
        sourceType: "audiobook",
        playback: { isPlaying: false, positionSec: 10 },
        surroundingSegments: Array.from({ length: 12 }, (_, index) => ({
          index,
          text: `Audiobook segment ${index}.`,
        })),
      },
      7,
    ],
    [
      "sentence_study",
      "sentence_study",
      {
        type: "sentence_study",
        sentences: Array.from({ length: 8 }, (_, index) => ({
          index,
          text: `Study sentence ${index}.`,
        })),
      },
      3,
    ],
    [
      "review",
      "review",
      {
        type: "review",
        sentences: [
          { index: 0, text: "Review sentence." },
          { index: 1, text: "Must be trimmed." },
        ],
      },
      1,
    ],
    [
      "pdf",
      "pdf",
      { type: "pdf", pageIndex: 4, region: { text: "PDF region." } },
      1,
    ],
    [
      "comic",
      "comic",
      { type: "comic", pageIndex: 5, region: { text: "Comic OCR region." } },
      1,
    ],
  ] as const)(
    "bounds %s scene windows",
    (sceneKind, activityDomain, state, expectedCount) => {
      const input = baseInput(sceneKind);
      input.contextWindow = Array.from({ length: 20 }, (_, index) => ({
        index,
        text: `Direct ${sceneKind} snippet ${index}.`,
      }));
      input.location = {
        ...(sceneKind === "podcast" || sceneKind === "audiobook"
          ? { segmentIndex: 12, positionSeconds: 12 }
          : sceneKind === "pdf" || sceneKind === "comic"
            ? { pageIndex: 4 }
            : { sentenceIndex: 12 }),
      };

      const session = freezeContextualLookupSession(
        input,
        context(activity(activityDomain, state as ActivityState)),
      );

      expect(session?.context.scene.snippets).toHaveLength(expectedCount);
      expect(
        session?.context.scene.snippets.some(
          (entry) => entry.text === "The clicked sentence is authoritative.",
        ),
      ).toBe(true);
    },
  );

  it("creates a different key for the same term at another sentence, page, or time", () => {
    const active = context(activity("reading", readingState()));
    const first = freezeContextualLookupSession(baseInput(), active);
    const secondInput = baseInput();
    secondInput.sentence = "Another sentence.";
    secondInput.location = {
      sentenceIndex: 13,
      pageIndex: 2,
      positionSeconds: 9.2,
    };
    const second = freezeContextualLookupSession(secondInput, active);

    expect(first?.key).not.toBe(second?.key);
  });

  it("deep-freezes the complete session", () => {
    const session = freezeContextualLookupSession(
      baseInput(),
      context(activity("reading", readingState())),
    );

    expect(Object.isFrozen(session)).toBe(true);
    expect(Object.isFrozen(session?.context)).toBe(true);
    expect(Object.isFrozen(session?.context.scene)).toBe(true);
    expect(Object.isFrozen(session?.context.scene.snippets)).toBe(true);
    expect(Object.isFrozen(session?.context.scene.snippets[0])).toBe(true);
  });

  it("drops arbitrary unsafe fields and enforces text budgets", () => {
    const longText = ` \n${"x".repeat(2000)}\t `;
    const input = {
      ...baseInput(),
      sentence: longText,
      contextWindow: Array.from({ length: 20 }, (_, index) => ({
        index,
        text: longText,
        rawHtml: "<script>unsafe</script>",
        access_token: "secret",
      })),
      source: {
        ...baseInput().source,
        metadata: { rawHtml: "unsafe" },
      },
    } as OpenLookupInput;
    const session = freezeContextualLookupSession(
      input,
      context(activity("reading", readingState(30))),
    );
    const sceneChars =
      session?.context.scene.snippets.reduce(
        (total, entry) => total + entry.text.length,
        0,
      ) || 0;
    const json = JSON.stringify(session).toLowerCase();

    const boundedSentence = `${"x".repeat(1199)}…`;
    expect(session?.context.selection.sentence).toBe(boundedSentence);
    expect(normalizeContextualLookupSentence(longText)).toBe(boundedSentence);
    expect(
      session?.context.scene.snippets.every(
        (entry) => entry.text.length <= 600,
      ),
    ).toBe(true);
    expect(sceneChars).toBeLessThanOrEqual(4000);
    expect(json).not.toContain("rawhtml");
    expect(json).not.toContain("access_token");
    expect(json).not.toContain("<script>");
  });

  it("returns null without a sentence or valid scene window", () => {
    expect(
      freezeContextualLookupSession(
        { text: "opaque" },
        context(
          activity("navigation", {
            type: "navigation",
            view: "home",
            continueItems: [],
            sourcePreviews: [],
          }),
        ),
      ),
    ).toBeNull();
  });
});
