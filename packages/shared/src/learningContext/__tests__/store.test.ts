import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearLearningContextForTest,
  emitLearningContextEvent,
  getLearningContextSnapshot,
  removeLearningContextSource,
  subscribeLearningContext,
  upsertLearningContextSource,
} from "../store";
import type { LearningContextSurface } from "../types";

const makeSurface = (
  overrides: Partial<LearningContextSurface> = {},
): LearningContextSurface => ({
  id: overrides.id || "surface",
  platform: "web",
  kind: overrides.kind || "reading",
  title: overrides.title || "Demo",
  priority: overrides.priority ?? 10,
  updatedAt: overrides.updatedAt || "2026-06-28T00:00:00.000Z",
  focus:
    overrides.focus ||
    ({
      type: "reading",
      sentenceCount: 3,
      visibleRange: { start: 0, end: 2 },
      sentences: [
        {
          index: 0,
          text: "First sentence.",
        },
      ],
    } as const),
  resource: overrides.resource,
  metadata: overrides.metadata,
});

describe("learningContext store", () => {
  beforeEach(() => {
    clearLearningContextForTest();
  });

  it("upserts and removes sources idempotently", () => {
    upsertLearningContextSource("web:reading", makeSurface());

    expect(getLearningContextSnapshot().activeSurface?.kind).toBe("reading");
    expect(getLearningContextSnapshot().surfaces).toHaveLength(1);

    removeLearningContextSource("web:reading");
    removeLearningContextSource("web:reading");

    expect(getLearningContextSnapshot().surfaces).toHaveLength(0);
  });

  it("keeps snapshot identity and skips notify when signature is unchanged", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeLearningContext(listener);

    upsertLearningContextSource("web:reading", {
      surface: makeSurface(),
      signature: "article:0:2:none",
    });

    const first = getLearningContextSnapshot();

    upsertLearningContextSource("web:reading", {
      surface: makeSurface({
        updatedAt: "2026-06-28T00:00:01.000Z",
      }),
      signature: "article:0:2:none",
    });

    expect(getLearningContextSnapshot()).toBe(first);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("lifts route focus and keeps global media from stealing active surface", () => {
    upsertLearningContextSource("web:route", {
      surface: makeSurface({
        id: "web:route",
        kind: "route",
        priority: 0,
        focus: {
          type: "route",
          pathname: "/reading",
          routeKind: "reading",
        },
      }),
    });
    upsertLearningContextSource("web:podcast-provider", {
      surface: makeSurface({
        id: "web:podcast-provider",
        kind: "global_media",
        priority: 100,
        focus: {
          type: "global_media",
          playback: { isPlaying: true, positionSec: 10 },
          currentEpisode: { id: "episode-1", title: "Episode" },
        },
      }),
      role: "companion",
      attention: "background",
    });
    upsertLearningContextSource("web:reading", {
      surface: makeSurface({
        id: "web:reading",
        priority: 10,
      }),
      role: "primary",
      attention: "focused",
    });

    const snapshot = getLearningContextSnapshot();

    expect(snapshot.route?.pathname).toBe("/reading");
    expect(snapshot.activeSurface?.id).toBe("web:reading");
    expect(snapshot.surfaces.some((surface) => surface.kind === "global_media")).toBe(
      true,
    );
  });

  it("isolates listener failures", () => {
    const broken = vi.fn(() => {
      throw new Error("listener failed");
    });
    const healthy = vi.fn();

    subscribeLearningContext(broken);
    subscribeLearningContext(healthy);

    upsertLearningContextSource("web:reading", makeSurface());

    expect(broken).toHaveBeenCalledTimes(1);
    expect(healthy).toHaveBeenCalledTimes(1);
  });

  it("caps recent events", () => {
    for (let index = 0; index < 40; index += 1) {
      emitLearningContextEvent({
        type: "reading.lookup.v1",
        payload: { term: `word-${index}` },
      });
    }

    const snapshot = getLearningContextSnapshot();
    expect(snapshot.recentEvents).toHaveLength(30);
    expect(snapshot.recentEvents[0]?.payload?.term).toBe("word-39");
  });
});
