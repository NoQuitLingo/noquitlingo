import { describe, expect, it } from "vitest";

import {
  getTranscriptActionIconKind,
  isTranscriptActiveStatus,
  resolveTranscriptVisualState,
  shouldRenderTranscriptBadge,
  shouldRenderTranscriptSpinner,
} from "./transcriptStatus";

describe("transcriptStatus", () => {
  it("treats retranscribing as an active loading state", () => {
    const status = resolveTranscriptVisualState({
      remoteStatus: "completed",
      localStatus: "processing",
      isRetranscribing: true,
    });

    expect(status).toBe("retranscribing");
    expect(isTranscriptActiveStatus(status)).toBe(true);
    expect(getTranscriptActionIconKind(status)).toBe("loader");
    expect(shouldRenderTranscriptSpinner(status)).toBe(true);
  });

  it("hides only the empty transcript badge", () => {
    expect(shouldRenderTranscriptBadge("none")).toBe(false);
    expect(shouldRenderTranscriptBadge("completed")).toBe(true);
    expect(shouldRenderTranscriptBadge("processing")).toBe(true);
    expect(shouldRenderTranscriptBadge("failed")).toBe(true);
  });
});
