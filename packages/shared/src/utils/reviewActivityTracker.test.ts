import { describe, expect, it, vi } from "vitest";

import type { ReviewQueueObservation } from "../hooks/useReviewQueue";
import {
  buildReviewActiveAnalyticsEvent,
  buildReviewAnswerAnalyticsEvent,
  buildReviewObservationAnalyticsEvent,
  ReviewActivityTracker,
  type ReviewActiveDelta,
  type ReviewActivityItem,
  type ReviewActivityMode,
} from "./reviewActivityTracker";

const sentenceItem = (
  reviewItemId: string,
  reviewMode: ReviewActivityMode,
  sourceId = `epub:book:${reviewItemId}`,
): ReviewActivityItem => ({
  reviewKind: "sentence",
  reviewItemId,
  reviewMode,
  sourceType: "epub",
  sourceId,
});

const createHarness = (options?: {
  emitDelta?: (delta: ReviewActiveDelta) => Promise<void> | void;
  initialForeground?: boolean;
}) => {
  let nowMs = 0;
  let heartbeat: (() => void) | null = null;
  const cancelled: unknown[] = [];
  const deltas: ReviewActiveDelta[] = [];
  const emitDelta =
    options?.emitDelta ??
    ((delta: ReviewActiveDelta) => {
      deltas.push(delta);
    });
  const tracker = new ReviewActivityTracker({
    emitDelta,
    now: () => nowMs,
    createSessionId: () => "review-session-1",
    initialForeground: options?.initialForeground,
    scheduleInterval: (callback, intervalMs) => {
      expect(intervalMs).toBe(5_000);
      heartbeat = callback;
      return "heartbeat-handle";
    },
    cancelInterval: (handle) => {
      cancelled.push(handle);
    },
  });

  return {
    tracker,
    deltas,
    cancelled,
    setNow(value: number) {
      nowMs = value;
    },
    runHeartbeat() {
      heartbeat?.();
    },
  };
};

describe("buildReviewAnswerAnalyticsEvent", () => {
  it("keeps answer latency diagnostic-only after the active-time cutover", () => {
    const event = buildReviewAnswerAnalyticsEvent({
      kind: "answer",
      action: "remembered",
      durationMs: 4_200,
      result: {
        item_id: 42,
        rating: "Good",
        transition_id: 9,
      },
    });

    expect(event).toEqual({
      event_name: "review_submit",
      module: "review",
      action: "remembered",
      source_type: "review",
      content_id: "42",
      event_version: 2,
      attributes: {
        rating: "Good",
        transition_id: 9,
        answer_latency_ms: 4_200,
        timing_authority: "review_active_v2",
      },
    });
    expect(event).not.toHaveProperty("duration_ms");
  });
});

describe("buildReviewObservationAnalyticsEvent", () => {
  it("preserves response provenance without persisting learning content", () => {
    const observation = {
      type: "response_recorded",
      reviewSessionId: "review-session-1",
      reviewMode: "due",
      sequence: 2,
      observedAt: "2026-08-23T00:00:05.000Z",
      item: {
        id: "101",
        sourceId: "epub:book:1",
        sourceType: "epub",
        sourceTitle: "Secret title",
        chapterTitle: "Secret chapter",
        sentenceText: "Secret sentence",
      },
      responseKind: "answer",
      action: "forgot",
      trigger: "lookup",
      durationMs: 4_200,
      outcomeAuthority: "schedule_transition",
      result: {
        item_id: 101,
        action: "forgot",
        rating: "Again",
        transition_id: 9,
        answered_at: "2026-08-23T00:00:05.000Z",
        next_due_at: "2026-08-24T00:00:05.000Z",
      },
    } satisfies ReviewQueueObservation;

    const event = buildReviewObservationAnalyticsEvent(observation, "web");

    expect(event).toMatchObject({
      event_name: "review_submit",
      module: "review",
      action: "forgot",
      source: "web",
      source_type: "review",
      source_id: "epub:book:1",
      content_id: "101",
      session_id: "review-session-1",
      event_version: 2,
      client_event_id:
        "review-observation-v1:review-session-1:2:response_recorded",
      attributes: {
        sequence: 2,
        review_mode: "due",
        review_item_id: "101",
        trigger: "lookup",
        outcome_authority: "schedule_transition",
        answer_latency_ms: 4_200,
        rating: "Again",
        transition_id: 9,
      },
    });
    expect(event).not.toHaveProperty("duration_ms");
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("Secret title");
    expect(serialized).not.toContain("Secret chapter");
    expect(serialized).not.toContain("Secret sentence");
  });

  it("drops context-hide transitions instead of creating recommendation noise", () => {
    const observation = {
      type: "context_visibility_changed",
      reviewSessionId: "review-session-1",
      reviewMode: "due",
      sequence: 3,
      observedAt: "2026-08-23T00:00:06.000Z",
      item: {
        id: "101",
        sourceId: "epub:book:1",
        sentenceText: "Secret sentence",
      },
      visible: false,
    } satisfies ReviewQueueObservation;

    expect(
      buildReviewObservationAnalyticsEvent(observation, "mobile"),
    ).toBeNull();
  });
});

describe("buildReviewActiveAnalyticsEvent", () => {
  it("maps an accepted delta to the versioned analytics authority contract", () => {
    const event = buildReviewActiveAnalyticsEvent(
      {
        eventVersion: 2,
        sessionId: "review-session-1",
        sequence: 3,
        dedupeKey: "review-active-v2:review-session-1:3",
        reviewKind: "article",
        reviewItemId: "101",
        reviewMode: "due",
        sourceType: "plain_text",
        sourceId: "plain_text:essay:7",
        reviewSessionId: "article-session-9",
        durationMs: 4_500,
        reason: "heartbeat",
        occurredAt: "2026-08-23T00:00:05.000Z",
        foreground: true,
        idle: false,
      },
      "mobile",
    );

    expect(event).toEqual({
      event_name: "review_active_delta",
      module: "review",
      action: "active_delta",
      source: "mobile",
      source_type: "review",
      source_id: "plain_text:essay:7",
      content_id: "101",
      session_id: "review-session-1",
      duration_ms: 4_500,
      event_version: 2,
      client_event_id: "review-active-v2:review-session-1:3",
      dedupe_key: "review-active-v2:review-session-1:3",
      occurred_at: "2026-08-23T00:00:05.000Z",
      attributes: {
        sequence: 3,
        review_kind: "article",
        review_mode: "due",
        review_item_id: "101",
        review_session_id: "article-session-9",
        source_type: "plain_text",
        source_id: "plain_text:essay:7",
        flush_reason: "heartbeat",
        foreground: true,
        idle: false,
        timing_authority: "review_active_v2",
      },
    });
  });
});

describe("ReviewActivityTracker", () => {
  it("accrues visible study across interactions and attributes item transitions once", async () => {
    const harness = createHarness();
    harness.tracker.start(sentenceItem("101", "due"));

    harness.setNow(2_500);
    harness.tracker.recordInteraction();
    harness.setNow(5_000);
    await harness.tracker.flush("heartbeat");
    harness.setNow(7_000);
    await harness.tracker.changeItem(sentenceItem("102", "due"));
    harness.setNow(9_000);
    await harness.tracker.stop("route_exit");

    expect(harness.deltas).toMatchObject([
      {
        sessionId: "review-session-1",
        sequence: 1,
        reviewItemId: "101",
        reviewMode: "due",
        durationMs: 5_000,
        reason: "heartbeat",
      },
      {
        sessionId: "review-session-1",
        sequence: 2,
        reviewItemId: "101",
        durationMs: 2_000,
        reason: "item_change",
      },
      {
        sessionId: "review-session-1",
        sequence: 3,
        reviewItemId: "102",
        durationMs: 2_000,
        reason: "route_exit",
      },
    ]);
    expect(harness.deltas.map((delta) => delta.dedupeKey)).toEqual([
      "review-active-v2:review-session-1:1",
      "review-active-v2:review-session-1:2",
      "review-active-v2:review-session-1:3",
    ]);
    expect(harness.cancelled).toEqual(["heartbeat-handle"]);
  });

  it("flushes the immutable Article context before a session or source change", async () => {
    const harness = createHarness();
    harness.tracker.start({
      reviewKind: "article",
      reviewItemId: "301",
      reviewMode: "due",
      sourceType: "epub",
      sourceId: "epub:book:1",
      reviewSessionId: "article-session-1",
    });

    harness.setNow(2_000);
    await harness.tracker.changeItem({
      reviewKind: "article",
      reviewItemId: "301",
      reviewMode: "due",
      sourceType: "epub",
      sourceId: "epub:book:2",
      reviewSessionId: "article-session-2",
    });

    expect(harness.deltas).toMatchObject([
      {
        reviewKind: "article",
        reviewItemId: "301",
        sourceId: "epub:book:1",
        reviewSessionId: "article-session-1",
        durationMs: 2_000,
        reason: "item_change",
      },
    ]);
  });

  it("stops at the 60-second idle cutoff and resumes only after interaction", async () => {
    const harness = createHarness();
    harness.tracker.start(sentenceItem("random-1", "random"));

    harness.setNow(70_000);
    await harness.tracker.flush("heartbeat");
    harness.setNow(80_000);
    await harness.tracker.flush("heartbeat");
    harness.tracker.recordInteraction();
    harness.setNow(85_000);
    await harness.tracker.flush("manual");

    expect(harness.deltas).toMatchObject([
      {
        reviewMode: "random",
        durationMs: 60_000,
        idle: true,
      },
      {
        reviewMode: "random",
        durationMs: 5_000,
        idle: false,
      },
    ]);
  });

  it("flushes on background and never counts the hidden gap", async () => {
    const harness = createHarness();
    harness.tracker.start(sentenceItem("101", "due"));

    harness.setNow(3_000);
    await harness.tracker.setForeground(false, "hidden");
    harness.setNow(10_000);
    await harness.tracker.setForeground(true);
    harness.setNow(12_000);
    await harness.tracker.flush("heartbeat");

    expect(harness.deltas).toMatchObject([
      {
        durationMs: 3_000,
        reason: "hidden",
        foreground: false,
      },
      {
        durationMs: 2_000,
        reason: "heartbeat",
        foreground: true,
      },
    ]);
  });

  it("retries the same sequence after failure without duplicating pending time", async () => {
    const attempts: ReviewActiveDelta[] = [];
    let releaseFirstAttempt!: () => void;
    const firstAttempt = new Promise<void>((_resolve, reject) => {
      releaseFirstAttempt = () => reject(new Error("offline"));
    });
    const emitDelta = vi
      .fn<(delta: ReviewActiveDelta) => Promise<void>>()
      .mockImplementationOnce(async (delta) => {
        attempts.push(delta);
        await firstAttempt;
      })
      .mockImplementation(async (delta) => {
        attempts.push(delta);
      });
    const harness = createHarness({ emitDelta });
    harness.tracker.start(sentenceItem("101", "due"));

    harness.setNow(1_000);
    const firstFlush = harness.tracker.flush("heartbeat");
    harness.setNow(2_000);
    harness.tracker.recordInteraction();
    const concurrentFlush = harness.tracker.flush("manual");
    releaseFirstAttempt();

    await expect(firstFlush).rejects.toThrow("offline");
    await expect(concurrentFlush).rejects.toThrow("offline");
    await harness.tracker.flush("manual");

    expect(attempts.map((delta) => delta.sequence)).toEqual([1, 1, 2]);
    expect(attempts.map((delta) => delta.durationMs)).toEqual([
      1_000, 1_000, 1_000,
    ]);
    expect(attempts[0]?.dedupeKey).toBe(attempts[1]?.dedupeKey);
  });

  it("splits delayed flushes into server-bounded deltas", async () => {
    const harness = createHarness();
    harness.tracker.start(sentenceItem("101", "due"));

    harness.setNow(55_000);
    harness.tracker.recordInteraction();
    harness.setNow(110_000);
    await harness.tracker.flush("manual");

    expect(harness.deltas.map((delta) => delta.durationMs)).toEqual([
      60_000, 50_000,
    ]);
    expect(harness.deltas.map((delta) => delta.sequence)).toEqual([1, 2]);
  });

  it("owns the heartbeat scheduler and flushes accrued time", async () => {
    const harness = createHarness();
    harness.tracker.start(sentenceItem("101", "due"));
    harness.setNow(5_000);

    harness.runHeartbeat();
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.deltas).toMatchObject([
      { durationMs: 5_000, reason: "heartbeat" },
    ]);
  });
});
