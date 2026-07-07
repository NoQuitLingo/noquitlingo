import { describe, expect, it } from "vitest";

import {
  buildPodcastIntensiveControlPayload,
  classifyPodcastSeekAction,
  mergePodcastSeekBurst,
  PODCAST_INTENSIVE_CONTROL_EVENT_NAME,
  seekBurstToControlInput,
  truncateAnalyticsText,
} from "./podcastIntensiveBehaviorTracking";

describe("podcastIntensiveBehaviorTracking", () => {
  it("builds the normalized podcast intensive control payload", () => {
    const payload = buildPodcastIntensiveControlPayload({
      action: "sentence_prev",
      contentId: 42,
      sessionId: 9001,
      source: "desktop",
      positionSeconds: 12.3456,
      attributes: {
        input_method: "keyboard",
        key: "ArrowUp",
        empty: "",
        missing: undefined,
      },
    });

    expect(payload).toEqual({
      event_name: PODCAST_INTENSIVE_CONTROL_EVENT_NAME,
      event_version: 1,
      module: "podcast",
      action: "sentence_prev",
      source: "desktop",
      source_type: "podcast",
      content_id: "42",
      session_id: "9001",
      position_seconds: 12.346,
      attributes: {
        input_method: "keyboard",
        key: "ArrowUp",
      },
    });
  });

  it("omits events without content ids", () => {
    expect(
      buildPodcastIntensiveControlPayload({
        action: "pause",
        contentId: "",
        positionSeconds: 1,
      }),
    ).toBeNull();
  });

  it("classifies seek direction from delta", () => {
    expect(classifyPodcastSeekAction(-2)).toBe("seek_backward");
    expect(classifyPodcastSeekAction(2)).toBe("seek_forward");
  });

  it("aggregates repeated seek keydowns within the burst window", () => {
    const first = mergePodcastSeekBurst(null, {
      action: "seek_backward",
      key: "ArrowLeft",
      keymapMode: "vim",
      fromPositionSeconds: 10,
      toPositionSeconds: 8,
      deltaSeconds: -2,
      nowMs: 1000,
    });
    const second = mergePodcastSeekBurst(first.next, {
      action: "seek_backward",
      key: "ArrowLeft",
      keymapMode: "vim",
      fromPositionSeconds: 8,
      toPositionSeconds: 6,
      deltaSeconds: -2,
      nowMs: 1200,
    });

    expect(first.flush).toBeNull();
    expect(second.flush).toBeNull();
    expect(seekBurstToControlInput(second.next)).toMatchObject({
      action: "seek_backward",
      positionSeconds: 6,
      attributes: {
        input_method: "keyboard",
        key: "ArrowLeft",
        keymap_mode: "vim",
        from_position_seconds: 10,
        to_position_seconds: 6,
        delta_seconds: -4,
        repeat_count: 2,
      },
    });
  });

  it("flushes a pending seek burst when direction changes", () => {
    const first = mergePodcastSeekBurst(null, {
      action: "seek_backward",
      key: "ArrowLeft",
      fromPositionSeconds: 10,
      toPositionSeconds: 8,
      deltaSeconds: -2,
      nowMs: 1000,
    });
    const second = mergePodcastSeekBurst(first.next, {
      action: "seek_forward",
      key: "ArrowRight",
      fromPositionSeconds: 8,
      toPositionSeconds: 10,
      deltaSeconds: 2,
      nowMs: 1100,
    });

    expect(second.flush).toEqual(first.next);
    expect(second.next.action).toBe("seek_forward");
  });

  it("truncates long free-text fields before analytics enqueue", () => {
    expect(truncateAnalyticsText(`  ${"word ".repeat(100)}  `).length).toBe(
      240,
    );
  });
});
