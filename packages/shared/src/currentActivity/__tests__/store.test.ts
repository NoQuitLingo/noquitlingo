import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearCurrentActivityForTest,
  getCurrentActivityContext,
  getCurrentActivityRuntimeEpoch,
  getCurrentActivityTransportSnapshot,
  recordActivityFact,
  refreshCurrentActivity,
  removeActivitySource,
  resetCurrentActivityRuntime,
  subscribeCurrentActivity,
  upsertActivitySource,
} from "../store";
import type { ActivityContributionV1, ActivityFactV1 } from "../types";

const contribution = (
  overrides: Partial<ActivityContributionV1> = {},
): ActivityContributionV1 => ({
  id: overrides.id || "reading",
  platform: "web",
  domain: overrides.domain || "reading",
  activity: overrides.activity || "reading",
  title: overrides.title || "Demo",
  priority: overrides.priority ?? 10,
  updatedAt: overrides.updatedAt || "2026-08-24T00:00:00.000Z",
  state:
    overrides.state ||
    ({
      type: "reading",
      sentences: [{ index: 0, text: "First sentence." }],
    } as const),
  resource: overrides.resource,
  metadata: overrides.metadata,
});

const fact = (overrides: Partial<ActivityFactV1> = {}): ActivityFactV1 => ({
  id: overrides.id || "fact-1",
  type: overrides.type || "reading.lookup_opened.v1",
  domain: overrides.domain || "reading",
  sourceId: overrides.sourceId || "web:reading",
  occurredAt: overrides.occurredAt || "2026-08-24T00:00:00.000Z",
  projection: overrides.projection || "recent_action",
  resource: overrides.resource,
  payload: overrides.payload,
  sessionId: overrides.sessionId,
  sequence: overrides.sequence,
});

describe("Current Activity store", () => {
  beforeEach(() => {
    clearCurrentActivityForTest();
    vi.useRealTimers();
  });

  it("projects one primary and concurrent podcast companion", () => {
    upsertActivitySource("web:podcast", {
      contribution: contribution({
        id: "web:podcast",
        domain: "podcast",
        activity: "listening",
        priority: 100,
        state: {
          type: "podcast_playback",
          playback: { isPlaying: true, positionSec: 151, playbackRate: 1.5 },
          currentEpisode: { id: "episode-1", title: "Episode" },
        },
      }),
      role: "companion",
      attention: "background",
    });
    upsertActivitySource("web:reading", {
      contribution: contribution(),
      role: "primary",
      attention: "focused",
    });

    const context = getCurrentActivityContext();
    expect(context.ongoing.primary?.domain).toBe("reading");
    expect(context.ongoing.companions).toEqual([
      expect.objectContaining({
        domain: "podcast",
        activity: "listening",
        source: expect.objectContaining({ role: "companion" }),
      }),
    ]);
    expect(context).not.toHaveProperty("primary");
    expect(context).not.toHaveProperty("companions");
    expect(context).not.toHaveProperty("recentBehaviors");
  });

  it("keeps an ambient journey fallback out of companions", () => {
    upsertActivitySource("web:product-journey", {
      contribution: contribution({
        id: "web:product-journey",
        domain: "navigation",
        activity: "browsing",
        title: "Home",
        priority: 20,
        state: {
          type: "generic",
          kind: "journey",
          data: { routeId: "navigation.home" },
        },
      }),
      role: "ambient",
      attention: "visible",
    });
    upsertActivitySource("web:nav-dashboard", {
      contribution: contribution({
        id: "web:nav-dashboard",
        domain: "navigation",
        activity: "browsing",
        title: "Home",
        priority: 60,
        state: {
          type: "navigation",
          view: "home",
          continueItems: [],
          sourcePreviews: [],
        },
      }),
      role: "primary",
      attention: "focused",
    });

    const context = getCurrentActivityContext();
    expect(context.ongoing.primary?.source.sourceId).toBe("web:nav-dashboard");
    expect(context.ongoing.companions).toHaveLength(0);
  });

  it("deep-freezes the Consumer read model", () => {
    upsertActivitySource("web:reading", contribution());

    const context = getCurrentActivityContext();
    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.isFrozen(context.ongoing)).toBe(true);
    expect(Object.isFrozen(context.ongoing.primary?.state)).toBe(true);
    if (context.ongoing.primary?.state?.type !== "reading") {
      throw new Error("Expected reading state.");
    }
    expect(Object.isFrozen(context.ongoing.primary.state.sentences)).toBe(true);
  });

  it("never promotes route diagnostics to the primary activity", () => {
    upsertActivitySource("web:route", {
      contribution: contribution({
        id: "web:route",
        domain: "navigation",
        activity: "routing",
        state: {
          type: "route",
          pathname: "/reading",
        },
      }),
      role: "primary",
      attention: "focused",
    });

    expect(getCurrentActivityContext().ongoing.primary).toBeUndefined();
  });

  it("removes sources idempotently and isolates listener failures", () => {
    const broken = vi.fn(() => {
      throw new Error("listener failed");
    });
    const healthy = vi.fn();
    subscribeCurrentActivity(broken);
    subscribeCurrentActivity(healthy);

    upsertActivitySource("web:reading", contribution());
    removeActivitySource("web:reading");
    removeActivitySource("web:reading");

    expect(getCurrentActivityContext().ongoing.primary).toBeUndefined();
    expect(broken).toHaveBeenCalledTimes(2);
    expect(healthy).toHaveBeenCalledTimes(2);
  });

  it("does not notify or refresh timestamps for an unchanged signature", () => {
    const listener = vi.fn();
    subscribeCurrentActivity(listener);
    upsertActivitySource("web:reading", {
      contribution: contribution(),
      signature: "article:0",
    });
    const first = getCurrentActivityContext();
    upsertActivitySource("web:reading", {
      contribution: contribution({ updatedAt: "2026-08-24T00:00:10.000Z" }),
      signature: "article:0",
    });
    expect(getCurrentActivityContext()).toBe(first);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("resets account-scoped activity while preserving runtime subscribers", () => {
    const listener = vi.fn();
    subscribeCurrentActivity(listener);
    const initialEpoch = getCurrentActivityRuntimeEpoch();
    upsertActivitySource("web:reading", contribution());
    recordActivityFact(fact());

    resetCurrentActivityRuntime();

    expect(getCurrentActivityRuntimeEpoch()).toBe(initialEpoch + 1);
    expect(getCurrentActivityContext().ongoing.primary).toBeUndefined();
    expect(getCurrentActivityContext().recent).toHaveLength(0);
    expect(listener).toHaveBeenCalledTimes(3);
    upsertActivitySource("web:route", contribution({ id: "web:route" }));
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it("projects confirmed facts as recent actions and deduplicates ids", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-24T00:00:01.000Z"));
    recordActivityFact(fact());
    recordActivityFact(fact());
    recordActivityFact(
      fact({
        id: "fact-2",
        type: "reading.assistance_requested.v1",
        domain: "reading",
      }),
    );

    expect(getCurrentActivityContext().recent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "action",
          type: "reading.assistance_requested.v1",
        }),
        expect.objectContaining({
          kind: "action",
          type: "reading.lookup_opened.v1",
        }),
      ]),
    );
  });

  it("expires a recent action without turning high-frequency state into facts", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-24T00:00:01.000Z"));
    recordActivityFact(fact());
    upsertActivitySource(
      "web:podcast",
      contribution({
        id: "web:podcast",
        domain: "podcast",
        activity: "listening",
        state: {
          type: "podcast_playback",
          playback: { isPlaying: true, positionSec: 10 },
        },
      }),
    );
    upsertActivitySource(
      "web:podcast",
      contribution({
        id: "web:podcast",
        domain: "podcast",
        activity: "listening",
        updatedAt: "2026-08-24T00:00:02.000Z",
        state: {
          type: "podcast_playback",
          playback: { isPlaying: true, positionSec: 11 },
        },
      }),
    );
    expect(getCurrentActivityContext().recent).toHaveLength(1);

    refreshCurrentActivity(Date.parse("2026-08-24T00:06:00.000Z"));
    expect(getCurrentActivityContext().recent).toHaveLength(0);
    expect(getCurrentActivityTransportSnapshot().recentFacts).toHaveLength(0);
  });

  it("refreshes automatically when a recent item expires", async () => {
    vi.useFakeTimers();
    const base = Date.parse("2026-08-24T00:00:00.000Z");
    vi.setSystemTime(base);
    recordActivityFact(fact({ occurredAt: new Date(base).toISOString() }));
    expect(getCurrentActivityContext().recent).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(getCurrentActivityContext().recent).toHaveLength(0);
    expect(getCurrentActivityTransportSnapshot().recentFacts).toHaveLength(0);
  });

  it("derives repeated listening as a recent pattern without replacing ongoing activity", () => {
    vi.useFakeTimers();
    const base = Date.parse("2026-08-24T00:00:00.000Z");
    vi.setSystemTime(base + 3_000);
    for (let index = 0; index < 3; index += 1) {
      recordActivityFact(
        fact({
          id: `replay-${index}`,
          type: "media.segment_replayed.v1",
          domain: "media",
          projection: "recent_action_and_pattern",
          occurredAt: new Date(base + index * 1_000).toISOString(),
          resource: { type: "podcast_episode", id: "episode-1" },
          payload: { segmentIndex: 2, segmentNumber: 3, trigger: "button" },
        }),
      );
    }

    expect(getCurrentActivityContext().recent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "pattern",
          type: "media.segment_repeated.v1",
          payload: expect.objectContaining({ count: 3 }),
        }),
      ]),
    );
  });
});
