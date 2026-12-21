import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  getTranscriptActionMeta,
  getTranscriptBadgeMeta,
  resolveTranscriptVisualState,
} from "./transcriptStatus";
import { createTranscriptLongPressController } from "./useTranscriptLongPress";

describe("createTranscriptLongPressController", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("fires the primary click action for a quick press", async () => {
    const onClick = vi.fn();
    const onLongPress = vi.fn();
    const controller = createTranscriptLongPressController({
      onClick,
      onLongPress,
      thresholdMs: 300,
    });

    controller.onPointerDown({ button: 0 });
    await vi.advanceTimersByTimeAsync(299);
    controller.onPointerUp();
    controller.onClick();

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("fires the alternate action for a sustained press and suppresses click", async () => {
    const onClick = vi.fn();
    const onLongPress = vi.fn();
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const controller = createTranscriptLongPressController({
      onClick,
      onLongPress,
      thresholdMs: 300,
    });

    controller.onPointerDown({ button: 0 });
    await vi.advanceTimersByTimeAsync(300);
    controller.onPointerUp();
    controller.onClick({ preventDefault, stopPropagation });

    expect(onLongPress).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
  });

  it("cancels the alternate action when the press is interrupted", async () => {
    const onClick = vi.fn();
    const onLongPress = vi.fn();
    const controller = createTranscriptLongPressController({
      onClick,
      onLongPress,
      thresholdMs: 300,
    });

    controller.onPointerDown({ button: 0 });
    await vi.advanceTimersByTimeAsync(150);
    controller.onPointerCancel();
    await vi.advanceTimersByTimeAsync(300);
    controller.onClick();

    expect(onLongPress).not.toHaveBeenCalled();
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("getTranscriptActionMeta", () => {
  it("prefers local active status over stale completed backend state", () => {
    expect(
      resolveTranscriptVisualState({
        remoteStatus: "completed",
        localStatus: "processing",
      }),
    ).toBe("processing");
  });

  it("shows a distinct retranscribing state for forced restart", () => {
    expect(
      resolveTranscriptVisualState({
        remoteStatus: "completed",
        localStatus: "pending",
        isRetranscribing: true,
      }),
    ).toBe("retranscribing");
    expect(getTranscriptBadgeMeta("retranscribing").label.id).toBe(
      "podcast:feed.transcript.retranscribing",
    );
  });

  it("teaches click and hold behavior for completed transcripts", () => {
    expect(getTranscriptActionMeta("completed", true).title.id).toBe(
      "podcast:feed.transcript.openHint",
    );
  });

  it("teaches retranscription progress behavior distinctly", () => {
    expect(getTranscriptActionMeta("retranscribing", true).title.id).toBe(
      "podcast:feed.transcript.retranscriptionProgressHint",
    );
  });

  it("teaches progress and force-restart behavior for active transcripts", () => {
    expect(getTranscriptActionMeta("pending", true).title.id).toBe(
      "podcast:feed.transcript.progressHint",
    );
    expect(getTranscriptActionMeta("processing", true).title.id).toBe(
      "podcast:feed.transcript.progressHint",
    );
  });
});
