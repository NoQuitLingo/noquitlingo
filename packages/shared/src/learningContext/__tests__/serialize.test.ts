import { beforeEach, describe, expect, it } from "vitest";

import { serializeLearningContextForAI } from "../serialize";
import {
  clearLearningContextForTest,
  emitLearningContextEvent,
  getLearningContextSnapshot,
  upsertLearningContextSource,
} from "../store";
import type { LearningContextSurface } from "../types";

const readingSurface: LearningContextSurface = {
  id: "web:reading",
  platform: "web",
  kind: "reading",
  title: "Article",
  priority: 20,
  updatedAt: "2026-06-28T00:00:00.000Z",
  resource: {
    type: "article",
    id: "article-1",
    title: "Article",
  },
  focus: {
    type: "reading",
    sentenceCount: 20,
    visibleRange: { start: 0, end: 20 },
    sentences: Array.from({ length: 20 }, (_, index) => ({
      index,
      text: `Sentence ${index} ${"x".repeat(20)}`,
    })),
    selectedLookup: {
      term: "stumbled",
      sentenceIndex: 3,
      sentenceText: "Sentence 3 stumbled.",
    },
    recentLookups: [2, 5, 1, 4, 3].map((day) => ({
      term: `lookup-${day}`,
      createdAt: `2026-06-0${day}T00:00:00.000Z`,
    })),
  },
  metadata: {
    rawHtml: "<p>unsafe</p>",
  },
};

describe("serializeLearningContextForAI", () => {
  beforeEach(() => {
    clearLearningContextForTest();
  });

  it("serializes route, active surface, playing companions and recent events", () => {
    upsertLearningContextSource("web:route", {
      surface: {
        id: "web:route",
        platform: "web",
        kind: "route",
        priority: 0,
        updatedAt: "2026-06-28T00:00:00.000Z",
        focus: {
          type: "route",
          pathname: "/reading",
          search: { source_id: "article-1", token: "secret" },
          routeKind: "reading",
        },
      },
    });
    upsertLearningContextSource("web:reading", {
      surface: readingSurface,
      role: "primary",
      attention: "focused",
    });
    upsertLearningContextSource("web:podcast-provider", {
      surface: {
        id: "web:podcast-provider",
        platform: "web",
        kind: "global_media",
        title: "Episode",
        priority: 5,
        updatedAt: "2026-06-28T00:00:00.000Z",
        focus: {
          type: "global_media",
          playback: { isPlaying: true, positionSec: 8 },
          currentEpisode: { id: "episode-1", title: "Episode" },
          liveCaption: {
            partialText: "Live partial",
            recentText: ["A", "B", "C", "D", "E", "F"],
          },
        },
      },
      role: "companion",
      attention: "background",
    });
    emitLearningContextEvent({
      type: "reading.lookup.v1",
      surfaceId: "web:reading",
      resource: { type: "article", id: "article-1" },
      payload: {
        term: "stumbled",
        access_token: "secret",
      },
    });

    const payload = serializeLearningContextForAI(getLearningContextSnapshot());

    expect(payload.route?.pathname).toBe("/reading");
    expect(payload.active?.kind).toBe("reading");
    expect(
      payload.companions.some((surface) => surface.kind === "global_media"),
    ).toBe(true);
    expect(payload.recentEvents[0]?.type).toBe("reading.lookup.v1");

    const json = JSON.stringify(payload).toLowerCase();
    expect(json).not.toContain("token");
    expect(json).not.toContain("rawhtml");
    expect(() => JSON.stringify(payload)).not.toThrow();
  });

  it("applies reading and global caption bounds", () => {
    upsertLearningContextSource("web:reading", {
      surface: readingSurface,
      role: "primary",
      attention: "focused",
    });

    const payload = serializeLearningContextForAI(getLearningContextSnapshot());
    const activeFocus =
      payload.active?.focus?.type === "reading" ? payload.active.focus : null;

    expect(activeFocus?.sentences).toHaveLength(10);
    expect(activeFocus?.recentLookups?.map((lookup) => lookup.term)).toEqual([
      "lookup-5",
      "lookup-4",
      "lookup-3",
    ]);
  });
});
