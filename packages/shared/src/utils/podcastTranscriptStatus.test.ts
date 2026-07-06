import { describe, expect, it } from "vitest";

import {
  isTranscriptActiveStatus,
  resolveTranscriptStatus,
  resolveTranscriptVisualState,
} from "./podcastTranscriptStatus";

describe("podcastTranscriptStatus", () => {
  it("normalizes known backend transcript statuses", () => {
    expect(resolveTranscriptStatus("pending")).toBe("pending");
    expect(resolveTranscriptStatus("processing")).toBe("processing");
    expect(resolveTranscriptStatus("queued")).toBe("pending");
    expect(resolveTranscriptStatus("running")).toBe("processing");
    expect(resolveTranscriptStatus("completed")).toBe("completed");
    expect(resolveTranscriptStatus("failed")).toBe("failed");
  });

  it("falls back to none for missing or unknown statuses", () => {
    expect(resolveTranscriptStatus(undefined)).toBe("none");
    expect(resolveTranscriptStatus("interrupted")).toBe("none");
    expect(resolveTranscriptStatus("")).toBe("none");
  });

  it("prefers local status over stale remote status", () => {
    expect(
      resolveTranscriptVisualState({
        remoteStatus: "completed",
        localStatus: "processing",
      }),
    ).toBe("processing");
  });

  it("marks forced active reruns as retranscribing", () => {
    expect(
      resolveTranscriptVisualState({
        remoteStatus: "completed",
        localStatus: "pending",
        isRetranscribing: true,
      }),
    ).toBe("retranscribing");
  });

  it("treats active and retranscribing statuses as loading states", () => {
    expect(isTranscriptActiveStatus("pending")).toBe(true);
    expect(isTranscriptActiveStatus("processing")).toBe(true);
    expect(isTranscriptActiveStatus("retranscribing")).toBe(true);
    expect(isTranscriptActiveStatus("completed")).toBe(false);
    expect(isTranscriptActiveStatus("failed")).toBe(false);
    expect(isTranscriptActiveStatus("none")).toBe(false);
  });
});
