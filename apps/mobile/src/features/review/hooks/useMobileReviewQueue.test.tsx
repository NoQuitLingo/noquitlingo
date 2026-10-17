import React from "react";
import { act, cleanup, render } from "@testing-library/react-native/pure";
import { createCurrentActivityTestProbe } from "@lumoralingo/shared/current-activity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const activityProbe = createCurrentActivityTestProbe();

import { useMobileReviewQueue } from "./useMobileReviewQueue";

const mocks = vi.hoisted(() => ({
  reviewOptions: [] as Array<{
    onAnswerAccepted?: (event: Record<string, unknown>) => void;
    onObservation?: (event: Record<string, unknown>) => void;
  }>,
  activityOptions: [] as Array<Record<string, unknown>>,
  recordInteraction: vi.fn(),
  trackEvent: vi.fn(),
  haptic: vi.fn(),
}));

vi.mock("@lumoralingo/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/shared")>()),
  useReviewQueue: (options: {
    onAnswerAccepted?: (event: Record<string, unknown>) => void;
    onObservation?: (event: Record<string, unknown>) => void;
  }) => {
    mocks.reviewOptions.push(options);
    return {
      currentItem: {
        id: 101,
        source_id: "epub:book:4",
        source_type: "epub",
      },
      isRandomMode: true,
      reviewSessionId: "review-session-1",
      handleAction: vi.fn(),
    };
  },
}));

vi.mock("../../../lib/mobileHaptics", () => ({
  playMobileHaptic: mocks.haptic,
}));

vi.mock("./useMobileReviewActivityTracker", () => ({
  useMobileReviewActivityTracker: (options: Record<string, unknown>) => {
    mocks.activityOptions.push(options);
    return { recordInteraction: mocks.recordInteraction };
  },
}));

vi.mock("../../../utils/analyticsTracker", () => ({
  trackEvent: mocks.trackEvent,
}));

describe("useMobileReviewQueue active-time cutover", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    activityProbe.clear();
    mocks.reviewOptions.length = 0;
    mocks.activityOptions.length = 0;
  });

  afterEach(() => {
    cleanup();
  });

  it("projects help, advance, context, audio, and lifecycle observations", () => {
    function Harness() {
      useMobileReviewQueue();
      return React.createElement("MobileReviewQueueHarness");
    }

    render(<Harness />);
    const onObservation = mocks.reviewOptions.at(-1)?.onObservation;
    const base = {
      reviewSessionId: "review-session-1",
      reviewMode: "due",
      observedAt: new Date().toISOString(),
      item: {
        id: "101",
        sourceId: "epub:book:4",
        sourceType: "epub",
        sentenceText: "The answer is opaque.",
      },
    };

    act(() => {
      onObservation?.({
        ...base,
        type: "help_responded",
        sequence: 3,
        response: "still_unclear",
        helpStage: 2,
        advances: false,
      });
      onObservation?.({
        ...base,
        type: "help_skipped",
        sequence: 4,
        helpStage: 2,
        reason: "continue",
      });
      onObservation?.({
        ...base,
        type: "item_advanced",
        sequence: 5,
        toItemId: "102",
        reason: "help_skipped",
        queueCompleted: false,
      });
      onObservation?.({
        ...base,
        type: "context_visibility_changed",
        sequence: 6,
        visible: true,
      });
      onObservation?.({
        ...base,
        type: "audio_played",
        sequence: 7,
        target: "sentence",
        trigger: "explicit",
      });
      onObservation?.({
        type: "session_completed",
        reviewSessionId: "review-session-1",
        reviewMode: "due",
        sequence: 8,
        observedAt: new Date().toISOString(),
        reviewedItemCount: 1,
      });
    });

    expect(activityProbe.getContext().recent.map((item) => item.type)).toEqual(
      expect.arrayContaining([
        "review.help_response.v1",
        "review.help_skipped.v1",
        "review.item_advanced.v1",
        "review.context_revealed.v1",
        "review.audio_played.v1",
        "review.session_completed.v1",
      ]),
    );
    expect(
      mocks.trackEvent.mock.calls.map(([event]) => event.event_name),
    ).toEqual([
      "review_help_response",
      "review_help_skipped",
      "review_item_advanced",
      "review_context_revealed",
      "review_audio_played",
      "review_session_completed",
    ]);
  });

  it("keeps implicit answers quiet and replaces the final advance with completion feedback", () => {
    function Harness() {
      useMobileReviewQueue();
      return React.createElement("MobileReviewQueueHarness");
    }
    render(<Harness />);
    const observe = mocks.reviewOptions.at(-1)!.onObservation!;
    // Keep the observation payload minimal; the existing test covers projection.
    const base = {
      reviewSessionId: "review-session-1",
      reviewMode: "due",
      sequence: 1,
      observedAt: new Date().toISOString(),
      item: { id: "101", sourceId: "epub:book:4", sentenceText: "A sentence." },
    };
    act(() =>
      observe({
        ...base,
        type: "response_recorded",
        action: "forgot",
        trigger: "lookup",
      }),
    );
    expect(mocks.haptic).not.toHaveBeenCalled();
    act(() =>
      observe({
        ...base,
        type: "response_recorded",
        action: "forgot",
        trigger: "explicit",
      }),
    );
    expect(mocks.haptic).toHaveBeenLastCalledWith("confirm");
    mocks.haptic.mockClear();
    act(() => {
      observe({
        ...base,
        type: "item_advanced",
        queueCompleted: true,
        reason: "next_after_answer",
      });
      observe({ ...base, type: "session_completed", reviewedItemCount: 1 });
    });
    expect(mocks.haptic).toHaveBeenCalledExactlyOnceWith("complete");
  });

  it("projects observations consistently and keeps answer latency diagnostic-only", () => {
    const onAnswerAccepted = vi.fn();
    let result!: ReturnType<typeof useMobileReviewQueue>;

    function Harness() {
      result = useMobileReviewQueue({ onAnswerAccepted });
      return React.createElement("MobileReviewQueueHarness");
    }

    render(<Harness />);

    expect(mocks.activityOptions.at(-1)).toEqual({
      item: {
        reviewKind: "sentence",
        reviewItemId: "101",
        reviewMode: "random",
        sourceType: "epub",
        sourceId: "epub:book:4",
        reviewSessionId: "review-session-1",
      },
      enabled: true,
    });
    expect(result.recordReviewInteraction).toBe(mocks.recordInteraction);

    act(() => {
      mocks.reviewOptions.at(-1)?.onObservation?.({
        type: "response_recorded",
        reviewSessionId: "review-session-1",
        reviewMode: "due",
        sequence: 2,
        observedAt: new Date().toISOString(),
        item: {
          id: "101",
          sourceId: "epub:book:4",
          sourceType: "epub",
          sentenceText: "The answer is opaque.",
        },
        responseKind: "answer",
        action: "remembered",
        trigger: "explicit",
        durationMs: 4_200,
        outcomeAuthority: "schedule_transition",
        result: {
          item_id: 101,
          rating: "Good",
          transition_id: 7,
        },
      });
    });

    expect(mocks.trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event_name: "review_submit",
        source: "mobile",
        session_id: "review-session-1",
        event_version: 2,
        content_id: "101",
        attributes: expect.objectContaining({
          answer_latency_ms: 4_200,
          timing_authority: "review_active_v2",
        }),
      }),
    );
    expect(mocks.trackEvent.mock.calls[0]?.[0]).not.toHaveProperty(
      "duration_ms",
    );
    expect(activityProbe.getContext().recent).toContainEqual(
      expect.objectContaining({
        type: "review.response_recorded.v1",
        domain: "review",
        payload: expect.objectContaining({
          trigger: "explicit",
          action: "remembered",
        }),
      }),
    );

    act(() => {
      mocks.reviewOptions.at(-1)?.onAnswerAccepted?.({
        kind: "answer",
        action: "remembered",
        trigger: "explicit",
        reviewMode: "due",
        reviewSessionId: "review-session-1",
        sequence: 2,
        durationMs: 4_200,
        result: {
          item_id: 101,
          rating: "Good",
          transition_id: 7,
        },
      });
    });
    expect(onAnswerAccepted).toHaveBeenCalledOnce();
    expect(mocks.trackEvent).toHaveBeenCalledOnce();
  });
});
