import { describe, expect, it, vi } from "vitest";

import {
  createTranscriptActionController,
  type TranscriptConfirmRequest,
} from "./transcriptActionBehavior";

describe("createTranscriptActionController", () => {
  it("navigates to the player on completed quick click", () => {
    const navigate = vi.fn();
    const showProgress = vi.fn();
    const startTranscription = vi.fn();
    const openConfirm = vi.fn();
    const controller = createTranscriptActionController("completed", {
      navigate,
      showProgress,
      startTranscription,
      openConfirm,
    });

    controller.onPrimaryAction();

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(showProgress).not.toHaveBeenCalled();
    expect(startTranscription).not.toHaveBeenCalled();
    expect(openConfirm).not.toHaveBeenCalled();
  });

  it("opens a retranscription confirmation on completed long press", () => {
    const navigate = vi.fn();
    const showProgress = vi.fn();
    const startTranscription = vi.fn();
    const openConfirm = vi.fn();
    const controller = createTranscriptActionController("completed", {
      navigate,
      showProgress,
      startTranscription,
      openConfirm,
    });

    controller.onLongPressAction?.();

    expect(navigate).not.toHaveBeenCalled();
    expect(openConfirm).toHaveBeenCalledTimes(1);
    const request = openConfirm.mock.calls[0][0] as TranscriptConfirmRequest;
    expect(request.title.id).toBe(
      "podcast:feed.transcript.confirmRegenerateTitle",
    );

    request.onConfirm();
    expect(startTranscription).toHaveBeenCalledWith(true);
  });

  it("shows progress feedback on pending quick click without forcing restart", () => {
    const navigate = vi.fn();
    const showProgress = vi.fn();
    const startTranscription = vi.fn();
    const openConfirm = vi.fn();
    const controller = createTranscriptActionController("pending", {
      navigate,
      showProgress,
      startTranscription,
      openConfirm,
    });

    controller.onPrimaryAction();

    expect(showProgress).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    expect(startTranscription).not.toHaveBeenCalled();
    expect(openConfirm).not.toHaveBeenCalled();
  });
});
